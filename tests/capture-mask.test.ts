/**
 * The one mask on every copy (memory capture gaps S-1): `maskCapture` hides every listed shape and
 * leaves the listed lines alone. Every value here is made up and put together at run time.
 */
import { describe, expect, it } from 'vitest'
import { firstRealPrompt } from '../src/main/claude-reader-derive'
import { lintSecrets } from '../src/main/mcp/memory-core'
import { maskCapture } from '../src/main/mcp/prompt-mask-core'
import { findSecret } from '../src/main/mcp/secret-patterns'
import { CORPUS, DIGEST_LINES, HARMLESS, SPELLINGS, type Case } from './helpers/capture-corpus'
import { LEFT_LINES, SHAPES } from './helpers/capture-shapes'
import { body, j } from './helpers/secret-fixtures'
import { expectLinear } from './helpers/linear-time'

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

  it('masks 5 MB of near-matches in under 2 s', () => {
    const units = ['pass: a ', 'A_KEY=a ', 'cookie: ', 'machine a password ', 'token: the ']
    for (const unit of units) {
      const text = unit.repeat(Math.ceil((5 * (1 << 20)) / unit.length))
      const started = performance.now()
      maskCapture(text)
      expect(performance.now() - started, unit).toBeLessThan(2_000)
    }
  }, 60_000)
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
