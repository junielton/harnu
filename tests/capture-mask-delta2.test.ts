/**
 * The second repairs of the MASK slice: what the closed list may excuse, what `sudo -S` reads,
 * what a setting's name shows, and texts that took time with the square of their size.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { maskCapture, reading } from '../src/main/mcp/prompt-mask-core'
import { findSecret } from '../src/main/mcp/secret-patterns'
import { j } from './helpers/secret-fixtures'

// Invented values, built here so the file holds nothing shaped like a secret.
const V = j('Zr8', 'kQ2', 'vLm9')
const B64 = j('aB3+dE', '/fG6hI', '9jK2lM5=')
const BT = '`'
const env = 'process.env'
const HOST = 'example.invalid'
/** `${NAME<op><value>}`, without a template string reading it. */
const expand = (inside: string): string => j('$', '{', inside, '}')
const tick = (inside: string): string => j(BT, inside, BT)

const hides = (line: string, value: string = V): void => {
  expect(maskCapture(line)).not.toContain(value)
}
const keeps = (line: string): void => {
  expect(maskCapture(line)).toBe(line)
}

describe('a shell expansion that holds the password', () => {
  it.each([
    `mysql -u root -p${expand(`PW:-${V}`)} shop`,
    `mysql -u root -p"${expand(`MYSQL_PWD:-${V}`)}"`,
    `redis-cli -a ${expand(`REDIS_AUTH-${V}`)} ping`,
    `redis-cli -a "${expand(`R:-${V}`)}" ping`,
    `mysql -p${expand(`P:=${V}`)}`,
    `mysql -p${expand(`P=${V}`)}`,
    `docker login -u a -p ${expand(`T:+${V}`)}`,
    `sshpass -p "${expand(`SSH_PASS+${V}`)}" ssh a@h`,
    `mysql -p${expand(`A:-${expand(`B:-${V}`)}`)}`,
    `zip -P ${expand(`Z:-${V}`)} out.zip notes`,
    `mysql -p$(echo ${V})`,
    `mysql -p"$(printf %s ${V})"`,
    `mysql -p"$(printf '%s\\n' ${V})"`,
    `redis-cli -a $(echo ${V} | base64 -d)`,
    `sshpass -p ${tick(`echo ${V}`)} ssh a@h`
  ])('is hidden in %j', (line) => hides(line))

  it.each([
    `mysql -u root -p${expand('DB_PASS:?set it first')} shop`,
    `mysql -u root -p"${expand('DB_PASS:?')}" shop`,
    `mysql -u root -p${expand('DB_PASS:-')} shop`,
    `redis-cli -a "${expand('R:-$OTHER')}" ping`,
    `redis-cli -a "${expand(`R:-${expand('OTHER')}`)}" ping`,
    'mysql -p%DB_PASS% shop',
    'sshpass -p "$1" ssh a@h',
    'mysql -p$(pass show db/prod) shop',
    'mysql -p$(cat /run/secrets/db) shop',
    'mysql -p"$(printf %s "$PW")" shop',
    'redis-cli -a $(echo $PW | base64 -d) ping',
    `redis-cli -a ${tick('pass show redis')} ping`,
    `redis-cli -a ${tick('./get-pw')} ping`,
    `redis-cli -a ${tick('/usr/local/bin/getpw')} ping`
  ])('a place the password comes from stays: %j', (line) => keeps(line))
})

describe('a CI expression after a flag', () => {
  const ci = (inside: string): string => j('$', '{{ ', inside, ' }}')

  it.each([
    `docker login -u bot -p ${ci('secrets.TOKEN')} ghcr.io`,
    `redis-cli -a ${ci('secrets.TOKEN')} ping`,
    `mysql -u root -p${ci('env.DB_PASS')} shop`,
    `sshpass -p ${ci('secrets.SSH_PASS')} ssh a@h`,
    `run: redis-cli -a ${j('$', '{{secrets.TOKEN}}')} ping`,
    `docker login -u bot -p ${ci('steps.get-token.outputs.token')} ghcr.io`
  ])('unquoted names and dots are a reference: %j', (line) => keeps(line))

  it('quoted, it is masked as the first mask did', () => {
    hides(`docker login -u bot -p "${ci('secrets.TOKEN')}" ghcr.io`, 'secrets.TOKEN')
  })

  it.each([
    `redis-cli -a ${ci(`secrets.TOKEN || '${V}'`)} ping`,
    `redis-cli -a ${ci(`format('{0}', '${V}')`)} ping`,
    `redis-cli -a ${ci(V)} ping`
  ])('anything wider is hidden: %j', (line) => hides(line))
})

