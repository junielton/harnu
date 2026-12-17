/* eslint-disable @typescript-eslint/no-explicit-any -- the parsed workflow YAML is untyped */
import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * T88 — the shape of .github/workflows/release.yml. The workflow cannot run here, so these
 * tests pin the properties that keep a release honest and a secret contained:
 *  - the Apple secrets live in the `macos-signing` environment and only the macOS job uses it;
 *  - inside that job each secret reaches only the step that needs it, never a command line;
 *  - a manual run with `publish` off cannot write to a release, on any OS;
 *  - Linux and Windows keep publishing as before.
 */

const ROOT = resolve(__dirname, '..')
const require_ = createRequire(import.meta.url)
const yaml = require_('js-yaml')

const raw = readFileSync(resolve(ROOT, '.github/workflows/release.yml'), 'utf8')
type Step = {
  name?: string
  if?: string
  run?: string
  uses?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
  shell?: string
}
type Job = {
  'runs-on': string
  environment?: unknown
  env?: Record<string, string>
  steps: Step[]
  strategy?: any
}
const wf = yaml.load(raw) as {
  on: any
  jobs: Record<string, Job>
  permissions: any
  concurrency: any
}

const unix = wf.jobs.release
const mac = wf.jobs['release-mac']

const APPLE_NAMES = [
  'MAC_CSC_LINK',
  'MAC_CSC_KEY_PASSWORD',
  'APPLE_API_KEY_P8',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER'
]
const PUBLISH_EXPR = "github.event_name == 'push' || inputs.publish"

const step = (job: Job, re: RegExp) => {
  const i = job.steps.findIndex((s) => re.test(s.name ?? ''))
  if (i < 0) throw new Error(`no step matching ${re}`)
  return { s: job.steps[i], i }
}
const secretNamesIn = (s: Step) =>
  APPLE_NAMES.filter((n) => JSON.stringify(s.env ?? {}).includes(`secrets.${n}`))

describe('triggers', () => {
  it('still runs on v* tags and on a manual dispatch', () => {
    expect(wf.on.push.tags).toEqual(['v*'])
    expect(wf.on).toHaveProperty('workflow_dispatch')
  })

  it('gives a manual run a boolean `publish` input that defaults to false', () => {
    const input = wf.on.workflow_dispatch.inputs.publish
    expect(input.type).toBe('boolean')
    expect(input.default).toBe(false)
    expect(input.required).not.toBe(true)
  })
})

describe('job split', () => {
  it('keeps Linux and Windows in the original matrix job and moves macOS to its own job', () => {
    expect(unix.strategy.matrix.os).toEqual(['ubuntu-latest', 'windows-latest'])
    expect(unix.strategy['fail-fast']).toBe(false)
    expect(mac['runs-on']).toBe('macos-latest')
  })

  it('references the macos-signing environment from the macOS job only', () => {
    expect(mac.environment).toBe('macos-signing')
    expect(unix.environment).toBeUndefined()
    expect(JSON.stringify(unix)).not.toContain('macos-signing')
  })

  it('gives the Linux and Windows job no Apple or certificate secret at all', () => {
    const text = JSON.stringify(unix)
    for (const n of APPLE_NAMES) expect(text).not.toContain(n)
    expect(text).not.toMatch(/CSC_LINK|CSC_KEY_PASSWORD|APPLE_/)
  })

  it('still skips certificate auto-discovery on Linux and Windows, and never on macOS', () => {
    expect(String(unix.env?.CSC_IDENTITY_AUTO_DISCOVERY)).toBe('false')
    expect(JSON.stringify(mac)).not.toContain('CSC_IDENTITY_AUTO_DISCOVERY')
  })
})

