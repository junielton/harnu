import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

// Runs the real script with `npm`, `node` and `npx` replaced on PATH, so what is under test is
// the orchestration (overlap, order, states, exit code, stopping) and never the gates themselves.
const SCRIPT = resolve(__dirname, '..', 'scripts', 'ci', 'local-pipeline.sh')

const STUB = `#!/bin/bash
case "$(basename "$0") $*" in
  *format:check*) id=format ;;
  *i18n-parity*) id=i18n ;;
  *english-gate*) id=english ;;
  *changelog-gate*) id=changelog ;;
  *awareness-gate*) id=awareness ;;
  *user-docs-gate*) id=user-docs ;;
  *spec-gate*) id=spec-gate ;;
  *typecheck*) id=typecheck ;;
  *lint*) id=lint ;;
  *mod-step*) id=mod ;;
  *test:eval*) id=eval ;;
  *test:coverage*|*"run test"*) id=test ;;
  *"run build"*) id=build ;;
  *e2e:ci*) id=e2e ;;
  *) id=unknown ;;
esac
echo "start $id" >> "$STUB_DIR/events"
[ -f "$STUB_DIR/$id.sh" ] && . "$STUB_DIR/$id.sh"
echo "output of $id"
echo "end $id" >> "$STUB_DIR/events"
exit "\${rc:-0}"
`

const DEFAULT_ORDER = [
  'format',
  'i18n',
  'english',
  'changelog',
  'awareness',
  'user-docs',
  'spec-gate',
  'typecheck',
  'lint',
  'mod',
  'test'
]

// The `eval` step depends on what changed, so the tests say it instead of the developer's tree.
const GIT_STUB = `#!/bin/bash
case "$1" in
  diff) [ ! -f "$STUB_DIR/changed" ] || cat "$STUB_DIR/changed" ;;
  *) echo HEAD ;;
esac
`

let dir: string
let env: NodeJS.ProcessEnv

