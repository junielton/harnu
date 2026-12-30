/**
 * The one mask on every copy (memory capture gaps S-1): `maskCapture` hides every listed shape and
 * leaves the listed lines alone. Every value here is made up and put together at run time.
 */
import { describe, expect, it } from 'vitest'
import { firstRealPrompt } from '../src/main/claude-reader-derive'
import { lintSecrets } from '../src/main/mcp/memory-core'
import { maskCapture } from '../src/main/mcp/prompt-mask-core'
import { findSecret, secretKinds } from '../src/main/mcp/secret-patterns'
import { CORPUS, DIGEST_LINES, HARMLESS, SPELLINGS, type Case } from './helpers/capture-corpus'
import { LEFT_LINES, SHAPES } from './helpers/capture-shapes'
import { body, j } from './helpers/secret-fixtures'
import { expectLinear, UP_TO_5_MB } from './helpers/linear-time'

const VALUE = j('Zq9', 'xLm2', 'Ra7', 'vT4', 'bN8', 'kW3')
const PASSWORD = j('PASS', 'WORD')
const password = PASSWORD.toLowerCase()

/** Code that reads a secret: it is not one. */
const READS_A_SECRET = [
  'apiKey = process.env.API_KEY',
  'const apiKey = process.env.OPENAI_API_KEY',
  `${password} = process.env.DB_${PASSWORD}`,
  `${password}: process.env.DB_${PASSWORD},`,
  `const ${password} = generatePassword()`,
  'api_key = load_api_key()',
  'secret: crypto.randomBytes(32)',
  'secret = getSecret()',
  `${password}: user.${password},`,
  'apiKey: import.meta.env.VITE_API_KEY',
  `token: request.headers.get('authorization')`,
  `${password} = input.${password};`,
  `${password} = os.environ["DB_${PASSWORD}"]`,
  `$${password} = $request->input("${password}");`,
  `'secret' => env('X'),`,
  'const token = req.headers.authorization',
  `Set apiKey = process.env.API_KEY in config.ts`
]

/** Placeholders and names that only look like a key to the write lint. */
const LINT_PLACEHOLDERS = [
  'Set SLACK_URL to https://hooks.slack.com/services/your-workspace/your-channel',
  'class hf_transformersModelLoaderForSequenceClassification'
]

const prefixed = (start: string, size: number): string => j(start, body(size, 'aB3dE5fG7h'))
const whsec = prefixed(['wh', 'sec_'].join(''), 32)
const gocspx = prefixed(['GOC', 'SPX-'].join(''), 28)
const ya29 = prefixed(['ya', '29.'].join(''), 60)

/** [name, text with a secret, the secret, a harmless neighbour] */
const COMMON: [string, string, string, string][] = [
  [
    'SQL WITH PASSWORD',
    `ALTER USER app WITH ${PASSWORD} '${VALUE}';`,
    VALUE,
    `ALTER TABLE users ADD COLUMN ${password} varchar(255);`
  ],
  [
    'SQL IDENTIFIED BY',
    `CREATE USER 'app'@'%' IDENTIFIED BY '${VALUE}';`,
    VALUE,
    'each row is identified by the email column'
  ],
  [
    'docker login -p',
    `docker login -u bot -p ${VALUE} registry.example.invalid`,
    VALUE,
    'docker run -p 8080:80 nginx'
  ],
  [
    'Kubernetes name and value',
    `        - name: DB_${PASSWORD}\n          value: ${VALUE}`,
    VALUE,
    '        - name: LOG_LEVEL\n          value: debug'
  ],
  [
    'Kubernetes on two lines',
    `        - name: DB_${PASSWORD}\n          value: ${VALUE}`.replace('\\n', '\n'),
    VALUE,
    '        - name: LOG_LEVEL\n          value: debug'.replace('\\n', '\n')
  ],
  [
    'PHP define',
    `define('DB_${PASSWORD}', '${VALUE}');`,
    VALUE,
    `define('APP_TITLE', 'Harnu Demo');`
  ],
  [
    'password tag',
    `<${password}>${VALUE}</${password}>`,
    VALUE,
    `<${password}Policy>strict</${password}Policy>`
  ],
  [
    'gh secret set',
    `gh secret set API_TOKEN --body ${VALUE}`,
    VALUE,
    'gh pr create --body "fixes the login"'
  ],
  [
    'SQL WITH LOGIN PASSWORD',
    `CREATE ROLE app WITH LOGIN ${PASSWORD} '${VALUE}';`,
    VALUE,
    `CREATE ROLE readers WITH NOLOGIN;`
  ],
  [
    'piped to --password-stdin',
    `echo ${VALUE} | docker login -u bot --password-stdin`,
    VALUE,
    `echo "$GHCR_PAT" | docker login ghcr.io -u bot --password-stdin`
  ],
  [
    'piped to --with-token',
    `echo "${VALUE}" | gh auth login --with-token`,
    VALUE,
    `cat token.txt | gh auth login --with-token`
  ],
  ['fish set -x', `set -gx API_TOKEN ${VALUE}`, VALUE, `set -x EDITOR /usr/bin/nvim`],
  ['whsec format', `stripe listen # ${whsec}`, whsec.slice(6), 'whsec_ starts a webhook key'],
  ['GOCSPX format', `use ${gocspx} here`, gocspx.slice(7), 'GOCSPX- keys are rotated'],
  ['ya29 format', `access ${ya29}`, ya29.slice(5), 'ya29 is how a Google access token starts']
]

