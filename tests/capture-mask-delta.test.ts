/**
 * The repairs of the MASK slice after its check: time, harmless commands, names that also end
 * patterns and switches, `net use`, a key beside a setting, and each fault no test saw.
 */
import { describe, expect, it } from 'vitest'
import { maskCapture, reading } from '../src/main/mcp/prompt-mask-core'
import { findSecret } from '../src/main/mcp/secret-patterns'
import { expectLinear, UP_TO_5_MB } from './helpers/linear-time'
import { j } from './helpers/secret-fixtures'

// Invented values, built here so the file holds nothing shaped like a secret.
const V = j('Zr8', 'kQ2', 'vLm9')
const LONG = j('a9F3kd', 'LQ0zP2', 'mNb7Vc4', 'Xy1sD8')
const env = 'process.env'
const HOST = 'example.invalid'
const SHARE = '\\\\server\\share'

const hides = (line: string, value: string = V): void => {
  expect(maskCapture(line)).not.toContain(value)
}
const keeps = (line: string): void => {
  expect(maskCapture(line)).toBe(line)
}

const fill = (unit: string, size: number): string =>
  unit.repeat(Math.ceil(size / unit.length)).slice(0, size)

/** Shapes that make a reader start over, or read one word for every name in it. */
const SHAPES: [string, string][] = [
  ['substitutions glued', '$(git )'],
  ['substitutions with a word', '$(echo a)'],
  ['nested substitutions', '$(git $('],
  ['long quotes', `zip "${'x '.repeat(900)}" `],
  ['a long run without a blank', `/zip${'a'.repeat(3000)}$(git )`],
  ['a tool in every word', 'zip '],
  ['quotes that do not close', `'git "`],
  ['a printf in every word', `printf '%s=%s' `]
]

describe('the reader of commands reads each word once', () => {
  const steps = (text: string): number => {
    reading.steps = 0
    maskCapture(text)
    return reading.steps
  }

  it.each(SHAPES)('%s: twice the text, at most twice the steps', (_, unit) => {
    const once = steps(fill(unit, 64_000))
    const twice = steps(fill(unit, 128_000))
    expect(once).toBeGreaterThan(0)
    expect(twice).toBeLessThanOrEqual(once * 2.2)
  })

  it.each(SHAPES.slice(0, 3))('%s: the time grows with the text', UP_TO_5_MB, (label, unit) => {
    expectLinear(maskCapture, (size) => fill(unit, size), label, 16_000)
  })
})

describe('harmless commands stay as typed', () => {
  it.each([
    'echo ok | sudo -S true',
    'echo y | sudo -S apt upgrade',
    'echo n | sudo -S apt upgrade',
    'echo 3 | sudo -S tee /proc/sys/vm/drop_caches',
    'echo performance | sudo -S tee /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor',
    'echo "net.ipv4.ip_forward=1" | sudo -S tee /etc/sysctl.d/x.conf',
    'echo performance | sudo -S dd of=/sys/x',
    'echo mem | sudo -S sh -c "cat > /sys/power/state"',
    'sudo -S tee /etc/motd <<< welcome',
    'git config --global core.askPass /usr/bin/ksshaskpass',
    'git config --global credential.credentialStore secretservice',
    'git config --global credential.gitHubAuthModes oauth',
    'aws configure set credential_source Ec2InstanceMetadata',
    'aws configure set credential_process "/usr/local/bin/helper"',
    "printf 'auth: %s\\n' ok",
    "printf 'secret: %s\\n' none",
    `printf '%s\\n' ${V}`
  ])('%j', keeps)

  it.each([
    `echo ${V} | sudo -S apt update`,
    `echo ${V} | sudo -S docker login -u a --password-stdin`,
    `git config --global github.token ${V}`,
    `git config sendemail.smtppass ${V}`,
    `git config user.password ${V}`,
    `aws configure set aws_secret_access_key ${V}`,
    `aws configure set profile.ci.aws_session_token ${V}`,
    `printf 'password: %s\\n' ${V}`,
    `printf 'user=%s API_TOKEN=%s\\n' bob ${V}`
  ])('still hides in %j', (line) => hides(line))
})

