/**
 * A password typed inside a command (slice MASK) and the written defaults of BUG-395. Every value
 * is made up and put together at run time.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { lintSecrets } from '../src/main/mcp/memory-core'
import { PROMPT_INDEX_SCHEMA } from '../src/main/mcp/prompt-index-core'
import { maskCapture } from '../src/main/mcp/prompt-mask-core'
import { expectLinear, UP_TO_5_MB } from './helpers/linear-time'
import { j } from './helpers/secret-fixtures'

const MARK = '[redacted:credential]'
/** Letters and digits, and letters alone: a shape must not need a digit to hide its value. */
const VALUES = [j('Zq9', 'xLm2', 'Ra7', 'vT4'), j('harbor', 'walrus')]
const PW = j('pass', 'word')
const HOST = 'host.example.invalid'

/** `{v}` is where the value is typed; `«…»` around it, what must go when that is more than it. */
const FLAGS: [name: string, command: string][] = [
  ['htpasswd -b', 'htpasswd -b .htpasswd admin {v}'],
  ['htpasswd -cb', 'htpasswd -c -b /etc/nginx/users admin {v}'],
  ['htpasswd -nb', 'htpasswd -nb admin {v}'],
  ['htpasswd -B -C', 'htpasswd -b -B -C 10 users admin {v}'],
  ['zip -P', 'zip -P {v} out.zip notes.txt'],
  ['zip -rP', 'zip -rP {v} out.zip notes'],
  ['unzip -P', 'unzip -P {v} in.zip'],
  ['7z -p', '7z a -p{v} out.7z notes.txt'],
  ['openssl enc -k', 'openssl enc -aes256 -pbkdf2 -k {v} -in a -out b'],
  ['openssl -pass pass:', 'openssl enc -aes256 -pass pass:{v} -in a -out b'],
  ['openssl -passin pass:', 'openssl pkcs12 -in a.p12 -passin pass:{v} -nokeys'],
  ['openssl -passout pass:', 'openssl genrsa -aes256 -passout pass:{v} 4096'],
  ['ldapsearch -w', 'ldapsearch -x -D cn=admin -w {v} -b dc=example'],
  ['ldapmodify -w', 'ldapmodify -D cn=admin -w {v} -f change.ldif'],
  ['mongosh -p', 'mongosh -u app -p {v} shop'],
  ['mongodump -p', 'mongodump --username app -p {v} --db shop'],
  ['mongosh --password', 'mongosh --username app --password {v} shop'],
  ['mysql -p', 'mysql -u app -p{v} shop'],
  ['mysqldump -p', 'mysqldump -u app -p{v} shop'],
  ['sshpass -p', `sshpass -p {v} ssh deploy@${HOST} uptime`],
  ['redis-cli -a', `redis-cli -h ${HOST} -a {v} ping`],
  ['docker login -p', `docker login -u bot -p {v} ${HOST}`],
  ['net use', 'net use \\\\server\\share {v} /user:bob'],
  ['net use with a drive', 'net use Z: \\\\server\\share {v} /user:corp\\bob /persistent:no'],
  ['smbclient -U user%', `smbclient //${HOST}/share -U bob%{v} -c ls`],
  ['rpcclient -U user%', `rpcclient -U bob%{v} ${HOST}`],
  ['curl -u user:', `curl -u bob:{v} https://${HOST}/`],
  ['curl --user user:', `curl --user bob:{v} https://${HOST}/`],
  ['npm config set', 'npm config set //registry.example.invalid/:_authToken {v}'],
  ['npm set', 'npm set //registry.example.invalid/:_password {v}'],
  ['aws configure set', 'aws configure set aws_secret_access_key {v}'],
  ['aws configure set, a profile', 'aws configure set aws_session_token {v} --profile ci'],
  ['git config', 'git config --global github.token {v}'],
  ['git config a password', `git config sendemail.smtp${j('pass')} {v}`],
  ['printf format', "printf 'API_TOKEN=%s\\n' {v} >> .env"],
  ['printf two formats', `printf '%s=%s\\nDB_${PW.toUpperCase()}=%s\\n' MODE fast {v} >> .env`],
  ['curl -b', `curl -b «session={v}» https://${HOST}/`],
  ['curl --cookie', `curl --cookie «session={v}» https://${HOST}/`],
  ['Cookie header', `curl -H 'Cookie: «session={v}»' https://${HOST}/`]
]

