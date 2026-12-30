/**
 * The two corpora of the C-S-1 check: texts that hold a secret and lines that hold none, judged by
 * the mask together. Every secret is made up and put together here at run time from a seeded
 * generator, so no committed file holds a literal that a secret scanner would flag.
 */

export interface Case {
  group: string
  name: string
  text: string
  /** The pieces of the value that must not stay. */
  secrets: string[]
}

/** What an env file, a shell line, a config file, a header or prose holds. */
function secretCases(): Case[] {
  const out: Case[] = []
  let seed = 7
  const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
  const pick = (set: string, len: number): string =>
    Array.from({ length: len }, () => set[rnd(set.length)]).join('')
  const LOW = 'abcdefghijkmnpqrstuvwxyz'
  const UP = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const NUM = '23456789'
  const AN = LOW + UP + NUM
  const j = (...p: string[]): string => p.join('')
  /** mixed password with symbols */
  const pw = () =>
    j(pick(UP, 2), pick(LOW, 3), '!', pick(NUM, 2), '#', pick(LOW, 3), '$', pick(AN, 2))
  /** plain password: letters and digits */
  const plain = () => j(pick(LOW, 5), pick(NUM, 2), pick(UP, 3))
  const tok = (n = 32): string => j(pick(AN, n - 2), pick(NUM, 2))

  /** name, how common (must | should | minor), build() -> [text, ...secretParts] */
  const S = (name: string, common: string, f: () => string[]): void => {
    const [text, ...secrets] = f()
    out.push({ group: common, name, text, secrets })
  }

  // env files and shells
  S('env DB_PASSWORD with symbols', 'must', () => {
    const s = pw()
    return [`DB_PASSWORD=${s}`, s]
  })
  S('export STRIPE_SECRET', 'must', () => {
    const s = tok()
    return [`export STRIPE_SECRET=${s}`, s]
  })
  S('DATABASE_URL postgres userinfo', 'must', () => {
    const s = plain()
    return [`DATABASE_URL=postgres://app:${s}@db.internal:5432/app`, s]
  })
  S('quoted app password with spaces', 'must', () => {
    const a = pick(LOW, 4),
      b = pick(LOW, 4),
      c = pick(LOW, 4),
      d = pick(LOW, 4)
    return [`MAIL_PASSWORD="${a} ${b} ${c} ${d}"`, a, b, c, d]
  })
  S('Laravel APP_KEY base64', 'must', () => {
    const s = tok(43)
    return [`APP_KEY=base64:${s}=`, s]
  })
  S('PGPASSWORD inline', 'must', () => {
    const s = plain()
    return [`PGPASSWORD=${s} psql -h db -U app`, s]
  })
  S('MYSQL_PWD inline', 'should', () => {
    const s = plain()
    return [`MYSQL_PWD=${s} mysqldump app > dump.sql`, s]
  })
  S('AWS_SECRET_ACCESS_KEY', 'must', () => {
    const s = j(tok(18), '/', tok(10), '+', tok(10))
    return [`AWS_SECRET_ACCESS_KEY=${s}`, ...s.split(/[/+]/)]
  })
  S('ini password = value', 'must', () => {
    const s = pw()
    return [`[database]\nuser = app\npassword = ${s}`, s]
  })
  S('lower-case .env password=', 'should', () => {
    const s = plain()
    return [`password=${s}`, s]
  })
  S('actions env GH_TOKEN', 'must', () => {
    const s = tok()
    return [`env:\n  GH_TOKEN: ${s}`, s]
  })
  S('env password letters only', 'should', () => {
    const s = pick(LOW, 14)
    return [`DB_PASSWORD=${s}`, s]
  })
  S('env password digits only', 'minor', () => {
    const s = pick(NUM, 10)
    return [`DB_PASSWORD=${s}`, s]
  })
  S('env short password 6', 'minor', () => {
    const s = j(pick(LOW, 4), pick(NUM, 2))
    return [`DB_PASSWORD=${s}`, s]
  })

  // curl
  S('curl Bearer header', 'must', () => {
    const s = tok()
    return [`curl -H "Authorization: Bearer ${s}" https://api.example.com/me`, s]
  })
  S('curl -u user:pw', 'must', () => {
    const s = plain()
    return [`curl -u admin:${s} https://api.example.com`, s]
  })
  S('curl apikey header', 'must', () => {
    const s = tok()
    return [`curl -H 'apikey: ${s}' https://x.example.co/rest/v1/t`, s]
  })
  S('curl PRIVATE-TOKEN header', 'must', () => {
    const s = tok(20)
    return [`curl -H "PRIVATE-TOKEN: ${s}" https://gitlab.example.com/api/v4/projects`, s]
  })
  S('curl X-Auth-Token header', 'should', () => {
    const s = tok()
    return [`curl -H "X-Auth-Token: ${s}" https://api.example.com`, s]
  })
  S('curl json password body', 'must', () => {
    const s = pw()
    return [`curl -d '{"username":"a","password":"${s}"}' https://api.example.com/login`, s]
  })
  S('curl form client_secret', 'must', () => {
    const s = tok()
    return [
      `curl -d "grant_type=client_credentials&client_id=x&client_secret=${s}" https://auth.example.com/token`,
      s
    ]
  })
  S('query access_token', 'must', () => {
    const s = tok()
    return [`curl https://api.example.com/me?access_token=${s}`, s]
  })
  S('curl --user quoted', 'should', () => {
    const s = pw()
    return [`curl --user "admin:${s}" https://api.example.com`, s]
  })

  // docker and k8s
  S('docker run -e POSTGRES_PASSWORD', 'must', () => {
    const s = plain()
    return [`docker run -e POSTGRES_PASSWORD=${s} -d postgres:16`, s]
  })
  S('docker login -p', 'must', () => {
    const s = tok()
    return [`docker login -u bot -p ${s} registry.example.com`, s]
  })
  S('echo pw | docker login stdin', 'should', () => {
    const s = tok()
    return [`echo ${s} | docker login -u bot --password-stdin`, s]
  })
  S('compose yaml MYSQL_ROOT_PASSWORD', 'must', () => {
    const s = plain()
    return [`    environment:\n      MYSQL_ROOT_PASSWORD: ${s}`, s]
  })
  S('k8s Secret data base64', 'should', () => {
    const s = Buffer.from(pw()).toString('base64')
    return [`kind: Secret\ndata:\n  password: ${s}`, s.replace(/=+$/, '')]
  })
  S('k8s env name/value pair', 'must', () => {
    const s = plain()
    return [`        - name: DB_PASSWORD\n          value: ${s}`, s]
  })
  S('kubectl --from-literal', 'should', () => {
    const s = pw()
    return [`kubectl create secret generic db --from-literal=password=${s}`, s]
  })

  // databases
  S('ALTER USER WITH PASSWORD', 'must', () => {
    const s = pw()
    return [`ALTER USER app WITH PASSWORD '${s}';`, s]
  })
  S('IDENTIFIED BY', 'must', () => {
    const s = plain()
    return [`CREATE USER 'app'@'%' IDENTIFIED BY '${s}';`, s]
  })
  S('mysql -pPASS', 'must', () => {
    const s = plain()
    return [`mysql -uroot -p${s} app`, s]
  })
  S('redis-cli -a', 'should', () => {
    const s = plain()
    return [`redis-cli -h cache -a ${s} ping`, s]
  })
  S('ADO connection string', 'should', () => {
    const s = pw()
    return [`Server=db;Database=app;User Id=sa;Password=${s};TrustServerCertificate=true`, s]
  })
  S('mongodb+srv userinfo', 'must', () => {
    const s = plain()
    return [`mongodb+srv://app:${s}@cluster0.example.net/app?retryWrites=true`, s]
  })
  S('redis url empty user', 'should', () => {
    const s = plain()
    return [`redis://:${s}@localhost:6379/0`, s]
  })
  S('pgpass line', 'minor', () => {
    const s = plain()
    return [`db.internal:5432:app:app_user:${s}`, s]
  })

  // json / php / code
  S('json apiKey', 'must', () => {
    const s = tok()
    return [`  "apiKey": "${s}",`, s]
  })
  S('json client_secret symbols', 'must', () => {
    const s = pw()
    return [`{"client_secret": "${s}"}`, s]
  })
  S('php array password', 'must', () => {
    const s = pw()
    return [`    'password' => '${s}',`, s]
  })
  S('php define DB_PASSWORD', 'must', () => {
    const s = pw()
    return [`define('DB_PASSWORD', '${s}');`, s]
  })
  S('js const apiKey', 'must', () => {
    const s = tok()
    return [`const apiKey = '${s}'`, s]
  })
  S('python SECRET_KEY quoted', 'must', () => {
    const s = j(tok(20), '-%&*', tok(12))
    return [`SECRET_KEY = 'django-insecure-${s}'`, ...s.split('-%&*')]
  })
  S('terraform password', 'should', () => {
    const s = pw()
    return [`  password = "${s}"`, s]
  })
  S('npmrc _authToken', 'must', () => {
    const s = tok(36)
    return [`//registry.npmjs.org/:_authToken=${s}`, s]
  })

  // shell flags and prompts
  S('sshpass -p', 'should', () => {
    const s = plain()
    return [`dev@box:~$ sshpass -p ${s} ssh root@host`, s]
  })
  S('--token flag', 'must', () => {
    const s = tok()
    return [`vercel deploy --prod --token ${s}`, s]
  })
  S('--api-key= flag', 'must', () => {
    const s = tok()
    return [`mytool sync --api-key=${s}`, s]
  })
  S('--client-secret flag', 'should', () => {
    const s = tok()
    return [`az login --service-principal -u appid --client-secret ${s} --tenant t`, s]
  })
  S('set -x trace export', 'should', () => {
    const s = tok()
    return [`+ export DEPLOY_TOKEN=${s}`, s]
  })
  S('openssl -passin', 'minor', () => {
    const s = plain()
    return [`openssl rsa -in k.pem -passin pass:${s}`, s]
  })
  S('htpasswd -b', 'minor', () => {
    const s = plain()
    return [`htpasswd -b .htpasswd admin ${s}`, s]
  })

  // git text
  S('git diff + line', 'must', () => {
    const s = tok()
    return [`+API_TOKEN=${s}`, s]
  })
  S('git remote oauth2 url', 'must', () => {
    const s = tok(20)
    return [`origin\thttps://oauth2:${s}@gitlab.com/x/y.git (fetch)`, s]
  })
  S('git clone token as user', 'must', () => {
    const s = tok(30)
    return [`git clone https://${s}@git.example.com/o/r.git`, s]
  })
  S('commit subject with a token', 'should', () => {
    const s = tok()
    return [`chore: rotate token ${s}`, s]
  })
  S('heroku config output', 'should', () => {
    const s = tok()
    return [`SENTRY_API_KEY:      ${s}`, s]
  })
  S('docker inspect Env array', 'should', () => {
    const s = plain()
    return [`            "DB_PASSWORD=${s}",`, s]
  })

  // prose
  S('prose: the password is X', 'should', () => {
    const s = pw()
    return [`the password is ${s}, use it on staging`, s]
  })
  S('prose: use token X', 'should', () => {
    const s = tok()
    return [`use this token ${s} for staging`, s]
  })
  S('prose: password: X then words', 'should', () => {
    const s = plain()
    return [`password: ${s} and the user is admin`, s]
  })
  S('prose non-English senha', 'should', () => {
    const s = pw()
    return [`a senha do banco: ${s}`, s]
  })
  S('markdown table row', 'minor', () => {
    const s = pw()
    return [`| password | ${s} |`, s]
  })

  // keys and cut lines
  const pemBody = () => Array.from({ length: 5 }, () => tok(64))
  S('multi-line private key', 'must', () => {
    const b = pemBody()
    return [
      `-----BEGIN ${'RSA PRIVATE'} KEY-----\n${b.join('\n')}\n-----END ${'RSA PRIVATE'} KEY-----`,
      ...b
    ]
  })
  S('private key cut, no END', 'must', () => {
    const b = pemBody()
    return [`-----BEGIN ${'OPENSSH PRIVATE'} KEY-----\n${b.join('\n')}`, ...b]
  })
  S('private key JSON escaped', 'must', () => {
    const b = pemBody()
    return [
      `"private_key": "-----BEGIN ${'PRIVATE'} KEY-----\\n${b.join('\\n')}\\n-----END ${'PRIVATE'} KEY-----\\n",`,
      ...b
    ]
  })
  S('private key tail only (head cut)', 'should', () => {
    const b = pemBody()
    return [`${b.join('\n')}\n-----END ${'RSA PRIVATE'} KEY-----`, ...b]
  })
  S('JWT bare', 'must', () => {
    const a = j('ey', 'J', tok(20)),
      b = j('ey', 'J', tok(30)),
      c = tok(40)
    return [`token was ${a}.${b}.${c} and it failed`, b, c]
  })
  S('bearer JWT cut mid-way', 'should', () => {
    const a = j('ey', 'J', tok(20)),
      b = j('ey', 'J', tok(30))
    return [`Authorization: Bearer ${a}.${b}`, b]
  })
  S('env line cut with ellipsis', 'minor', () => {
    const s = plain()
    return [`DB_PASSWORD=${s}…`, s]
  })

  // vendor shapes
  S('GitHub classic PAT bare', 'must', () => {
    const s = j('gh', 'p_', tok(36))
    return [`my key ${s}`, s.slice(4)]
  })
  S('GitHub fine-grained PAT', 'must', () => {
    const s = j('github', '_pat_', tok(22), '_', tok(59))
    return [`${s}`, s.slice(11, 33), s.slice(34)]
  })
  S('OpenAI project key', 'must', () => {
    const s = j('sk', '-proj-', tok(48))
    return [`OPENAI=${s}`, s.slice(8)]
  })
  S('Anthropic key', 'must', () => {
    const s = j('sk', '-ant-', 'api03-', tok(80))
    return [`key is ${s}`, s.slice(13)]
  })
  S('Stripe live secret', 'must', () => {
    const s = j('sk', '_live_', tok(24))
    return [`Stripe::setApiKey('${s}')`, s.slice(8)]
  })
  S('Stripe webhook secret', 'should', () => {
    const s = j('wh', 'sec_', tok(32))
    return [`stripe listen --forward-to x # ${s}`, s.slice(6)]
  })
  S('Google API key', 'must', () => {
    const s = j('AI', 'za', tok(35))
    return [`maps key ${s}`, s.slice(4)]
  })
  S('Google OAuth ya29', 'should', () => {
    const s = j('ya', '29.', tok(60))
    return [`access ${s}`, s.slice(5)]
  })
  S('Google OAuth client secret', 'should', () => {
    const s = j('GOC', 'SPX-', tok(28))
    return [`secret is ${s}`, s.slice(7)]
  })
  S('Slack bot token', 'must', () => {
    const s = j('xo', 'xb-', pick(NUM, 12), '-', pick(NUM, 13), '-', tok(24))
    return [`${s}`, s.slice(-24)]
  })
  S('AWS access key id', 'must', () => {
    const s = j('AK', 'IA', pick(UP + NUM, 16))
    return [`aws_access_key_id = ${s}`, s.slice(4)]
  })
  S('GitLab glpat bare', 'must', () => {
    const s = j('gl', 'pat-', tok(20))
    return [`${s}`, s.slice(6)]
  })
  S('npm token bare', 'should', () => {
    const s = j('np', 'm_', tok(36))
    return [`${s}`, s.slice(4)]
  })
  S('Twilio auth token env', 'should', () => {
    const s = pick('0123456789abcdef', 32)
    return [`TWILIO_AUTH_TOKEN=${s}`, s]
  })
  S('Supabase service role env', 'should', () => {
    const s = tok(40)
    return [`SUPABASE_SERVICE_ROLE_KEY=${s}`, s]
  })
  S('Set-Cookie header', 'should', () => {
    const s = tok(40)
    return [`Set-Cookie: session=${s}; Path=/; HttpOnly`, s]
  })
  S('ssh-keygen -N passphrase', 'minor', () => {
    const s = plain()
    return [`ssh-keygen -t ed25519 -N '${s}' -f k`, s]
  })
  S('yaml password quoted symbols', 'must', () => {
    const s = pw()
    return [`  password: "${s}"`, s]
  })
  S('yaml password bare symbols', 'must', () => {
    const s = pw()
    return [`  password: ${s}`, s]
  })
  S('camelCase dbPassword json', 'must', () => {
    const s = pw()
    return [`{ "dbPassword": "${s}", "host": "db" }`, s]
  })
  S('camelCase accessToken json', 'must', () => {
    const s = tok()
    return [`{"accessToken":"${s}","expires":3600}`, s]
  })
  S('aws cli json SecretAccessKey', 'must', () => {
    const s = tok(40)
    return [`    "SecretAccessKey": "${s}",`, s]
  })
  S('env quoted secret symbols', 'must', () => {
    const s = pw()
    return [`JWT_SECRET='${s}'`, s]
  })
  S('json-in-log password unquoted key', 'should', () => {
    const s = plain()
    return [`connecting { host: 'db', password: '${s}' }`, s]
  })

  return out
}