describe('macOS job: secrets are contained', () => {
  it('has no secret at job level', () => {
    expect(JSON.stringify(mac.env ?? {})).not.toContain('secrets.')
  })

  it('never puts a secret in a run script, a name or a `with:` block', () => {
    for (const s of mac.steps) {
      expect(s.run ?? '').not.toMatch(/\$\{\{\s*secrets\./)
      expect(s.name ?? '').not.toMatch(/secrets\./)
      expect(JSON.stringify(s.with ?? {})).not.toMatch(/secrets\./)
    }
  })

  it('reads every Apple secret only through a step env block', () => {
    const inEnv = mac.steps.flatMap((s) => Object.values(s.env ?? {}).map(String))
    for (const n of APPLE_NAMES) expect(inEnv.some((v) => v.includes(`secrets.${n}`))).toBe(true)
    // Any other mention of a secret in the file is the GITHUB_TOKEN.
    const others = [...JSON.stringify(mac).matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1])
    for (const n of others) expect([...APPLE_NAMES, 'GITHUB_TOKEN']).toContain(n)
  })

  it('passes each secret to the step that needs it and to no other', () => {
    expect(secretNamesIn(step(mac, /Check .*signing secrets/i).s).sort()).toEqual(
      [...APPLE_NAMES].sort()
    )
    expect(secretNamesIn(step(mac, /Write .*API key/i).s)).toEqual(['APPLE_API_KEY_P8'])
    const build = step(mac, /Build, sign/i).s
    expect(secretNamesIn(build).sort()).toEqual(
      ['MAC_CSC_LINK', 'MAC_CSC_KEY_PASSWORD', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'].sort()
    )
    const holders = mac.steps.filter((s) => secretNamesIn(s).length > 0).length
    expect(holders).toBe(3)
  })

  it('hands electron-builder the certificate as CSC_LINK and the .p8 as a PATH under runner.temp', () => {
    const env = step(mac, /Build, sign/i).s.env!
    expect(env.CSC_LINK).toContain('secrets.MAC_CSC_LINK')
    expect(env.CSC_KEY_PASSWORD).toContain('secrets.MAC_CSC_KEY_PASSWORD')
    expect(env.APPLE_API_KEY).toMatch(/^\$\{\{\s*runner\.temp\s*\}\}\/apple-api-key\.p8$/)
    expect(env.APPLE_API_KEY_ID).toContain('secrets.APPLE_API_KEY_ID')
    expect(env.APPLE_API_ISSUER).toContain('secrets.APPLE_API_ISSUER')
  })

  it('fails on missing secrets before it installs or builds anything', () => {
    const check = step(mac, /Check .*signing secrets/i)
    expect(check.s.run).toContain('scripts/release/check-mac-secrets.mjs')
    expect(check.i).toBeLessThan(step(mac, /Install dependencies/i).i)
    expect(check.i).toBeLessThan(step(mac, /^Build$/).i)
    expect(check.i).toBeLessThan(step(mac, /Build, sign/i).i)
    expect(check.s.if).toBeUndefined() // never skipped
  })

  it('writes the key before the build and always removes it afterwards', () => {
    const write = step(mac, /Write .*API key/i)
    const build = step(mac, /Build, sign/i)
    const clean = step(mac, /Remove .*API key/i)
    expect(write.s.run).toContain('scripts/release/write-apple-api-key.mjs')
    expect(write.i).toBeLessThan(build.i)
    expect(clean.i).toBeGreaterThan(build.i)
    expect(clean.s.if).toMatch(/always\(\)/)
    expect(clean.s.run).toContain('--remove')
  })

  it('builds with the release config and macOS target, not a -c.mac flag', () => {
    const run = step(mac, /Build, sign/i).s.run!
    expect(run).toContain('electron-builder')
    expect(run).toContain('--mac')
    expect(run).toContain('--config electron-builder.mac-release.yml')
    expect(run).not.toMatch(/-c\.mac/)
    expect(run).not.toMatch(/echo|printenv|\benv\b/)
  })

  it('checks the tag against package.json, as the other job does', () => {
    for (const job of [unix, mac]) {
      const s = step(job, /version matches the tag/i).s
      expect(s.if).toMatch(/refs\/tags\/v/)
      expect(s.run).toContain('package.json')
    }
  })
})

describe('publishing', () => {
  const builders = [
    ['Linux and Windows', step(unix, /Build and publish/i).s],
    ['macOS', step(mac, /Build, sign/i).s]
  ] as const

  it.each(builders)('%s publishes only on a tag push or when `publish` is ticked', (_name, s) => {
    expect(s.env!.PUBLISH_MODE).toContain(PUBLISH_EXPR)
    expect(s.env!.PUBLISH_MODE).toMatch(/'always'/)
    expect(s.env!.PUBLISH_MODE).toMatch(/'never'/)
    expect(s.run).toMatch(/--publish "?\$PUBLISH_MODE"?/)
  })

  it('never hard-codes `--publish always` anywhere', () => {
    expect(raw).not.toMatch(/--publish\s+always/)
  })

  it.each(builders)('%s gets the GitHub token only when it is going to publish', (_name, s) => {
    expect(s.env!.GH_TOKEN).toContain(PUBLISH_EXPR)
    expect(s.env!.GH_TOKEN).toContain('secrets.GITHUB_TOKEN')
  })

  it('never hands the GitHub token to a step that does not build', () => {
    for (const job of [unix, mac]) {
      for (const s of job.steps) {
        if (/electron-builder/.test(s.run ?? '')) continue
        expect(JSON.stringify(s.env ?? {})).not.toContain('GITHUB_TOKEN')
      }
    }
  })

  it('uploads installers as short-lived artifacts when a manual run does not publish, and only then', () => {
    for (const job of [unix, mac]) {
      const ups = job.steps.filter((s) => /actions\/upload-artifact@/.test(s.uses ?? ''))
      expect(ups).toHaveLength(1)
      const up = ups[0]
      expect(up.if).toContain("github.event_name == 'workflow_dispatch'")
      expect(up.if).toContain('!inputs.publish')
      expect(Number(up.with!['retention-days'])).toBeGreaterThan(0)
      expect(Number(up.with!['retention-days'])).toBeLessThanOrEqual(7)
      expect(up.with!['if-no-files-found']).toBe('error')
      expect(String(up.with!.path)).not.toMatch(/\.p8|\.p12|keychain/)
    }
  })

  it('a manual macOS run keeps the zips and latest-mac.yml, so the update files can be checked (AC-3)', () => {
    const up = mac.steps.find((s) => /actions\/upload-artifact@/.test(s.uses ?? ''))!
    const paths = String(up.with!.path)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    expect(paths).toEqual(['dist/*.dmg', 'dist/*.zip', 'dist/latest-mac.yml'])
  })

  it('keeps the Linux test gate and the workflow-level write permission', () => {
    expect(step(unix, /^Test$/).s.if).toBe("runner.os == 'Linux'")
    expect(wf.permissions).toEqual({ contents: 'write' })
  })
})