describe('maskCapture', () => {
  it('hides every listed shape', () => {
    const left: string[] = []
    for (const [name, text, secret] of SHAPES) {
      const once = maskCapture(text)
      // Half of a value is already too much. A marker's kind is Harnu's own word, not the value:
      // `url-password` holds the end of a made-up one.
      const out = once.replace(/\[redacted(?::[a-z-]+)?\]/g, '[x]')
      const half = secret.slice(0, Math.ceil(secret.length / 2))
      if (out.includes(half) || out.includes(secret.slice(-half.length)))
        left.push(`${name}: ${once}`)
      expect(maskCapture(once), `${name}: a second pass`).toBe(once)
    }
    expect(left).toEqual([])
  })

  it('leaves the listed lines', () => {
    const changed = LEFT_LINES.filter((line) => maskCapture(line) !== line)
    expect(changed.map((line) => `${line} → ${maskCapture(line)}`)).toEqual([])
    const page = LEFT_LINES.join('\n')
    expect(maskCapture(page)).toBe(page)
  })

  it('holds on shapes and lines the lists do not name', () => {
    const v = j('Zq9', 'xLm2', 'Ra7', 'vT4', 'bN8', 'kW3')
    const secret = j('sec', 'ret')
    const password = j('pass', 'word')
    const hidden = [
      `export STRIPE_${secret.toUpperCase()}='${v}'`,
      `docker run -e REDIS_${password.toUpperCase()}=${v} redis`,
      `${secret}_access_key = "${v}"`,
      `aws_${secret}_access_key = ${v}`,
      `jdbc:postgresql://h.invalid/db?user=a&${password}=${v}`,
      `https://oauth2:${v}@git.example.invalid/r.git`,
      // An env key's value longer than the mask reads back, digits or not.
      `DEPLOY_KEY=${body(300, 'abcdefg')}`
    ]
    expect(
      hidden.filter((t) => maskCapture(t).includes(v) || maskCapture(t).includes('abcdefg'))
    ).toEqual([])
    const kept = [
      'auth: 2 tests fail on main',
      'token: expired, ask for a new one',
      'the cache key: user:42:profile',
      'FOREIGN_KEY=user_id',
      'DEPLOY_KEY=not-yet-set',
      'tokens: 1.2k in, 340 out',
      'SSH_AUTH_SOCK=/run/user/1000/keyring/ssh',
      `${password} reset: send the email again`,
      `${password}: str | None = None`,
      'Cookie: the banner hides the button'
    ]
    expect(kept.filter((t) => maskCapture(t) !== t)).toEqual([])
  })

  it('takes linear time on near-matches of the new shapes', () => {
    const near = [
      'A_KEY=',
      'A_KEY=a1',
      '_TOKEN=',
      'pass: ',
      'auth: a ',
      'token: ab ',
      'x-api-key: ',
      'cookie: a=',
      '"auth": "',
      'machine a login b ',
      'password ',
      '?sig=',
      '_authToken=',
      '123456789:',
      'SG.',
      'SG.aaaaaaaaaaaaaaaaaaaaaa.',
      'hf_',
      'https://hooks.slack.com/services/',
      'discord.com/api/webhooks/1/',
      'AccountKey='
    ]
    for (const unit of near)
      expectLinear(maskCapture, (size) => unit.repeat(Math.ceil(size / unit.length)), unit)
  }, 300_000)

  it('masks 5 MB of near-matches in time that grows as the text does', () => {
    const units = ['pass: a ', 'A_KEY=a ', 'cookie: ', 'machine a password ', 'token: the ']
    for (const unit of units)
      expectLinear(
        maskCapture,
        (size) => unit.repeat(Math.ceil(size / unit.length)),
        unit,
        UP_TO_5_MB
      )
  }, 300_000)
})