describe('a count of tokens read once', () => {
  it('still reads past a query field that stopped short', () => {
    hides(`GET /p?tokens=a,tokens=abc&${V}`)
  })

  it('still reads a quoted value that runs past a blank', () => {
    hides(`tokens=a,tokens="b ${V}"`)
  })
})

describe('one word between backticks', () => {
  it.each([
    `redis-cli -a ${tick(V)}`,
    `CMD="redis-cli -a ${tick(V)}"`,
    `ExecStart=redis-cli -a ${tick(V)}`,
    `**mysql** -u root -p${tick(V)}`,
    `the redis-cli: -a ${tick(V)}`,
    `"command": "redis-cli -a ${tick(V)}"`,
    `ExecStart=docker login -u bot --password ${tick(V)}`,
    `alias db='mysql -u root -p${tick(V)}`
  ])('is the password in %j', (line) => hides(line))
})

describe('prose after a closing backtick', () => {
  it.each([
    `use mysql -u app -p${BT}. ${V} ${BT}`,
    `use redis-cli -a ${BT}.. ${V} ${BT}`,
    `use redis-cli -a ${BT}~ ${V} ${BT}`
  ])('is no command: %j', (line) => hides(line))
})

describe('what sudo -S reads is the first line of its input', () => {
  const readers = [
    "sh -c 'apt update'",
    'bash ./deploy.sh',
    'cat /etc/shadow',
    'dd if=a of=b',
    'tee /etc/hosts',
    'tee -a /etc/sysctl.conf',
    'cat',
    'dd of=/sys/x',
    'xargs rm',
    'bash',
    'sh -c "cat > /sys/power/state"'
  ]
  it.each(readers)('one word is hidden before %j', (command) => {
    hides(`echo ${V} | sudo -S ${command}`)
    hides(`sudo -S ${command} <<< '${V}'`)
    hides(`<<< '${V}' sudo -S ${command}`)
  })

  it.each([
    'tee /etc/apt/sources.list.d/x.list',
    'tee -a /etc/hosts',
    'cat',
    'cat -',
    'dd of=/etc/x',
    'xargs rm',
    'bash',
    'sh -e'
  ])('a text with a blank stays before %j, which reads it', (command) => {
    keeps(`echo "deb http://${HOST} stable main" | sudo -S ${command}`)
    keeps(`sudo -S ${command} <<< "vm.swappiness = 10"`)
  })

  it.each(["sh -c 'x'", 'bash x.sh', 'cat /etc/x', 'dd if=a', 'apt update'])(
    'a text with a blank is a password before %j',
    (command) => {
      hides(`echo "correct horse ${V}" | sudo -S ${command}`)
    }
  )

  // These stayed until the first line of the input was known to be the password.
  it.each([
    ['performance', 'echo performance | sudo -S tee /sys/devices/system/cpu/cpu0/scaling_governor'],
    ['net.ipv4.ip_forward=1', 'echo "net.ipv4.ip_forward=1" | sudo -S tee /etc/sysctl.d/x.conf'],
    ['performance', 'echo performance | sudo -S dd of=/sys/x'],
    ['mem', 'echo mem | sudo -S sh -c "cat > /sys/power/state"'],
    ['welcome', 'sudo -S tee /etc/motd <<< welcome']
  ])('%s is hidden in %j', (value, line) => {
    expect(maskCapture(line)).toContain('[redacted:')
    expect(maskCapture(line)).not.toContain(` ${value} `)
    expect(maskCapture(line)).not.toContain(`"${value}"`)
  })

  it.each([
    'echo y | sudo -S bash x.sh',
    'echo n | sudo -S sh -c x',
    'echo 12 | sudo -S cat /etc/x',
    'echo yes | sudo -S apt upgrade'
  ])('an answer stays: %j', (line) => keeps(line))
})

