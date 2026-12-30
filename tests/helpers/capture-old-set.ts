/**
 * A generated set of lines, each with one value the mask may hide. `capture-old-answers.ts` holds,
 * for each, whether the mask before the MASK slice (`268527e89`) hid it: one character a line, and
 * no copy of that code. Every value is invented and built here.
 */
import { j } from './secret-fixtures'

export interface Case {
  text: string
  /** What must not be in the answer for the line to count as hidden. */
  value: string
  /** The value stands in single quotes, so the shell reads it as it is. */
  literal?: boolean
  /** The name it is written beside, when a name gives it away. */
  name?: string
}

const PLAIN = j('Zq9', 'xLm2', 'Ra7', 'vT4')
const LONG = j('a9F3kd', 'LQ0zP2', 'mNb7Vc4', 'Xy1sD8')

/** A command the old mask read, and its flag for a password, written before the value. */
const TOOLS: readonly { program: string; rest: string; flag: string }[] = [
  { program: 'mysql', rest: '', flag: '-p' },
  { program: 'mysqldump', rest: '', flag: '-p' },
  { program: 'mariadb', rest: '', flag: '-p' },
  { program: 'sshpass', rest: '', flag: '-p ' },
  { program: 'redis-cli', rest: '', flag: '-a ' },
  { program: 'docker', rest: ' login', flag: '-p ' },
  { program: 'docker', rest: ' login', flag: '--password ' },
  { program: 'docker', rest: ' login', flag: '--password=' }
]

const PATHS: readonly ((program: string) => string)[] = [
  (p) => p,
  (p) => `/usr/bin/${p}`,
  (p) => `"/usr/bin/${p}"`,
  (p) => `'${p}'`,
  (p) => `"C:\\Program Files\\${p}\\bin\\${p}.exe"`,
  (p) => `& "C:\\tools\\${p}"`,
  (p) => `sudo ${p}`
]

/** What can stand between a command and its flag. */
const BETWEEN: readonly string[] = [
  '',
  '-u git',
  '--user=git',
  '-u npm',
  '-D aws',
  '-h curl',
  '-h zip',
  '--user printf',
  '--username aws',
  '-u echo',
  '> dump.sql',
  '< seed.sql',
  '2>/dev/null',
  '2>&1',
  '$(cat opts)',
  '`hostname`',
  `-e "select 'a' from t"`,
  `-e 'select "a" from t'`,
  '-v '.repeat(70).trim(),
  '\\\n '
]

const AROUND: readonly ((line: string) => string)[] = [
  (l) => l,
  (l) => `cd app && ${l}`,
  (l) => `${l} | tee out.log`,
  (l) => `${l} && echo done`,
  (l) => `$ ${l}`,
  (l) => `run it: ${l}`,
  (l) => (l.includes('"') ? l : `ssh u@host "${l}"`),
  (l) => (l.includes("'") ? l : `sh -c '${l}'`)
]

/** Values that look like the shell reads something in them, or an operator. */
const ODD = [
  `$${PLAIN}`,
  `$(${PLAIN}`,
  `}${PLAIN}`,
  `]${PLAIN}`,
  `,${PLAIN}`,
  `)${PLAIN}`,
  `-${PLAIN}`,
  `{${PLAIN}}`,
  '{abc123}',
  `%${PLAIN}%`,
  `<${PLAIN}>`,
  `ab<${PLAIN}`,
  `${PLAIN};x9`,
  `${PLAIN}&x9`,
  `${PLAIN}|x9`
]

/** Where a value comes from, and what is no password. */
const NOT_VALUES = [
  '$DB_PASS',
  '${DB_PASS}',
  '$(pass show x)',
  '%DB_PASS%',
  '%s',
  '3306',
  'true',
  'null'
]

function commands(): Case[] {
  const out: Case[] = []
  let n = 0
  for (const { program, rest, flag } of TOOLS)
    for (const path of PATHS)
      for (const between of BETWEEN) {
        const quote = ['', "'", '"'][n % 3]
        const line = [`${path(program)}${rest}`, between, `${flag}${quote}${PLAIN}${quote}`, 'x']
          .filter(Boolean)
          .join(' ')
        out.push({ text: AROUND[n++ % AROUND.length](line), value: PLAIN, literal: quote === "'" })
      }
  for (const { program, rest, flag } of TOOLS) {
    const head = `${program}${rest}`
    for (const value of ODD) {
      out.push({ text: `${head} ${flag}'${value}' x`, value, literal: true })
      out.push({ text: `${head} ${flag}${value} x`, value })
    }
    for (const value of NOT_VALUES)
      for (const quote of ['', "'", '"'])
        out.push({
          text: `${head} ${flag}${quote}${value}${quote} x`,
          value,
          literal: quote === "'"
        })
  }
  return out
}