/** Shapes of the corpus the mask is known to leave; the check of this slice accepted them. */
const KNOWN_GAPS = [
  'htpasswd -b',
  'markdown table row',
  'pgpass line',
  'ssh-keygen -N passphrase',
  'echo pw | docker login stdin',
  'private key tail only (head cut)',
  'prose non-English senha',
  'prose: use token X',
  'commit subject with a token'
]

/** Whether any run of 6 characters of `secret` is still in `out`; a marker's kind is not it. */
function survives(out: string, secret: string): boolean {
  const text = out.replace(/\[redacted(?::[a-z-]+)?\]/g, '[x]')
  if (secret.length <= 6) return text.includes(secret)
  for (let i = 0; i + 6 <= secret.length; i++)
    if (text.includes(secret.slice(i, i + 6))) return true
  return false
}

const leaks = (cases: Case[]): string[] =>
  cases
    .filter(({ text, secrets }) => secrets.some((s) => survives(maskCapture(text), s)))
    .map(({ name, text }) => `${name}: ${maskCapture(text)}`)

const damaged = (lines: string[]): string[] =>
  lines.filter((l) => maskCapture(l) !== l).map((l) => `${l} → ${maskCapture(l)}`)

describe('one table of hidden shapes and harmless lines', () => {
  it('hides every ordinary spelling of a listed shape', () => {
    expect(leaks(SPELLINGS)).toEqual([])
  })

  it('hides the secrets of the corpus, but the known gaps', () => {
    expect(leaks(CORPUS.filter((c) => !KNOWN_GAPS.includes(c.name)))).toEqual([])
  })

  it('keeps the lines a developer searches for', () => {
    expect(damaged(DIGEST_LINES.fileLine)).toEqual([])
    expect(damaged(DIGEST_LINES.commitSubject).length).toBeLessThanOrEqual(1)
    expect(damaged(DIGEST_LINES.lastMessage).length).toBeLessThanOrEqual(2)
    expect(damaged(HARMLESS).length).toBeLessThanOrEqual(5)
  })

  it('leaves nothing the write lint would refuse', () => {
    const texts = [
      ...[...CORPUS, ...SPELLINGS].map((c) => c.text),
      ...SHAPES.map(([, text]) => text),
      ...HARMLESS,
      ...Object.values(DIGEST_LINES).flat(),
      ...LEFT_LINES,
      ...LINT_PLACEHOLDERS
    ]
    const refused = texts.filter((t) => findSecret(maskCapture(t)) !== null)
    expect(refused.map((t) => `${findSecret(maskCapture(t))}: ${maskCapture(t)}`)).toEqual([])
  })

  it('lets a memory write hold code that reads a secret, and a placeholder', () => {
    const lines = [...READS_A_SECRET, ...LINT_PLACEHOLDERS]
    expect(lines.filter((l) => !lintSecrets(l).ok)).toEqual([])
    expect(lines.filter((l) => maskCapture(l) !== l)).toEqual([])
  })

  it('hides the common shapes beside the listed ones, not their harmless neighbours', () => {
    const left: string[] = []
    for (const [name, text, secret, neighbour] of COMMON) {
      if (survives(maskCapture(text), secret)) left.push(`${name}: ${maskCapture(text)}`)
      if (maskCapture(neighbour) !== neighbour)
        left.push(`${name}, harmless: ${maskCapture(neighbour)}`)
    }
    expect(left).toEqual([])
  })

  it('refuses a write that holds one of the three fixed formats of this list', () => {
    for (const [name, text] of COMMON.filter(([n]) => n.endsWith('format')))
      expect(lintSecrets(text), name).toMatchObject({ ok: false })
  })

  it('takes linear time on near-matches of the context rules', () => {
    const near = [
      "env('A_KEY', '",
      "define('PASSWORD', '",
      'IDENTIFIED BY ',
      "WITH PASSWORD '",
      'ENV A_KEY ',
      'password: |\n  ',
      '  password a1\n',
      '<password>',
      '- name: A_KEY\n  value: ',
      'docker login ',
      'gh secret set ',
      'token: a ',
      'auth: add ',
      'secret: a.',
      'password: a(',
      'password=your-'
    ]
    for (const unit of near)
      expectLinear(maskCapture, (size) => unit.repeat(Math.ceil(size / unit.length)), unit)
  }, 300_000)
})