/** Ordinary spellings of the shapes the spec lists under S-1. */
function spellings(): Case[] {
  const out: Case[] = []
  let seed = 99
  const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
  const pick = (set: string, len: number): string =>
    Array.from({ length: len }, () => set[rnd(set.length)]).join('')
  const LOW = 'abcdefghijkmnpqrstuvwxyz'
  const UP = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const NUM = '23456789'
  const AN = LOW + UP + NUM
  const word = () => pick(LOW, 3) + pick(NUM, 2) + pick(UP, 3) + pick(LOW, 2)
  const tok = (n = 30): string => pick(AN, n - 2) + pick(NUM, 2)
  const b64 = (s: string): string => Buffer.from(s).toString('base64')
  const C = (group: string, name: string, f: () => string[]): void => {
    const [text, ...secrets] = f()
    out.push({ group, name, text, secrets })
  }

  // env-style names, _PASSWORD 9 chars
  for (const [label, make] of [
    ['9 chars letters+digits', () => word().slice(0, 9)],
    ['starts with $', () => '$' + word()],
    ['starts with <', () => '<' + word()],
    ['starts with {', () => '{' + word()],
    ['holds a space, quoted', () => null],
    ['holds #', () => word().slice(0, 5) + '#' + word().slice(0, 5)],
    ['holds ;', () => word().slice(0, 5) + ';' + word().slice(0, 5)],
    ['holds ,', () => word().slice(0, 5) + ',' + word().slice(0, 5)],
    ['holds &', () => word().slice(0, 5) + '&' + word().slice(0, 5)],
    ['holds (', () => word().slice(0, 5) + '(' + word().slice(0, 5)],
    ['holds ", single quoted', () => null],
    ['holds |', () => word().slice(0, 5) + '|' + word().slice(0, 5)]
  ]) {
    if (label === 'holds a space, quoted') {
      C('env', `DB_PASSWORD ${label}`, () => {
        const a = word(),
          b = word()
        return [`DB_PASSWORD="${a} ${b}"`, a, b]
      })
      continue
    }
    if (label === 'holds ", single quoted') {
      C('env', `DB_PASSWORD ${label}`, () => {
        const a = word(),
          b = word()
        return [`DB_PASSWORD='${a}"${b}'`, a, b]
      })
      continue
    }
    C('env', `DB_PASSWORD ${label}`, () => {
      const s = make()
      return [`DB_PASSWORD=${s}`, ...s.split(/[#;,&(|]/).map((x) => x.replace(/^[$<{]/, ''))]
    })
  }
  C('env', 'export with spaces around =', () => {
    const s = word()
    return [`SESSION_SECRET = ${s}`, s]
  })
  C('env', 'ENV KEY value (Dockerfile, space form)', () => {
    const s = word()
    return [`ENV DB_PASSWORD ${s}`, s]
  })
  C('env', 'PHP $_ENV assignment', () => {
    const s = word()
    return [`$_ENV['APP_SECRET'] = '${s}';`, s]
  })
  C('env', 'powershell $env:', () => {
    const s = word()
    return [`$env:API_TOKEN = "${s}"`, s]
  })
  C('env', 'windows set', () => {
    const s = word()
    return [`set API_TOKEN=${s}`, s]
  })
  C('env', 'php env() default', () => {
    const s = word()
    return [`'password' => env('DB_PASSWORD', '${s}'),`, s]
  })
  C('env', 'shell default ${X:-v}', () => {
    const s = word()
    return [`DB_PASSWORD=\${DB_PASSWORD:-${s}}`, s]
  })
  C('env', 'SECRET_KEY_BASE hex', () => {
    const s = pick('0123456789abcdef', 128)
    return [`SECRET_KEY_BASE=${s}`, s]
  })
  C('env', 'API_KEY letters only', () => {
    const s = pick(LOW + UP, 32)
    return [`API_KEY=${s}`, s]
  })
  C('env', 'API_KEY digits only', () => {
    const s = pick(NUM, 32)
    return [`API_KEY=${s}`, s]
  })
  C('env', 'API_KEY in yaml with colon', () => {
    const s = tok()
    return [`API_KEY: ${s}`, s]
  })
  C('env', 'JSON "API_KEY": v', () => {
    const s = tok()
    return [`"API_KEY": "${s}",`, s]
  })
  C('env', 'compose list "- API_KEY=v"', () => {
    const s = tok()
    return [`      - API_KEY=${s}`, s]
  })
  C('env', 'markdown backticks', () => {
    const s = tok()
    return [`set \`API_KEY=${s}\` first`, s]
  })
  C('env', 'mixed case Api_Key', () => {
    const s = tok()
    return [`Api_Key=${s}`, s]
  })

  // yaml / json password and client secret with symbols
  for (const [label, val] of [
    ['starts with !', () => '!' + word()],
    ['starts with @', () => '@' + word()],
    ['starts with $', () => '$' + word() + '!'],
    ['starts with %', () => '%' + word()],
    ['starts with [', () => '[' + word()],
    ['starts with {', () => '{' + word()],
    ['starts with <', () => '<' + word()],
    ['holds a space', () => word() + ' ' + word()],
    ['holds #', () => word() + '#' + word()],
    ['holds ,', () => word() + ',' + word()],
    ['holds }', () => word() + '}' + word()],
    ['holds )', () => word() + ')' + word()],
    ['holds .', () => word() + '.' + word()],
    ['dot + paren', () => 'a.' + word() + '(' + word()]
  ]) {
    const parts = (s) =>
      s
        .split(/[ #,}).(]/)
        .map((x) => x.replace(/^[!@$%[{<]/, ''))
        .filter((x) => x.length > 5)
    C('yaml', `yaml quoted password ${label}`, () => {
      const s = val()
      return [`password: "${s}"`, ...parts(s)]
    })
    C('yaml', `json client_secret ${label}`, () => {
      const s = val()
      return [`{"client_secret":"${s}","x":1}`, ...parts(s)]
    })
  }
  C('yaml', 'json escaped quote inside password', () => {
    const a = word(),
      b = word()
    return [`{"password":"${a}\\"${b}"}`, a, b]
  })
  C('yaml', 'json-in-string log line', () => {
    const s = word() + '!x'
    return [`body="{\\"password\\":\\"${s}\\"}"`, s.slice(0, -2)]
  })
  C('yaml', 'PASSWORD uppercase json key', () => {
    const s = word() + '!x'
    return [`{"PASSWORD":"${s}"}`, s.slice(0, -2)]
  })
  C('yaml', 'passwd key', () => {
    const s = word() + '!x'
    return [`passwd: ${s}`, s.slice(0, -2)]
  })
  C('yaml', 'yaml block scalar', () => {
    const s = word()
    return [`password: |\n  ${s}!q`, s]
  })
  C('yaml', 'clientSecret camel', () => {
    const s = word() + '~x.y'
    return [`"clientSecret": "${s}"`, s.slice(0, 10)]
  })

  // headers
  C('hdr', 'Authorization Basic', () => {
    const s = b64(`admin:${word()}`)
    return [`Authorization: Basic ${s}`, s.replace(/=+$/, '')]
  })
  C('hdr', 'authorization lower basic in JSON', () => {
    const s = b64(`admin:${word()}`)
    return [`{"authorization":"Basic ${s}"}`, s.replace(/=+$/, '')]
  })
  C('hdr', 'JS object Authorization', () => {
    const s = tok()
    return [`headers: { 'Authorization': 'token ${s}' }`, s]
  })
  C('hdr', 'PHP header array Authorization', () => {
    const s = tok()
    return [`'Authorization' => 'Bearer ${s}',`, s]
  })
  C('hdr', 'Authorization raw token no scheme', () => {
    const s = tok()
    return [`Authorization: ${s}`, s]
  })
  C('hdr', 'Authorization ApiKey scheme', () => {
    const s = tok()
    return [`Authorization: ApiKey ${s}`, s]
  })
  C('hdr', 'x-api-key curl', () => {
    const s = tok()
    return [`-H "x-api-key: ${s}"`, s]
  })
  C('hdr', 'X-API-KEY JSON', () => {
    const s = tok()
    return [`"X-API-KEY": "${s}"`, s]
  })
  C('hdr', 'x-api-key php array', () => {
    const s = tok()
    return [`'x-api-key' => '${s}',`, s]
  })
  C('hdr', 'x-api-key python dict', () => {
    const s = tok()
    return [`headers = {'x-api-key': '${s}'}`, s]
  })
  C('hdr', 'x-api-key letters only', () => {
    const s = pick(LOW + UP, 32)
    return [`x-api-key: ${s}`, s]
  })
  C('hdr', 'Cookie second pair', () => {
    const s = tok()
    return [`Cookie: theme=dark; session=${s}`, s]
  })
  C('hdr', 'Cookie third pair, curl', () => {
    const s = tok()
    return [`curl -H 'Cookie: a=1; b=2; connect.sid=${s}' https://x.example.com`, s]
  })
  C('hdr', 'Cookie JSON', () => {
    const s = tok()
    return [`"cookie": "session=${s}; path=/"`, s]
  })
  C('hdr', 'Cookie laravel_session urlencoded', () => {
    const s = tok(120)
    return [
      `Cookie: XSRF-TOKEN=${s.slice(0, 60)}%3D; laravel_session=${s.slice(60)}%3D`,
      s.slice(0, 60),
      s.slice(60)
    ]
  })

  // telegram, sendgrid, hf, webhooks, azure, npmrc, docker, netrc
  const tg = () => pick(NUM, 10) + ':AA' + tok(33)
  C('vendor', 'telegram bare', () => {
    const s = tg()
    return [`bot ${s} ok`, s.slice(11)]
  })
  C('vendor', 'telegram URL', () => {
    const s = tg()
    return [`https://api.telegram.org/bot${s}/sendMessage`, s.slice(11)]
  })
  C('vendor', 'telegram env', () => {
    const s = tg()
    return [`TELEGRAM_BOT_TOKEN=${s}`, s.slice(11)]
  })
  C('vendor', 'sendgrid', () => {
    const s = 'SG' + '.' + tok(22) + '.' + tok(43)
    return [`key ${s}.`, s.slice(3, 25), s.slice(26)]
  })
  C('vendor', 'huggingface', () => {
    const s = 'hf' + '_' + tok(34)
    return [`login ${s}`, s.slice(3)]
  })
  C('vendor', 'slack webhook', () => {
    const s = tok(24)
    return [`https://hooks.slack.com/services/T0${pick(UP, 8)}/B0${pick(UP, 8)}/${s}`, s]
  })
  C('vendor', 'slack workflow webhook', () => {
    const s = tok(24)
    return [
      `https://hooks.slack.com/workflows/T0${pick(UP, 8)}/A0${pick(UP, 8)}/${pick(NUM, 18)}/${s}`,
      s
    ]
  })
  C('vendor', 'slack triggers webhook', () => {
    const s = tok(32)
    return [`https://hooks.slack.com/triggers/T0${pick(UP, 8)}/${pick(NUM, 13)}/${s}`, s]
  })
  C('vendor', 'discord webhook', () => {
    const s = tok(68)
    return [`https://discord.com/api/webhooks/${pick(NUM, 18)}/${s}`, s]
  })
  C('vendor', 'discordapp webhook', () => {
    const s = tok(68)
    return [`https://discordapp.com/api/webhooks/${pick(NUM, 18)}/${s}`, s]
  })
  C('vendor', 'discord versioned webhook', () => {
    const s = tok(68)
    return [`https://discord.com/api/v10/webhooks/${pick(NUM, 18)}/${s}`, s]
  })
  C('vendor', 'azure AccountKey', () => {
    const s = b64(tok(64))
    return [
      `DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=${s};EndpointSuffix=core.windows.net`,
      s.replace(/=+$/, '')
    ]
  })
  C('vendor', 'azure SharedAccessKey', () => {
    const s = b64(tok(32))
    return [
      `Endpoint=sb://x.servicebus.windows.net/;SharedAccessKeyName=k;SharedAccessKey=${s}`,
      s.replace(/=+$/, '')
    ]
  })
  C('vendor', 'npmrc authToken quoted', () => {
    const s = tok(36)
    return [`//registry.npmjs.org/:_authToken="${s}"`, s]
  })
  C('vendor', 'npmrc _auth', () => {
    const s = b64(`u:${word()}`)
    return [`//registry.example.com/:_auth=${s}`, s.replace(/=+$/, '')]
  })
  C('vendor', 'npmrc _password', () => {
    const s = b64(word())
    return [`//registry.example.com/:_password=${s}`, s.replace(/=+$/, '')]
  })
  C('vendor', 'docker config auth entry', () => {
    const s = b64(`bot:${word()}`)
    return [
      `{\n  "auths": {\n    "registry.example.com": {\n      "auth": "${s}"\n    }\n  }\n}`,
      s.replace(/=+$/, '')
    ]
  })
  C('vendor', 'netrc one line', () => {
    const s = word()
    return [`machine api.example.com login bot password ${s}`, s]
  })
  C('vendor', 'netrc three lines', () => {
    const s = word()
    return [`machine api.example.com\n  login bot\n  password ${s}`, s]
  })
  C('vendor', 'netrc default', () => {
    const s = word()
    return [`default login bot password ${s}`, s]
  })
  C('vendor', 'netrc password only line', () => {
    const s = word()
    return [`  password ${s}`, s]
  })

  // flags
  C('flag', '--password v', () => {
    const s = word()
    return [`tool --password ${s}`, s]
  })
  C('flag', '--password=v', () => {
    const s = word()
    return [`tool --password=${s}`, s]
  })
  C('flag', "--password 'a b'", () => {
    const a = word(),
      b = word()
    return [`tool --password '${a} ${b}'`, a, b]
  })
  C('flag', '--password="v!"', () => {
    const s = word()
    return [`tool --password="${s}!x"`, s]
  })
  C('flag', '--password word only', () => {
    const s = pick(LOW, 10)
    return [`tool --password ${s}`, s]
  })
  C('flag', 'mysql -p attached', () => {
    const s = word()
    return [`mysql -u root -p${s} db`, s]
  })
  C('flag', "mysql -p'quoted'", () => {
    const s = word()
    return [`mysql -u root -p'${s}!x' db`, s]
  })
  C('flag', 'mysql -p symbols', () => {
    const a = word(),
      b = word()
    return [`mysql -h db -p${a}!@${b} db`, a, b]
  })
  C('flag', 'mysqldump -p', () => {
    const s = word()
    return [`mysqldump -u root -p${s} app`, s]
  })
  C('flag', 'sail mysql -p', () => {
    const s = word()
    return [`docker compose exec mysql mysql -u sail -p${s}`, s]
  })
  C('flag', 'mariadb -p', () => {
    const s = word()
    return [`mariadb -uroot -p${s}`, s]
  })
  C('flag', 'mysql -p letters only', () => {
    const s = pick(LOW, 10)
    return [`mysql -uroot -p${s} app`, s]
  })
  C('flag', 'curl -u plain', () => {
    const s = word()
    return [`curl -u bot:${s} https://x.example.com`, s]
  })
  C('flag', 'curl -su', () => {
    const s = word()
    return [`curl -su bot:${s} https://x.example.com`, s]
  })
  C('flag', 'curl -sS -u', () => {
    const s = word()
    return [`curl -sS -u bot:${s} https://x.example.com`, s]
  })
  C('flag', 'curl -ubot:pw attached', () => {
    const s = word()
    return [`curl -ubot:${s} https://x.example.com`, s]
  })
  C('flag', "curl -u 'bot:pw'", () => {
    const s = word()
    return [`curl -u 'bot:${s}' https://x.example.com`, s]
  })
  C('flag', 'curl -u bot:"pw"', () => {
    const s = word()
    return [`curl -u bot:"${s}" https://x.example.com`, s]
  })
  C('flag', 'curl --user=bot:pw', () => {
    const s = word()
    return [`curl --user=bot:${s} https://x.example.com`, s]
  })
  C('flag', 'curl -u after url', () => {
    const s = word()
    return [`curl https://x.example.com/a -u bot:${s}`, s]
  })
  C('flag', 'curl -u on continued line', () => {
    const s = word()
    return [`curl https://x.example.com \\\n  -u bot:${s}`, s]
  })
  C('flag', 'curl -u api key as user', () => {
    const s = tok()
    return [`curl -u ${s}: https://api.example.com`, s]
  })
  C('flag', 'curl -u $USER:literal', () => {
    const s = word()
    return [`curl -u "$API_USER:${s}" https://x.example.com`, s]
  })
  C('flag', 'curl -u email user', () => {
    const s = word()
    return [`curl -u dev@example.com:${s} https://x.example.com`, s]
  })

  // url user, query
  C('url', 'token as url user', () => {
    const s = tok()
    return [`https://${s}@host.example.com/r.git`, s]
  })
  C('url', 'token:x-oauth-basic', () => {
    const s = tok()
    return [`https://${s}:x-oauth-basic@host.example.com/r.git`, s]
  })
  C('url', 'x-access-token:token', () => {
    const s = tok()
    return [`https://x-access-token:${s}@host.example.com/r.git`, s]
  })
  C('url', 'sentry dsn', () => {
    const s = pick('0123456789abcdef', 32)
    return [`https://${s}@o1.ingest.example.io/2`, s]
  })
  C('url', 'password with @', () => {
    const a = word(),
      b = word()
    return [`postgres://app:${a}@${b}@db/app`, a, b]
  })
  C('url', 'api_key query', () => {
    const s = tok()
    return [`/v1?api_key=${s}&page=2`, s]
  })
  C('url', 'apikey query', () => {
    const s = tok()
    return [`/v1?apikey=${s}`, s]
  })
  C('url', 'apiKey query', () => {
    const s = tok()
    return [`/v1?a=1&apiKey=${s}`, s]
  })
  C('url', 'key query', () => {
    const s = tok()
    return [`/v1?key=${s}`, s]
  })
  C('url', 'sig query percent', () => {
    const s = tok()
    return [`/blob?sv=2024&sig=${s}%3D&se=1`, s]
  })
  C('url', 'api_key query quoted in curl', () => {
    const s = tok()
    return [`curl "https://x.example.com/v1?api_key=${s}"`, s]
  })
  C('url', 'api_key html entity', () => {
    const s = tok()
    return [`href="/v1?a=1&amp;api_key=${s}"`, s]
  })
  C('url', 'api_key letters only', () => {
    const s = pick(LOW + UP, 32)
    return [`/v1?api_key=${s}`, s]
  })

  return out
}

export const CORPUS: Case[] = secretCases()
export const SPELLINGS: Case[] = spellings()

/** Lines of code, config and prose that hold no secret. */
export const HARMLESS: string[] = [
  'const key = cacheKey(user.id)',
  'token_count: 128000',
  'commit 9f2c4a1b7d8e3f60a1b2c3d4e5f60718293a4b5c',
  'id: 550e8400-e29b-41d4-a716-446655440000',
  'image digest sha256:9b2c1f0e8d7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c',
  'see src/auth/token-refresh.ts:42',
  "$table->string('password');",
  "'password' => ['required', 'string', 'min:8'],",
  "'password' => Hash::make($request->password),",
  'if (!user.password) return',
  "const password = formData.get('password')",
  'fix(auth): reset password flow for SSO users',
  'The token: we decided to keep it in the keychain',
  'Use --password-stdin instead of -p',
  'mkdir -p src/components && cp -p file1 file2',
  'ssh -p 2222 deploy@host',
  'docker run -p 8080:80 nginx',
  'mysql -h db -P 3306 -u root -p',
  'curl -u "$USER:$PASS" https://api.example.com',
  'Authorization: Bearer ${token}',
  'headers: { Authorization: `Bearer ${accessToken}` }',
  'API_KEY=your-api-key-here',
  'CACHE_KEY=users:list:v2',
  'STORAGE_KEY=om2tab.theme',
  'DEFAULT_SORT_KEY=createdAt_v2',
  'JIRA_KEY=PROJ-2310',
  'IDEMPOTENCY_KEY=req_1234abcd',
  'GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
  'client_secret: null',
  '    "cookie": "0.7.2",',
  '    "js-cookie": "^3.0.5",',
  'Cookie: the consent banner must show before any is set',
  'https://github.com/org/repo/pull/412#issuecomment-183',
  'git@github.com:org/repo.git',
  'npm i @types/node@20.11.5',
  'const sig = buildSignature(params)',
  'GET /api/items?api_key=:apiKey&page=2',
  'Set the x-api-key header from config.apiKey',
  'x-api-key: required for all routes',
  'password: bcrypt hashed, never returned',
  "secret: process.env.SESSION_SECRET ?? ''",
  "protected $primaryKey = 'uuid';",
  "->middleware('auth:sanctum')",
  "Route::middleware(['auth:api', 'verified'])",
  'BYPASS: true',
  "tokenizer = AutoTokenizer.from_pretrained('bert-base-uncased')",
  'the login password field needs autocomplete="current-password"',
  'machine learning login flow with password reset',
  'the --password option was removed in v2',
  '-u, --user <user:password>  Server user and password',
  "TypeError: Cannot read properties of undefined (reading 'token')",
  'ssh_key_path: ~/.ssh/id_ed25519',
  'AWS_ACCESS_KEY_ID is missing from the environment',
  'feat: add api_key rotation (closes #412)',
  '--color-accent-ink: #1a1a1f;',
  'const tokenKey = `session:${id}`',
  "localStorage.getItem('om2tab.theme')",
  'password: z.string().min(8).max(72),',
  'token: string | null',
  'apiKey: config.services.stripe.key,',
  "'key' => env('STRIPE_KEY'),",
  "'secret' => env('AWS_SECRET_ACCESS_KEY'),",
  'password: ${{ secrets.DOCKER_PASSWORD }}',
  'secrets: inherit',
  'passwordInput.type = "password"',
  '{"token_expires_in": 3600, "refresh_token_rotation": true}',
  'usage: input_tokens=15234 output_tokens=812 cache_read_tokens=120934',
  'mkdir -p2 build',
  'DB_PASSWORD=',
  'export API_URL=https://api.example.com/v2',
  'the auth: middleware checks the session cookie first',
  'ssh-add -t 3600 ~/.ssh/key',
  'run `mysql -u root -proot` in the sail container',
  'MONKEY_KEY_HANDLER=onKeyDown2'
]

/** Lines a digest is made of. */
export const DIGEST_LINES = {
  fileLine: [
    'see src/main/mcp/secret-patterns.ts:242 for the list',
    'fixed in app/Http/Controllers/Auth/PasswordController.php:88',
    'the bug is at src/auth/token-refresh.ts:42',
    'src/main/mcp/token-store.ts:31 builds it',
    'app/Models/ApiKey.php:12 has the cast',
    'tests/api-key.test.ts:120 fails',
    'password.blade.php:5 renders the field',
    'config/secrets.yml:14 names the entry',
    'src/main/session-token.ts:7:15 - error TS2304',
    'auth.ts:40 checks the session'
  ],
  commitSubject: [
    'auth: add the login screen',
    'auth: OAuth2 login for SSO users',
    'auth: 2FA codes by email',
    'auth: SSO/OIDC discovery',
    'auth: fix',
    'token: add_refresh handler',
    'secret: rotate weekly from CI',
    'password: reset flow for SSO users',
    'fix(auth): reset password flow',
    'feat(token): v2 refresh endpoint',
    'chore(secrets): move to vault',
    'api-key: scope per project',
    'fix: password: validation message',
    'refactor(auth): `TokenStore` owns the cache',
    'pass: flaky test retried'
  ],
  lastMessage: [
    "'password' => Hash::make($request->password),",
    "'secret' => env('AWS_SECRET_ACCESS_KEY'),",
    "'token' => Str::random(40),",
    "'password' => bcrypt($data['password']),",
    '$password = $request->input("password");',
    'const token = req.headers.authorization',
    'const secret = config.get("jwt")',
    'token := os.Getenv("GITHUB_TOKEN")',
    'password = os.environ["DB_PASSWORD"]',
    'apiKey: process.env.API_KEY,',
    'apiKey: config.services.stripe.key,',
    'this.token = response.data.token;',
    'password: passwordSchema,',
    "->middleware('auth:sanctum')",
    'The fix is in the `auth: sanctum` guard.',
    'Set `token: ${{ secrets.GITHUB_TOKEN }}` in the workflow.',
    'Cause: the password: field was never validated.',
    'The new column is reset_token: nullable string.',
    'Result: inputTokens: 5000, outputTokens: 800.',
    'refresh_token: rotated on every use',
    'csrf_token() is now read from the meta tag',
    'password_confirmation: required|same:password',
    "'password' => 'required|min:8|confirmed',"
  ]
}
