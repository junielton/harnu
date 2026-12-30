/**
 * T545 E10 (delta 2): the Windows self-check. A policy, Constrained Language Mode or a missing
 * PowerShell can stop the hook while Harnu's group still reads `installed`, and `agy` fails OPEN. So
 * Harnu runs the hook once, and claims to answer approvals only when it printed exactly `{}` and
 * exited 0. The runner is injected: nothing here starts PowerShell.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  createHookCheck,
  HOOK_CHECK_RETRY_MS,
  HOOK_CHECK_TIMEOUT_MS,
  runHookOnce,
  type HookRunner
} from '../src/main/providers/antigravity/hook-check'
import { harnuHookGroup, windowsHookArgv } from '../src/main/providers/antigravity/hook-file'
import {
  ANTIGRAVITY_ROW_ENV,
  HARNU_ANTIGRAVITY_ENDPOINT_ENV,
  HOOK_GROUP_TIMEOUT_S,
  writeAntigravityHookScript
} from '../src/main/providers/antigravity/hook-script'
import { realTmpdir } from './helpers/tmp'

const ROOT = 'C:\\Windows'
const SCRIPT = 'C:\\Users\\Jos\u00e9\\AppData\\Roaming\\Harnu\\antigravity\\harnu-hook.sh'
const CWD = 'C:\\Users\\Jos\u00e9\\AppData\\Roaming\\Harnu\\antigravity'
const ARGV = windowsHookArgv(SCRIPT, 'PreToolUse', ROOT)!

type Call = Parameters<HookRunner>

function rig(answers: Array<string | Error> = ['{}']) {
  const calls: Call[] = []
  let at = 0
  let clock = 1_000
  const settled = vi.fn()
  const run: HookRunner = async (...call) => {
    calls.push(call)
    const answer = answers[Math.min(at++, answers.length - 1)]
    if (answer instanceof Error) throw answer
    return { stdout: answer }
  }
  const check = createHookCheck({ run, settled, now: () => clock, log: () => {} })
  return {
    check,
    calls,
    settled,
    tick: (ms: number) => (clock += ms),
    ask: (retryNow = false, argv = ARGV) => check.request(argv, CWD, retryNow)
  }
}

describe('the command the check runs', () => {
  it('is the group command, word for word', () => {
    const group = harnuHookGroup(SCRIPT, 'win32', ROOT) as Record<
      string,
      Array<{ hooks: Array<{ command: string }> }>
    >
    const ps1 = SCRIPT.replace(/\.sh$/, '.ps1')
    expect(ARGV.args.at(-2)).toBe(ps1)
    expect(`${ARGV.file} ${ARGV.args.map((a) => (a === ps1 ? `"${a}"` : a)).join(' ')}`).toBe(
      group.PreToolUse[0].hooks[0].command
    )
  })

  it('has none when SystemRoot gives no path to PowerShell', () => {
    expect(windowsHookArgv(SCRIPT, 'PreToolUse', 'Windows')).toBeNull()
  })
})

describe('createHookCheck', () => {
  it('runs with empty stdin, a time limit and no Harnu row, and passes on exactly {}', async () => {
    vi.stubEnv(ANTIGRAVITY_ROW_ENV, 'row-1')
    vi.stubEnv(HARNU_ANTIGRAVITY_ENDPOINT_ENV, 'C:\\somewhere')
    try {
      const { check, calls, settled, ask } = rig()
      expect(check.state()).toBe('pending')
      ask()
      expect(check.state()).toBe('pending')
      await check.idle()
      expect(check.state()).toBe('passed')
      expect(settled).toHaveBeenCalledTimes(1)
      const [file, args, opts] = calls[0]
      expect({ file, args }).toEqual(ARGV)
      expect(opts).toMatchObject({ cwd: CWD, stdin: '', timeout: HOOK_CHECK_TIMEOUT_MS })
      expect(opts.env).not.toHaveProperty(ANTIGRAVITY_ROW_ENV)
      expect(opts.env).not.toHaveProperty(HARNU_ANTIGRAVITY_ENDPOINT_ENV)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each<[string, string | Error]>([
    ['a deny', '{"decision":"deny","reason":"x"}'],
    ['no output', ''],
    ['{} and a line break', '{}\r\n'],
    ['{} behind a mark', '\ufeff{}'],
    ['a warning before {}', 'WARNING: x\r\n{}'],
    [
      'an exit that is not 0',
      Object.assign(new Error('Command failed'), { code: 1, stdout: '{}' })
    ],
    ['no PowerShell', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })],
    ['a timeout', Object.assign(new Error('timed out'), { killed: true })]
  ])('fails on %s', async (_, answer) => {
    const { check, ask } = rig([answer])
    ask()
    await check.idle()
    expect(check.state()).toBe('failed')
  })

  it('runs once while in flight, and once for a pass, whoever asks', async () => {
    const { check, calls, ask, tick } = rig()
    ask()
    ask(true)
    await check.idle()
    ask()
    ask(true)
    tick(HOOK_CHECK_RETRY_MS * 2)
    ask()
    await check.idle()
    expect(calls).toHaveLength(1)
  })

  // The 30 s listing timer probes too: a failure must not start PowerShell every tick.
  it('tries a failure again at a launch, or once the pause is over, and stays failed until then', async () => {
    const { check, calls, ask, tick } = rig(['', '', '{}'])
    ask()
    await check.idle()
    tick(30_000)
    ask()
    await check.idle()
    expect(calls).toHaveLength(1)
    tick(HOOK_CHECK_RETRY_MS)
    ask()
    expect(check.state()).toBe('failed')
    await check.idle()
    expect(calls).toHaveLength(2)
    ask(true)
    await check.idle()
    expect(calls).toHaveLength(3)
    expect(check.state()).toBe('passed')
  })

  // A launch waits for a running check; agy gives the whole hook 15 s, so the check gets a third.
  it('holds a launch at most 5 s, whatever the runner does', async () => {
    vi.useFakeTimers()
    try {
      const check = createHookCheck({
        run: () => new Promise(() => {}),
        settled: () => {},
        log: () => {}
      })
      let waited = false
      check.request(ARGV, CWD, false)
      void check.wait().then(() => (waited = true))
      await vi.advanceTimersByTimeAsync(HOOK_CHECK_TIMEOUT_MS - 1)
      expect(waited).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(waited).toBe(true)
      expect(check.state()).toBe('pending')
      expect(HOOK_CHECK_TIMEOUT_MS).toBe(5_000)
      expect(HOOK_CHECK_TIMEOUT_MS).toBeLessThan(HOOK_GROUP_TIMEOUT_S * 1000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('has nothing to wait for with no run in flight', async () => {
    const { check, ask } = rig()
    await check.wait()
    ask()
    await check.idle()
    await check.wait()
    expect(check.state()).toBe('passed')
  })

  it('a different PowerShell path is checked again', async () => {
    const { check, calls, ask } = rig()
    ask()
    await check.idle()
    ask(false, windowsHookArgv(SCRIPT, 'PreToolUse', 'D:\\Windows')!)
    expect(check.state()).toBe('pending')
    await check.idle()
    expect(calls).toHaveLength(2)
  })
})

// The production command and runner against a real Windows PowerShell: only the Windows CI job runs
// these. A wrong assumption about what PowerShell prints would turn approvals off on every Windows
// computer, or claim them on a locked one.
describe.runIf(process.platform === 'win32')('the self-check for real', () => {
  let dir = ''
  let argv: { file: string; args: string[] }
  let script = ''

  beforeAll(async () => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu-agy-check-'))
    const written = await writeAntigravityHookScript(dir, 'win32')
    script = written.ps1!
    argv = windowsHookArgv(written.sh, 'PreToolUse')!
    // A runner's first PowerShell loads .NET from disk: that time is not what is tested here.
    spawnSync(argv.file, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'])
  }, 60_000)
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  async function check(run: HookRunner): Promise<{ state: string; log: string[] }> {
    const log: string[] = []
    const c = createHookCheck({ run, settled: () => {}, log: (line) => log.push(line) })
    c.request(argv, dir, false)
    await c.idle()
    return { state: c.state(), log }
  }

  it('passes where the hook runs', async () => {
    expect(await check(runHookOnce)).toEqual({ state: 'passed', log: [] })
  }, 30_000)

  it('fails under Constrained Language Mode, on what the script printed', async () => {
    const constrained: HookRunner = (file, args, opts) =>
      runHookOnce(
        file,
        [
          ...args.slice(0, args.indexOf('-File')),
          '-Command',
          `$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'; & $env:HOOK_UNDER_TEST ${args.at(-1)}; exit $LASTEXITCODE`
        ],
        { ...opts, env: { ...opts.env, HOOK_UNDER_TEST: script } }
      )
    const got = await check(constrained)
    expect(got.state).toBe('failed')
    expect(got.log.join('\n')).toContain('{ }')
  }, 30_000)
})