describe('the first prompt the reader cuts', () => {
  const prefix = 'please check why this call fails on staging '.repeat(3).slice(0, 89)

  it.each(
    SHAPES.filter(([name]) => /^(vendor (github-token|jwt)|Telegram token|Hugging)/.test(name))
  )('holds no part of a %s that the cut would have split', (_name, text, secret) => {
    const title = firstRealPrompt([`${prefix} ${text} thanks`])
    expect(title.length).toBeLessThanOrEqual(120)
    // What the cut left of the value: nothing of it may be there.
    for (let i = 0; i + 12 <= secret.length; i++)
      expect(title).not.toContain(secret.slice(i, i + 12))
  })

  it('hides a short token in a URL user position, not an account name', () => {
    const short = j('wbh28', 'HRZvi', 'qKp47')
    const url = `https://${short}:x-oauth-basic@host.example.invalid/r.git`
    expect(maskCapture(url)).not.toContain(short)
    const account = 'postgres://app_user_2024:[redacted:url-password]@db.example.invalid/app'
    expect(maskCapture(account)).toBe(account)
  })

  it('is the same as before when there is nothing to hide', () => {
    const long = `fix the login\u200b page ${'and then the next one '.repeat(20)}`
    expect(firstRealPrompt([long])).toBe(long.trim().slice(0, 120))
  })
})

/** A value made of nothing but words: what a person types when asked for a long password. */
const PHRASE_WORD = j('Sunshine', 'isgoodforyou')
const env = 'process.env'

/** Code that reads a secret and writes a default beside it: `[spelling, the same with no secret]`. */
const DEFAULTS: [string, string][] = [
  [`const apiKey = ${env}.API_KEY || '${VALUE}'`, `const apiKey = ${env}.API_KEY || ''`],
  [`const apiKey = ${env}.API_KEY ?? "${VALUE}"`, `const region = ${env}.REGION ?? "us-east-1"`],
  [
    `const apiKey = import.meta.env.VITE_KEY || '${VALUE}'`,
    `const apiKey = import.meta.env.VITE_KEY || fallbackKey`
  ],
  [`apiKey: ${env}.API_KEY || '${VALUE}',`, `apiKey: ${env}.API_KEY || '<your-api-key>',`],
  [
    `${password} = os.environ.get("DB_${PASSWORD}") or "${VALUE}"`,
    `${password} = os.environ.get("DB_${PASSWORD}") or "changeme"`
  ],
  [
    `${password} = os.getenv("DB_${PASSWORD}", "${VALUE}")`,
    `${password} = os.getenv("DB_${PASSWORD}", "")`
  ],
  [
    `api_key = os.environ.get("API_KEY", "${VALUE}")`,
    `api_key = os.environ.get("API_KEY", "test")`
  ],
  [
    `$${password} = getenv('DB_${PASSWORD}') ?: '${VALUE}';`,
    `$${password} = getenv('DB_${PASSWORD}') ?: null;`
  ],
  [
    `'${password}' => env('DB_${PASSWORD}', '${VALUE}'),`,
    `'guard' => config('auth.guard', 'web_session'),`
  ],
  [
    `$apiKey = $config['api_key'] ?? '${VALUE}';`,
    `$apiUrl = $config['api_url'] ?? 'https://api.example.test/v2';`
  ],
  [`secret = ENV.fetch('API_SECRET', '${VALUE}')`, `secret = ENV.fetch('API_SECRET', 'dummy')`],
  [`token = ENV['API_TOKEN'] || '${VALUE}'`, `token = ENV['API_TOKEN'] || 'x-api-token'`],
  [
    `const token = isCi ? ${env}.TOKEN : '${VALUE}'`,
    `const kind = isSecret ? 'red_500' : 'gray_400'`
  ],
  [
    `${password}: config.get('db.${password}', '${VALUE}'),`,
    `${password}: config.get('db.${password}', 'root'),`
  ],
  [`export API_TOKEN="\${API_TOKEN:-${VALUE}}"`, `export LOG_LEVEL="\${LOG_LEVEL:-verbose-2}"`],
  [
    `      DB_${PASSWORD}: \${DB_${PASSWORD}:-${VALUE}}`,
    `      DB_${PASSWORD}: \${DB_${PASSWORD}:-}`
  ],
  [`const apiKey = getApiKey() || '${VALUE}'`, `const apiKey = getApiKey() || 'none'`],
  [`apiKey = readKey('prod', '${VALUE}')`, `apiKey = readKey('prod', 'default')`]
]