/** A value piped, or given as a here-string, to what reads a password. */
const PIPED: [name: string, command: string][] = [
  ['echo | sudo -S', 'echo {v} | sudo -S apt update'],
  ['echo | sudo -kS', 'echo {v} | sudo -k -S -p "" apt update'],
  ['printf | sudo -S', "printf '%s\\n' {v} | sudo -S apt update"],
  ['printf the value | sudo -S', 'printf {v} | sudo --stdin apt update'],
  ['sudo -S <<<', 'sudo -S apt update <<< {v}'],
  ['echo | docker login', 'echo {v} | docker login -u bot --password-stdin'],
  ['printf | docker login', 'printf {v} | docker login --password-stdin'],
  ['docker login <<<', `docker login -u bot --password-stdin ${HOST} <<< {v}`],
  ['echo | gh auth login', 'echo {v} | gh auth login --with-token'],
  ['gh auth login <<<', 'gh auth login --with-token <<< {v}']
]

/** These also end patterns and switches, so only a value that looks like a key is one. */
const KEY_NAMES = ['GH_PAT', 'STRIPE_SK', 'JWT_SIGNING']
const KEY = j('a9F3kd', 'LQ0zP2', 'mNb7Vc4', 'Xy1sD8')

const NAMES = ['DB_PW', 'ROOT_PW', 'PGPASS', 'PGPASSWORD']

/** `[text, the same with the value hidden]`, the value typed as `typed`. */
function fill(template: string, typed: string, value: string): [string, string] {
  const marked = template.includes('«') ? template : template.replace('{v}', '«{v}»')
  // A marked region goes whole; a bare value leaves its quotes.
  const hidden = template.includes('«')
    ? marked.replace(/«[^»]*»/, MARK)
    : marked.replace(/«[^»]*»/, typed.replace(value, MARK))
  return [marked.replace(/[«»]/g, '').replace('{v}', typed), hidden]
}