function pipes(): Case[] {
  const producers: [string, boolean][] = [
    [`echo ${PLAIN}`, false],
    [`echo -n "${PLAIN}"`, false],
    [`printf '%s' '${PLAIN}'`, true],
    [`printf %s ${PLAIN}`, false],
    [`(echo ${PLAIN})`, false],
    [`echo my-${PLAIN}-git`, false],
    ['echo "$PW"', false],
    ['echo $DB_PASS', false]
  ]
  const joints = [' | ', ' |\n', ' \\\n| ', ' | \\\n ', ' |& ']
  const consumers = [
    'docker login -u a --password-stdin',
    'ssh host "docker login -u a --password-stdin"',
    "ssh host 'cd /srv && docker login -u a --password-stdin'",
    '(cd /srv && docker login -u a --password-stdin)',
    '{ docker login -u a --password-stdin; }',
    'sudo docker login -u a --password-stdin',
    'gh auth login --with-token',
    'DOCKER_CONFIG=/tmp/c docker login -u a --password-stdin',
    'timeout 30 docker login -u a --password-stdin',
    'ssh git docker login -u a --password-stdin',
    'ssh net use docker login -u a --password-stdin',
    'xargs -I{} docker login -p {} registry'
  ]
  const out: Case[] = []
  for (const [producer, literal] of producers)
    for (const joint of joints)
      for (const consumer of consumers) {
        const value = producer.includes('$') ? producer.split(' ')[1].replace(/"/g, '') : PLAIN
        out.push({ text: `${producer}${joint}${consumer}`, value, literal })
      }
  return out
}

const NAMES = [
  'STRIPE_KEY',
  'DEPLOY_KEY',
  'SIGNING_KEY',
  'ENCRYPTION_KEY',
  'MASTER_KEY',
  'APP_KEY',
  'DB_PASSWORD',
  'API_TOKEN',
  'AUTH_HEADER',
  'SECRET_URL',
  'AUTH_COOKIE',
  'AUTH_SCOPE',
  'signingKey',
  'masterKey',
  'sessionKey',
  'secretKey',
  'privateKey',
  'apiKey'
]

function written(): Case[] {
  const shapes: ((name: string, value: string) => string)[] = [
    (n, v) => `env('${n}', '${v}')`,
    (n, v) => `os.getenv("${n}", "${v}")`,
    (n, v) => `os.environ.get("${n}", "${v}")`,
    (n, v) => `define('${n}', '${v}');`,
    (n, v) => `const k = process.env.${n} ?? '${v}'`,
    (n, v) => `const k = process.env.${n} || '${v}'`,
    (n, v) => `$k = getenv('${n}') ?: '${v}';`,
    (n, v) => `k = os.environ.get("${n}") or "${v}"`,
    (n, v) => `const k = process.env.${n}\n  ? process.env.${n}\n  : '${v}'`,
    (n, v) => `${n}=${v}`,
    (n, v) => `${n}: '${v}'`
  ]
  const out: Case[] = []
  for (const name of NAMES)
    for (const shape of shapes)
      for (const value of [PLAIN, LONG, 'harborwalrus', 'https://a.example.invalid/v2'])
        out.push({ text: shape(name, value), value, name })
  for (const flag of ['--password', '--token', '--client-secret', '--password-stdin'])
    for (const value of [PLAIN, 'registry.example.invalid', '$DB_PASS'])
      out.push({ text: `tool ${flag} ${value}`, value }, { text: `tool ${flag}=${value}`, value })
  return out
}

/** `${inside}`, without a template string reading it. */
const expand = (inside: string): string => j('$', '{', inside, '}')

/** Expansions, substitutions and backticks: some hold the password, some say where it is. */
function shell(): Case[] {
  const forms: ((value: string) => string)[] = [
    (v) => expand(`PW:-${v}`),
    (v) => expand(`P:=${v}`),
    (v) => expand(`P-${v}`),
    (v) => expand(`P=${v}`),
    (v) => expand(`P:+${v}`),
    (v) => expand(`P+${v}`),
    (v) => expand(`A:-${expand(`B:-${v}`)}`),
    (v) => `$(echo ${v})`,
    (v) => `$(printf %s ${v})`,
    (v) => j('`', v, '`'),
    (v) => j('`echo ', v, '`')
  ]
  const glued: ((line: string) => string)[] = [
    (l) => l,
    (l) => `CMD="${l}"`,
    (l) => `ExecStart=${l}`,
    (l) => `"command": "${l}"`,
    (l) => `alias db='${l}`,
    (l) => `**${l.split(' ')[0]}** ${l.slice(l.indexOf(' ') + 1)}`,
    (l) => `the ${l.split(' ')[0]}: ${l.slice(l.indexOf(' ') + 1)}`
  ]
  const out: Case[] = []
  for (const { program, rest, flag } of TOOLS)
    for (const form of forms)
      for (const around of glued)
        for (const quote of ['', '"']) {
          const line = `${program}${rest} -u admin ${flag}${quote}${form(PLAIN)}${quote}`
          out.push({ text: around(line), value: PLAIN })
        }
  return out
}

/** Long values that are no key by their look, beside the name of a setting. */
function settings(): Case[] {
  const values = [
    `Basic ${j('aB3+dE', '/fG6hI', '9jK2lM5=')}`,
    j('aB3+dE', '/fG6hI', '9jK2lM5='),
    `abc#def=${PLAIN}`,
    `${PLAIN}:${PLAIN}`,
    'correct horse battery staple',
    'openid profile email offline_access',
    '/api/auth/refresh/session',
    'auth.example.invalid/oauth/token'
  ]
  const out: Case[] = []
  for (const name of ['AUTH_HEADER', 'SECRET_URL', 'AUTH_COOKIE', 'AUTH_SCOPE'])
    for (const value of values)
      for (const text of [
        `env('${name}', '${value}')`,
        `os.getenv("${name}", "${value}")`,
        `const k = process.env.${name} || '${value}'`
      ])
        out.push({ text, value, name })
  return out
}

export const OLD_CASES: readonly Case[] = [
  ...commands(),
  ...pipes(),
  ...written(),
  ...shell(),
  ...settings()
]