/** `n` hexadecimal characters. */
const hex = (n: number): string => body(n, '0a9f3c7b5e1d')

/** One bare value of every shape the write lint has, by kind. */
const BARE: Record<string, string> = {
  'private-key-block': `-----BEGIN ${'PRIVATE'} KEY-----\n${body(64)}\n-----END ${'PRIVATE'} KEY-----`,
  'anthropic-key': prefixed(['sk', '-ant-'].join(''), 40),
  'openai-project-key': prefixed(['sk', '-proj-'].join(''), 40),
  'openai-key': prefixed(['sk', '-'].join(''), 40),
  'stripe-key': prefixed(['sk', '_live_'].join(''), 32),
  'aws-access-key-id': j('AK', 'IA', 'Q3EXAMPLE7ZR4TWP'),
  'github-fine-grained-token': prefixed(['github', '_pat_'].join(''), 40),
  'github-token': prefixed(['gh', 'p_'].join(''), 36),
  'gitlab-token': prefixed(['gl', 'pat-'].join(''), 24),
  'npm-token': prefixed(['npm', '_'].join(''), 36),
  'pypi-token': prefixed(['pypi', '-'].join(''), 60),
  'slack-token': prefixed(['xox', 'b-'].join(''), 30),
  'google-api-key': prefixed(['AI', 'za'].join(''), 35),
  'telegram-bot-token': j('123456789', ':AA', body(33)),
  'sendgrid-key': j('SG', '.', body(22), '.', body(43)),
  'huggingface-token': prefixed(['hf', '_'].join(''), 34),
  'stripe-webhook-secret': whsec,
  'google-oauth-secret': gocspx,
  'google-access-token': ya29,
  'slack-webhook': j('https://hooks.slack', '.com/services/T04AB12CD/B05EF34GH/', body(24)),
  'discord-webhook': j('https://discord', '.com/api/webhooks/123456789012345678/', body(68)),
  'azure-account-key': j('Account', 'Key=', body(60), '=='),
  jwt: j('ey', 'J', body(20), '.', 'ey', 'J', body(30), '.', body(30)),
  'bearer-token': j('Bear', 'er ', body(30)),
  'url-password': `postgres://app:${VALUE}@db.example.test/app`,
  'credential-default': `apiKey = ${env}.API_KEY || '${VALUE}'`,
  'credential-assignment': `${password}: ${VALUE}`,
  'harnu-scoped-bearer': j('scp', '_', body(24), '.', '0123456789abcdef'.repeat(3).slice(0, 40)),
  'twilio-api-key': j('S', 'K', hex(32)),
  'shopify-token': j('shp', 'at_', hex(32)),
  'digitalocean-token': j('dop', '_v1_', hex(64)),
  'databricks-token': j('da', 'pi', hex(32)),
  'age-secret-key': j('AGE-SECRET-', 'KEY-1', body(58, 'QPZRY9X8GF2T')),
  'linear-key': j('lin_', 'api_', body(40)),
  'newrelic-user-key': j('NR', 'AK-', body(27, 'QPZRY9X8GF2T')),
  'grafana-service-token': j('gl', 'sa_', body(32), '_', hex(8)),
  'doppler-token': j('dp.', 'pt.', body(43)),
  'postman-key': j('PM', 'AK-', hex(24), '-', hex(34)),
  'rubygems-key': j('ruby', 'gems_', hex(48)),
  'sentry-user-token': j('snt', 'ryu_', hex(64)),
  'perplexity-key': j('pp', 'lx-', body(48)),
  'shippo-token': j('shippo_', 'live_', hex(40)),
  'heroku-key': j('HRKU-', 'AA', body(58)),
  'gitlab-other-token': j('gl', 'dt-', body(20))
}

describe('a default written beside code that reads a secret', () => {
  it('is hidden by the mask and refused by the write lint, and only the literal goes', () => {
    const left: string[] = []
    for (const [line] of DEFAULTS) {
      const out = maskCapture(line)
      if (survives(out, VALUE)) left.push(`mask: ${line}`)
      if (lintSecrets(line).ok) left.push(`lint: ${line}`)
      if (lintSecrets(out).ok === false) left.push(`lint after mask: ${out}`)
      const kept = line.split(VALUE)
      if (!out.startsWith(kept[0]) || !out.endsWith(kept[1])) left.push(`more than it: ${out}`)
    }
    expect(left).toEqual([])
  })

  it('keeps an empty string, a placeholder, a stand-in word, a variable and a non-secret', () => {
    const touched = DEFAULTS.map(([, line]) => line).filter(
      (line) => maskCapture(line) !== line || !lintSecrets(line).ok
    )
    expect(touched).toEqual([])
  })
})