/** The value bare and in both quotes, in the lines a command stands in. */
function* spellings(
  command: string,
  value: string,
  sudo: boolean
): Iterable<[string, string, string]> {
  for (const [how, typed] of [
    ['bare', value],
    ['single quotes', `'${value}'`],
    ['double quotes', `"${value}"`]
  ]) {
    // A quote cannot open inside the quotes of a header or a format.
    if (how !== 'bare' && /'Cookie:|«session=/.test(command)) continue
    const [text, hidden] = fill(command, typed, value)
    let at = text.lastIndexOf(' ', text.indexOf(value))
    // A `\` inside single quotes is no continuation: the break goes before the quote.
    if (text.slice(0, at).split("'").length % 2 === 0)
      at = text.lastIndexOf(' ', text.lastIndexOf("'", at))
    const split = (s: string): string => `${s.slice(0, at)} \\\n  ${s.slice(at + 1)}`
    yield [`${how}, alone`, text, hidden]
    yield [`${how}, after &&`, `cd app && ${text}`, `cd app && ${hidden}`]
    yield [`${how}, before &&`, `${text} && echo ok`, `${hidden} && echo ok`]
    yield [`${how}, before a pipe`, `${text} | tee out.log`, `${hidden} | tee out.log`]
    yield [`${how}, over two lines`, split(text), split(hidden)]
    if (sudo) yield [`${how}, after sudo`, `sudo ${text}`, `sudo ${hidden}`]
  }
}

function missed(cases: [string, string][], sudo: boolean): string[] {
  const out: string[] = []
  for (const [name, command] of cases)
    for (const value of VALUES)
      for (const [how, text, hidden] of spellings(command, value, sudo)) {
        const got = maskCapture(text)
        if (got !== hidden) out.push(`${name} (${how}): ${JSON.stringify(got)}`)
        else if (maskCapture(got) !== got) out.push(`${name} (${how}): a second pass changes it`)
      }
  return out
}

describe('a password given to a tool in a command is hidden before it is kept', () => {
  it('through a flag of the tool, or its place among the arguments', () => {
    expect(missed(FLAGS, true)).toEqual([])
  })

  it('through a pipe or a here-string into what reads a password', () => {
    expect(missed(PIPED, false)).toEqual([])
  })

  it('under an env name that says it, as NAME=value', () => {
    const left: string[] = []
    for (const name of [...NAMES, ...KEY_NAMES]) {
      const value = KEY_NAMES.includes(name) ? KEY : VALUES[0]
      for (const line of [
        `${name}=${value}`,
        `${name}='${value}'`,
        `export ${name}="${value}"`,
        `${name}=${value} npm run deploy`,
        `cd app && ${name}=${value} ./run.sh | tee log`,
        `docker run -e ${name}=${value} redis`
      ]) {
        const got = maskCapture(line)
        if (got !== line.replace(value, MARK)) left.push(`${line} → ${got}`)
      }
    }
    expect(left).toEqual([])
  })

  it('takes linear time on near-matches of the new shapes', () => {
    const near = [
      'zip ',
      'zip -P ',
      "zip '",
      'htpasswd -b a ',
      '7z -p',
      'openssl -k ',
      'net use ',
      'git config ',
      'aws configure set ',
      'npm config set a.token ',
      'echo a | ',
      'echo a | sudo -S | ',
      "printf 'A_TOKEN=%s' ",
      'sudo -S <<< ',
      'sudo -k ',
      'curl -b ',
      'zip \\\n',
      'DB_PW=',
      'A_PAT=a1 '
    ]
    for (const unit of near)
      expectLinear(maskCapture, (size) => unit.repeat(Math.ceil(size / unit.length)), unit)
  }, 300_000)
})

/** Lines that hold no password: the flag means something else there, or the value is not written. */
const HARMLESS = [
  'docker run -p 8080:80 nginx',
  'docker run -d -p 127.0.0.1:5432:5432 postgres',
  'mkdir -p build/out',
  `ssh -p 2222 deploy@${HOST} uptime`,
  `scp -P 2222 notes.txt deploy@${HOST}:/tmp`,
  'cp -p notes.txt backup/',
  `curl -k https://${HOST}/health`,
  `curl -sk -w '%{http_code}\\n' https://${HOST}/`,
  `curl -b cookies.txt -c cookies.txt https://${HOST}/`,
  `curl -b "$COOKIE" https://${HOST}/`,
  "grep -P '\\d+' app.log",
  'grep -w warning app.log',
  'grep -rn -k 2 pattern .',
  'ps aux | grep zip',
  'zip -r out.zip notes',
  'zip -P "$ZIP_PASS" out.zip notes.txt',
  'zip -P "$(pass show work/zip)" out.zip notes.txt',
  '7z x in.7z -p"$ARCHIVE_PASS"',
  '7z x -p in.7z',
  'openssl x509 -in cert.pem -noout -dates',
  'openssl enc -d -aes256 -pass env:ENC_PASS -in b -out a',
  'openssl enc -d -aes256 -pass file:./pass.txt -in b -out a',
  'openssl enc -d -aes256 -k "$ENC_KEY" -in b -out a',
  'ldapsearch -x -W -D cn=admin -b dc=example',
  'ldapsearch -x -w "$LDAP_PW" -b dc=example',
  'mongosh -p "$MONGO_PW" --port 27017',
  'mongosh --port 27017 shop',
  'mysql -u app -p shop',
  'mysql -u app -p$DB_PASS shop',
  'sshpass -e ssh -p 2222 deploy@host uptime',
  'htpasswd -b .htpasswd admin "$HTPASSWD_PW"',
  'htpasswd -b .htpasswd admin $(pass show web)',
  'htpasswd -c users admin',
  'htpasswd -D users admin',
  'net use',
  'net use Z: \\\\server\\share /user:bob',
  'net use Z: \\\\server\\share * /user:bob',
  'net use Z: /delete',
  `smbclient -L //${HOST} -N -U guest%`,
  `smbclient //${HOST}/share -U bob`,
  'curl -u "$USER:$TOKEN" https://api.example.invalid/',
  'npm config set registry https://registry.example.invalid/',
  'npm config get //registry.example.invalid/:_authToken',
  'npm config set //registry.example.invalid/:_authToken "$NPM_TOKEN"',
  'aws configure set region us-east-1',
  'aws configure set aws_secret_access_key "$AWS_SECRET"',
  'aws configure get aws_secret_access_key',
  'git config user.name "Sam Rivers"',
  'git config credential.helper store',
  'git config --global core.editor vim',
  'git config --unset github.token',
  'git config --get github.token',
  'echo "$PW" | sudo -S apt update',
  'echo $(pass show work) | sudo -S apt update',
  'pass show work/npm | docker login -u bot --password-stdin',
  'cat token.txt | gh auth login --with-token',
  'gh auth login --with-token <<< "$GH_PAT"',
  'echo done | sudo tee /etc/motd',
  'echo ready | sudo -s',
  'echo hello || sudo -S true',
  'echo hello | grep -S hello',
  `printf 'NAME=%s\\n' demo >> .env`,
  `printf 'API_TOKEN=%s\\n' "$API_TOKEN" >> .env`,
  `printf 'API_TOKEN=%s\\n' "$(pass show api)" >> .env`,
  'DB_PW="$DB_PASSWORD" ./deploy.sh',
  'JWT_SIGNING=false',
  'CODE_SIGNING=disabled',
  'GH_PAT=$(gh auth token)',
  'LOG_PAT=*.log',
  'DATABASE_DSN=sqlite:///var/data/app.db',
  'PGPASS=~/.pgpass'
]

describe('harmless commands stay as they were typed', () => {
  it('keeps them, alone and on a longer line', () => {
    const changed: string[] = []
    for (const line of HARMLESS)
      for (const text of [line, `cd app && ${line}`, `${line} && echo ok`])
        if (maskCapture(text) !== text) changed.push(`${text} → ${maskCapture(text)}`)
    expect(changed).toEqual([])
  })
})

const env = 'process.env'
const V = VALUES[0]

/** A default written as ordinary code writes one, past the spellings of the first slice. */
const DEFAULTS: [string, string][] = [
  ['on the line after ||', `const apiKey =\n  ${env}.API_KEY ||\n  '${V}'`],
  ['the operator first', `const apiKey = ${env}.API_KEY\n  || '${V}'`],
  ['a wrapped ??', `const apiKey =\n  ${env}.API_KEY ??\n  "${V}"`],
  ['a wrapped ternary', `const apiKey = isCi\n  ? ${env}.API_KEY\n  : '${V}'`],
  ['a getter over lines', `'secret' => env(\n  'API_SECRET',\n  '${V}'\n),`],
  ['a getter with a last comma', `const apiKey = getEnv(\n  'API_KEY',\n  '${V}',\n)`],
  ['Python default=', `api_key = os.getenv("API_KEY", default="${V}")`],
  ['getEnv', `const apiKey = getEnv('API_KEY', '${V}')`],
  ['Go getEnv', `apiKey := getEnv("API_KEY", "${V}")`]
]

/** The 30 harmless lines the check of the first slice aimed at these rules; 13 were changed. */
const AIMED = [
  `const name = ${env}.APP_NAME || 'harnu'`,
  `const key = event.key || 'Enter'`,
  `const tokenType = res.token_type ?? 'Bearer'`,
  `const secretName = ${env}.SECRET_NAME || 'prod/app'`,
  `const tokenFile = env('TOKEN_FILE', 'tokens.json')`,
  `const authMode = config.get('auth.mode', 'sanctum')`,
  `const guard = env('AUTH_GUARD', 'web_v2')`,
  `const ttl = ${env}.JWT_TOKEN_EXPIRY || '3600s'`,
  `const algorithm = config.tokenAlgorithm ?? 'HS256'`,
  `const cookie = ${env}.AUTH_COOKIE || 'harnu_session'`,
  `const scope = ${env}.AUTH_SCOPE ?? 'read:user'`,
  `const rule = rules.password || 'required|min:8'`,
  `const url = ${env}.AUTH_URL || 'http://localhost:4000'`,
  `"password": "auth.password.label",`,
  `"passwordHint": "passwordRequirements",`,
  `"passwordLabel": "Kennwortbestätigung",`,
  `"confirmPassword": "Confirmação de senha",`,
  `"senha": "Palavra-passe",`,
  `"passwordConfirmation": "Confirmation",`,
  `passwordGrant: "src/Auth/OAuth2/PasswordGrant.ts",`,
  `resetPasswordRoute: '/api/v1/Auth/ResetPassword',`,
  `type="password" autocomplete="current-password"`,
  `inputType = showPassword ? 'text' : 'password'`,
  'echo "$TOKEN" | docker login ghcr.io -u me --password-stdin',
  'cat token.txt | gh auth login --with-token',
  'gh auth token | docker login ghcr.io -u me --password-stdin',
  'pass show work/npm | npm login --password-stdin',
  'set -x PATH $HOME/.local/bin $PATH',
  'set -x AUTH_MODE oauth2',
  'ALTER ROLE app WITH LOGIN PASSWORD NULL;'
]

describe('the defaults and counts named in BUG-395 hold', () => {
  it('hides a default written over lines, after default= and in getEnv()', () => {
    const left = DEFAULTS.filter(([, text]) => maskCapture(text) !== text.replace(V, redacted))
    expect(left.map(([name, text]) => `${name}: ${maskCapture(text)}`)).toEqual([])
  })

  it('changes at most 5 of the 30 aimed harmless lines', () => {
    expect(AIMED).toHaveLength(30)
    const changed = AIMED.filter((line) => maskCapture(line) !== line)
    expect(changed.length, changed.join('\n')).toBeLessThanOrEqual(5)
  })

  it('has no check of its own in lintSecrets, so no shape can skip the mask', () => {
    // A shape goes into the shared list of `secret-patterns.ts`, where a test asks the mask to hide
    // it. A check written here would refuse a write that the mask made.
    const source = readFileSync('src/main/mcp/memory-core.ts', 'utf8')
    const body = /export function lintSecrets\([\s\S]*?\n}\n/.exec(source)?.[0]
    expect(body?.replace(/\s+/g, ' ').trim()).toBe(
      'export function lintSecrets(text: string): { ok: true } | { ok: false; kind: string } { ' +
        'const kind = findSecret(text) return kind === null ? { ok: true } : { ok: false, kind } }'
    )
  })

  it('takes linear time on 5 MB of short keyed values', () => {
    for (const unit of [`key ?: 'abc9' `, `key || 'abc9' `, `, 'abc9') `])
      expectLinear(
        maskCapture,
        (size) => unit.repeat(Math.ceil(size / unit.length)),
        unit,
        UP_TO_5_MB
      )
  }, 300_000)

  it('takes linear time on the wrapped forms', () => {
    for (const unit of ['token ||\n', 'token\n|| ', `env(\n'A_TOKEN',\n`, ", default='"])
      expectLinear(maskCapture, (size) => unit.repeat(Math.ceil(size / unit.length)), unit)
  }, 120_000)

  it('refuses no write that the mask made of a wrapped default', () => {
    for (const [name, text] of DEFAULTS)
      expect(lintSecrets(maskCapture(text)), name).toEqual({ ok: true })
  })
})

const redacted = '[redacted:credential-default]'

describe('a tool named inside a quoted string', () => {
  const password = j('Zq9', 'xLm2', 'Ra7', 'vT4')

  it('reads no password past the quote that closes the string', () => {
    const lines = [
      "grep 'sshpass -p ' deploy.sh && echo 'done'",
      'echo "start it with mysql -p" >> notes.md && echo "ok"',
      'rg "openssl enc -k" src "docs"',
      "run('zip -P ', name)",
      "run('zip -P ', 'name')",
      "run(f'zip -P ', name, 'out')",
      "exec('sshpass -p ', 'ssh', 'host')",
      "['htpasswd -b', 'users', 'admin', 'none']",
      "echo 'ldapsearch -w' | wc -c",
      'git commit -m "docs: redis-cli -a" --author "bot"',
      'zip -P {password} out.zip notes.txt'
    ]
    expect(lines.filter((line) => maskCapture(line) !== line)).toEqual([])
  })

  it('still hides one written inside the string', () => {
    const lines = [
      `ssh host 'mysql -u root -p${password}' && echo ok`,
      `bash -c "sshpass -p '${password}' ssh host"`,
      `bash -c "echo ${password} | sudo -S true"`,
      `it's run with zip -P ${password} out.zip`,
      `the line isn't long: mysql -p'${password}' shop`,
      `run \`redis-cli -a ${password}\` in the container`
    ]
    expect(lines.map(maskCapture)).toEqual(
      lines.map((line) => line.replace(password, '[redacted:credential]'))
    )
  })
})

describe('a command line whose words run on', () => {
  it('is read once, whatever names a tool inside them', { timeout: 120_000 }, () => {
    const units = ['/zip', 'zip(', 'zip $(', 'zip a$(', 'echo $( ', 'zip "', "' zip ", '" zip -P ']
    for (const unit of units)
      for (const prefix of ['', '"'])
        expectLinear(
          maskCapture,
          (size) => prefix + unit.repeat(Math.ceil(size / unit.length)),
          prefix + unit
        )
  })
})

describe('a changed pattern', () => {
  it('raises PROMPT_INDEX_SCHEMA, so what was kept is masked again', () => {
    expect(PROMPT_INDEX_SCHEMA).toBeGreaterThan(6)
  })
})