describe('a name that also ends patterns and switches', () => {
  it.each(['STRIPE_SK', 'GH_PAT', 'JWT_SIGNING'])('%s hides a value like a key', (name) =>
    hides(`${name}=${LONG}`, LONG)
  )

  it.each([
    'BRANCH_PAT=release/v2',
    'GREP_PAT="error[0-9]+"',
    'SORT_SK=ITEM#A1B2C3D4',
    'PARTITION_SK=ORDER#2024-01-01',
    'CODE_SIGNING=Developer2ID',
    'WINDOWS_SIGNING=disabled1',
    'API_DSN=postgres12',
    'DATABASE_DSN="host=db port=5432 dbname=app"',
    'DATABASE_DSN=postgres://app@db.internal/shop1',
    'REDIS_DSN=redis://cache:6379/0'
  ])('%j stays', keeps)

  it('hides only the password inside a DSN', () => {
    expect(maskCapture(`DATABASE_DSN=app:${V}@tcp(db:3306)/shop`)).toBe(
      'DATABASE_DSN=app:[redacted:credential]@tcp(db:3306)/shop'
    )
    expect(maskCapture(`env('APP_DSN', 'app:${V}@tcp(db)/s')`)).toBe(
      "env('APP_DSN', 'app:[redacted:credential]@tcp(db)/s')"
    )
    expect(maskCapture(`DATABASE_DSN="host=db password=${V} dbname=app"`)).toBe(
      'DATABASE_DSN="host=db password=[redacted:credential] dbname=app"'
    )
  })
})

describe('net use takes the password as a word of its own', () => {
  it.each([
    `net use Z: ${SHARE} ${V} /user:ann`,
    `net use Z: ${SHARE} /user:ann ${V}`,
    `net use ${SHARE} /persistent:no /user:ann ${V}`,
    `net use * ${SHARE} ${V}`
  ])('%j', (line) => hides(line))

  it.each([
    `net use Z: ${SHARE} /user:bob *`,
    `net use Z: ${SHARE} * /user:bob`,
    `net use Z: ${SHARE} /user:bob`,
    `net use Z: ${SHARE} /user:bob /persistent:yes`
  ])('%j stays', keeps)
})

describe('a value like a key beside the name of a setting', () => {
  it.each([
    `env('AUTH_HEADER', '${LONG}')`,
    `const c = ${env}.AUTH_COOKIE ?? '${LONG}'`,
    `const s = ${env}.SECRET_URL ?? '${LONG}'`
  ])('is hidden and refused in %j', (line) => {
    hides(line, LONG)
    expect(findSecret(line)).not.toBeNull()
  })

  it.each([
    "env('AUTH_HEADER', 'x-harness-auth')",
    `const c = ${env}.AUTH_COOKIE || 'harnu_session'`,
    `const u = ${env}.AUTH_URL || 'http://localhost:4000'`,
    "const t = cfg.token_uri ?? '/v2/token1'",
    `const u = ${env}.AUTH_URL || 'localhost:4000'`
  ])('a plain one stays: %j', (line) => {
    keeps(line)
    expect(findSecret(line)).toBeNull()
  })
})

describe('faults that changed an answer and no test saw', () => {
  it('reads more than eight arguments', () => {
    hides(`zip -r -9 -q -x a -x b -x c -x d -P ${V} out.zip`)
  })

  it('skips the word of sudo -u and sudo -p', () => {
    hides(`echo ${V} | sudo -u deploy -S id`)
    hides(`echo ${V} | sudo -p prompt -S id`)
  })

  it('keeps a line echoed into sudo tee', () => {
    keeps('echo "vm.swappiness = 10" | sudo -S tee -a /etc/sysctl.conf')
  })

  it('holds a substitution in one word', () => {
    hides(`zip -r $(ls -t out | head -1).zip . -P ${V}`)
  })

  it('keeps an escaped blank inside its word', () => {
    hides(`htpasswd -b /etc/My\\ Site/.htpasswd admin ${V}`)
  })

  it('takes %VAR% for a variable', () => {
    keeps('zip -P %ZIP_PASS% out.zip notes.txt')
  })

  it('keeps a setting that is true or a number', () => {
    keeps(`npm config set //registry.${HOST}/:always-auth true`)
    keeps(`npm config set //registry.${HOST}/:always-auth 1`)
  })

  it('keeps a path beside a name about a hint or a route', () => {
    keeps('passwordGrant: "src/Auth/OAuth2/PasswordGrant.ts",')
    keeps("resetPasswordRoute: '/api/v1/Auth/ResetPassword',")
  })

  it('finds default= on the next line', () => {
    hides(`os.getenv("API_KEY",\n  default="${V}")`)
  })
})

describe('a backtick after a flag', () => {
  it('is a substitution only when a command starts in it', () => {
    hides(`mysql -u app -p\`, ${V} \``)
    keeps('mysql -u app -p`pass show db` shop')
  })
})