describe('a default in prose, and one the wide mask uncovers', () => {
  it.each(['test', 'root', 'dummy'])("keeps the stand-in %s as a getter's default", (word) => {
    for (const line of [
      `'${password}' => env('DB_${PASSWORD}', '${word}'),`,
      `${password} = os.getenv("DB_${PASSWORD}", "${word}")`
    ])
      expect(maskCapture(line)).toBe(line)
  })
  it.each([
    'see `collapseToken` or `collapseResolvedTokens` for both',
    'the `auth` or `disconnected` states',
    'const url = process.env.TOKEN_URL || "https://user:<token>@host/x"'
  ])('keeps %s', (line) => {
    expect(maskCapture(line)).toBe(line)
    expect(lintSecrets(line)).toEqual({ ok: true })
  })

  it('leaves nothing the lint refuses when a mask moves where the expression starts', () => {
    const line = `DB_${PASSWORD}=a1.b2.c3d4e5f6g7@host, Authorization || "${VALUE}"`
    const out = maskCapture(`SECRET_KEY_BASE=string) && ${line}`)
    expect(lintSecrets(out)).toEqual({ ok: true })
  })
})

describe('every shape of the write lint', () => {
  it('has a sample here, so a new shape cannot skip the mask', () => {
    expect(Object.keys(BARE).sort()).toEqual([...secretKinds].sort())
  })

  it.each(Object.entries(BARE))('%s is hidden by the mask, bare', (_kind, text) => {
    const out = maskCapture(text)
    expect(out).toContain('[redacted')
    expect(lintSecrets(out)).toEqual({ ok: true })
  })

  it('takes linear time on a run of scoped bearer prefixes', () => {
    for (const unit of [j('scp', '_'), j('scp', '_') + 'a'.repeat(20) + '.'])
      expectLinear(maskCapture, (size) => unit.repeat(Math.ceil(size / unit.length)), unit)
  }, 120_000)
})

describe('quoted values after a password name', () => {
  it.each([
    `${password}: "${PHRASE_WORD}"`,
    `'${password}' => '${PHRASE_WORD}',`,
    `const ${password} = "${PHRASE_WORD}"`,
    `${password}: "${j('k8f/Qz2mm4/', 'pl9.key')}"`,
    `DB_${PASSWORD}="Sunshine"`
  ])('hides %s', (line) => {
    const out = maskCapture(line)
    expect(out).toContain('[redacted')
    expect(lintSecrets(out)).toEqual({ ok: true })
  })

  it.each([
    `${password}: "Password"`,
    `${password}: "${j('Purple monkey ', 'dishwasher')}"`,
    `confirm${password[0].toUpperCase()}${password.slice(1)}: "Confirm${password}"`,
    `${password}: "Enter your ${password}"`,
    `${password}File: "config/secrets/db.php"`,
    `title: "Authentication"`
  ])('keeps %s', (line) => {
    expect(maskCapture(line)).toBe(line)
  })

  it('lets a memory write hold an accessor whose name has a digit', () => {
    for (const line of [
      `secret = ${env}.S3_SECRET_KEY`,
      `${password}: import.meta.env.VITE_AUTH0_SECRET`
    ]) {
      expect(lintSecrets(line), line).toEqual({ ok: true })
      expect(maskCapture(line)).toBe(line)
    }
  })
})

describe('a long first prompt whose key block masks to a short marker', () => {
  it('holds no part of a token that stands across the window edge', () => {
    const key = `-----BEGIN ${'PRIVATE'} KEY-----\n${`${body(64)}\n`.repeat(61)}-----END ${'PRIVATE'} KEY-----\n`
    const secret = body(36)
    for (let at = 4_060; at < 4_096; at++) {
      const prompt = `${`${key}${' x'.repeat(2_000)}`.slice(0, at)} ${j('gh', 'p_', secret)} end`
      const title = firstRealPrompt([prompt])
      expect(survives(title, secret), `token at ${at}: ${title}`).toBe(false)
    }
  })
})