describe('a long value beside the name of a setting', () => {
  it.each([
    [`${env}.SECRET_COOKIE || '${B64}'`, B64],
    [`env('AUTH_HEADER', 'abc#def=${V}')`, V],
    [`os.getenv("SECRET_PREFIX", "${V}:${V}")`, V]
  ])('is hidden and refused in %j', (line, value) => {
    hides(line, value)
    expect(findSecret(line)).not.toBeNull()
  })

  // The write check never refused these two: only the mask hid them, and still does.
  it.each([
    [`env('AUTH_HEADER', 'Basic ${B64}')`, B64],
    [`env('AUTH_URL', 'https://${j('aB3dE5', 'gH7k9LmN')}@${HOST}/x')`, j('aB3dE5', 'gH7k9LmN')]
  ])('is hidden in %j', (line, value) => hides(line, value))

  it.each([
    `env('AUTH_URL', 'https://auth.${HOST}/oauth/token')`,
    `env('AUTH_URL', '/api/auth/refresh/session')`,
    `${env}.AUTH_URL || 'localhost:4000/auth/callback'`,
    `env('AUTH_SCOPE', 'openid profile email offline_access')`,
    `${env}.AUTH_SCOPE ?? 'read:user user:email'`,
    `env('AUTH_HEADER', 'Authorization Token Header')`,
    `${env}.AUTH_COOKIE || 'refreshTokenCookie'`,
    `env('TOKEN_URL', 'auth.${HOST}/v2/token')`
  ])('an address or plain words stay: %j', (line) => {
    keeps(line)
    expect(findSecret(line)).toBeNull()
  })
})

const fill = (unit: string, size: number): string =>
  unit.repeat(Math.ceil(size / unit.length)).slice(0, size)

/** Texts that took time with the square of their size, and their neighbours. */
const SHAPES: [string, (size: number) => string][] = [
  ['echo words before a pipe', (n) => fill('a ', n / 2) + fill('echo ', n / 2) + '| cat'],
  ['printf words before a pipe', (n) => fill('a ', n / 2) + fill('printf ', n / 2) + '| cat'],
  [
    'echo words into long words',
    (n) => fill('echo ', n / 2) + '| ' + fill(`${'x '.repeat(9)}" `, n / 2)
  ],
  ['sudo -S chain', (n) => fill('echo a | sudo -S ', n)],
  ['one here-string, a tool in every word', (n) => fill('zip ', n) + ' <<< a'],
  ['a loose name, glued', (n) => fill('A_SK=', n)],
  ['another, glued', (n) => fill('A_PAT=', n)],
  ['a third, glued', (n) => fill('A_SIGNING=', n)],
  ['a loose name with a colon', (n) => fill('A_SK:', n)],
  ['a connection string, glued', (n) => fill('A_DSN=a:', n)],
  ['a count of tokens, glued', (n) => fill('tokens=', n)],
  ['the same with a colon', (n) => fill('tokens:', n)],
  ['the same in a query', (n) => fill('?tokens=', n)]
]

describe('time grows with the text', () => {
  const steps = (text: string): number => {
    reading.steps = 0
    maskCapture(text)
    return reading.steps
  }

  it.each(SHAPES)('%s: twice the text, at most twice the steps', (_, make) => {
    const once = steps(make(64_000))
    const twice = steps(make(128_000))
    expect(once).toBeGreaterThan(0)
    expect(twice).toBeLessThanOrEqual(once * 2.2)
  })

  it('counts every rule: a rule that looks at no text through the reader has nowhere to hide', () => {
    const source = readFileSync('src/main/mcp/prompt-mask-core.ts', 'utf8')
    const start = source.indexOf('// ---- One reader')
    const end = source.indexOf('// ----', start + 10)
    expect(start).toBeGreaterThan(0)
    const outside = (source.slice(0, start) + source.slice(end))
      .split('\n')
      .filter((line) => /\.(?:exec|test|matchAll|match|search)\(/.test(line))
    expect(outside).toEqual([])
  })

  it('counts at least every character of a text once', () => {
    const text = fill('the quick brown fox jumps. ', 64_000)
    expect(steps(text)).toBeGreaterThanOrEqual(text.length)
  })
})