beforeEach(() => {
  dir = mkRealTmp('harnu-local-pipeline-')
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  for (const name of ['npm', 'node', 'npx']) {
    writeFileSync(join(bin, name), STUB)
    chmodSync(join(bin, name), 0o755)
  }
  writeFileSync(join(bin, 'git'), GIT_STUB)
  chmodSync(join(bin, 'git'), 0o755)
  // Runs its command, like the real one does, so e2e behaves the same on Linux and macOS.
  writeFileSync(join(bin, 'xvfb-run'), '#!/bin/bash\nshift\nexec "$@"\n')
  chmodSync(join(bin, 'xvfb-run'), 0o755)
  env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_DIR: dir, TMPDIR: dir }
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** Shell sourced by the stub of one step: sleep, wait for another step, set `rc`. */
const behave = (id: string, sh: string): void => writeFileSync(join(dir, `${id}.sh`), sh)
const waitFor = (event: string): string =>
  `n=0; until grep -qx "${event}" "$STUB_DIR/events"; do sleep 0.05; n=$((n+1)); [ $n -gt 100 ] && rc=9 && break; done`
const events = (): string[] => readFileSync(join(dir, 'events'), 'utf8').trim().split('\n')

interface Summary {
  failed: number
  logDir: string
  steps: { id: string; state: string; seconds: number; log: string }[]
}

function run(...args: string[]): { code: number | null; out: string; json: Summary } {
  const json = join(dir, 'summary.json')
  const r = spawnSync('bash', [SCRIPT, '--base', 'HEAD', '--json', json, ...args], {
    env,
    encoding: 'utf8'
  })
  return { code: r.status, out: r.stdout, json: JSON.parse(readFileSync(json, 'utf8')) }
}

describe('local-pipeline.sh', () => {
  it('passes when every step passes and reports them in the documented order', () => {
    const r = run()
    expect(r.code).toBe(0)
    expect(r.out).toContain('verify: green')
    expect(r.json.failed).toBe(0)
    expect(r.json.steps.map((s) => s.id)).toEqual(DEFAULT_ORDER)
    expect(r.json.steps.every((s) => s.state === 'pass')).toBe(true)
  })

  it('runs the static steps at the same time, and still reports them in launch order', () => {
    // format can only finish once lint has: impossible if the steps ran one after the other.
    behave('format', waitFor('end lint'))
    const r = run()
    expect(r.code).toBe(0)
    expect(events().indexOf('end lint')).toBeLessThan(events().indexOf('end format'))
    expect(r.out.indexOf('✅ format:check')).toBeGreaterThan(-1)
    expect(r.out.indexOf('✅ format:check')).toBeLessThan(r.out.indexOf('✅ lint'))
    expect(r.json.steps.map((s) => s.id)).toEqual(DEFAULT_ORDER)
  })

  it('collects every failure from steps that overlap, each with its own log and duration', () => {
    behave('format', 'sleep 1.2; rc=2')
    behave('lint', 'rc=1')
    behave('test', 'rc=1')
    const r = run()
    expect(r.code).toBe(1)
    expect(r.json.failed).toBe(3)
    expect(r.out).toContain('verify: 3 failing')
    const failed = r.json.steps.filter((s) => s.state === 'fail')
    expect(failed.map((s) => s.id)).toEqual(['format', 'lint', 'test'])
    for (const s of failed) expect(readFileSync(s.log, 'utf8')).toContain(`output of ${s.id}`)
    expect(failed[0].seconds).toBeGreaterThanOrEqual(1)
  })

  it('gives exit code 3 its own failing state for mod only', () => {
    behave('mod', 'rc=3')
    behave('lint', 'rc=3')
    const r = run()
    expect(r.code).toBe(1)
    const state = (id: string): string | undefined => r.json.steps.find((s) => s.id === id)?.state
    expect(state('mod')).toBe('blocked-by-policy')
    expect(state('lint')).toBe('fail')
    expect(r.out).toContain('blocked-by-policy')
  })

  it('never launches a skipped step and records it as skipped', () => {
    behave('lint', 'rc=1')
    const r = run('--skip', 'lint', '--skip', 'mod')
    expect(r.code).toBe(0)
    expect(events()).not.toContain('start lint')
    expect(r.json.steps.map((s) => s.id)).toEqual(DEFAULT_ORDER)
    expect(r.json.steps.filter((s) => s.state === 'skipped').map((s) => s.id)).toEqual([
      'lint',
      'mod'
    ])
  })

  it('--with-e2e builds after everything else has ended, and runs e2e after the build', () => {
    behave('test', 'sleep 0.3')
    behave('build', 'sleep 0.3')
    const r = run('--with-e2e')
    expect(r.code).toBe(0)
    expect(r.json.steps.map((s) => s.id)).toEqual([...DEFAULT_ORDER, 'build', 'e2e'])
    expect(events().slice(-4)).toEqual(['start build', 'end build', 'start e2e', 'end e2e'])
  })

  it('runs the eval tests only when something they read changed, after the suite has ended', () => {
    writeFileSync(join(dir, 'changed'), 'src/main/index.ts\n')
    expect(run().json.steps.map((s) => s.id)).toEqual(DEFAULT_ORDER)

    rmSync(join(dir, 'events'))
    writeFileSync(join(dir, 'changed'), 'src/main/index.ts\nscripts/eval/bakeoff/build.mjs\n')
    behave('test', 'sleep 0.3')
    behave('eval', 'sleep 0.3')
    const r = run()
    expect(r.code).toBe(0)
    expect(r.json.steps.map((s) => s.id)).toEqual([...DEFAULT_ORDER, 'eval'])
    expect(events().slice(-4)).toEqual(['start test', 'end test', 'start eval', 'end eval'])
  })

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143]
  ] as const)('%s ends every running step, grandchildren included', async (signal, code) => {
    for (const id of ['format', 'lint']) {
      behave(id, `sleep 300 & echo $! > "$STUB_DIR/${id}.pid"; wait`)
    }
    const child = spawn('bash', [SCRIPT, '--base', 'HEAD'], { env, stdio: 'ignore' })
    const exited = new Promise<number | null>((res) => child.on('exit', (c) => res(c)))
    const pidFiles = ['format', 'lint'].map((id) => join(dir, `${id}.pid`))
    const written = (f: string): boolean => existsSync(f) && readFileSync(f, 'utf8').endsWith('\n')
    await expect.poll(() => pidFiles.every(written), { timeout: 10_000 }).toBe(true)
    child.kill(signal)
    expect(await exited).toBe(code)
    for (const f of pidFiles) {
      const pid = Number(readFileSync(f, 'utf8'))
      await expect
        .poll(() => {
          try {
            process.kill(pid, 0)
            return 'alive'
          } catch {
            return 'gone'
          }
        })
        .toBe('gone')
    }
  })
})
