/**
 * T545 E3: the Antigravity adapter launches and resumes. Every launch probes first (one `stat` of the
 * binary; the help runs once per version) and refuses what the probed manifest does not list before
 * any spec is built. A new launch is the returned-id path (E1): no native id, the row id in the
 * spec's environment, and only `session.started` naming the row. A resume names the conversation and
 * binds at spawn. Nothing here runs `agy`: the probe's deps are fakes over the 1.5.30 help.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import type { AdapterContext, AdapterEvent, CapabilityManifest } from '../src/shared/agent-adapter'
import {
  ANTIGRAVITY_CLIENT_STATICS,
  ANTIGRAVITY_MANIFEST_DEFAULTS,
  ANTIGRAVITY_ROW_ENV,
  antigravityInstallCommand,
  createAntigravityAdapter
} from '../src/main/providers/antigravity/adapter'
import type { AntigravityProbeDeps } from '../src/main/providers/antigravity/probe'
import type { HookRunner } from '../src/main/providers/antigravity/hook-check'
import type { AntigravityHookDeps } from '../src/main/providers/antigravity/hook-launch'
import { HARNU_ANTIGRAVITY_ENDPOINT_ENV } from '../src/main/providers/antigravity/hook-script'
import { checkHarnuGroup, harnuHookGroup } from '../src/main/providers/antigravity/hook-file'
import { isHookSource, type HookSource, type NormalizedHook } from '../src/main/hook-source'
import { realTmpdir } from './helpers/tmp'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const TOP = readFileSync(join(__dirname, 'fixtures/antigravity/1.5.30/help.txt'), 'utf8')
const BIN = '/u/.local/bin/agy'
/** A help that lists the flag 1.6.0 added. */
const TOP_SERVER = TOP.replace(
  /^( {2}--model .*)$/m,
  '$1\n  --no-server                     Run standalone'
)
const ID = '16c52828-cdf5-4d3b-a5a2-6135902006f7'
/**
 * The platform every shared setup and group comparison pins. With none, the adapter takes the host's,
 * and on Windows runs the real hook self-check: approvals stay closed until it answers, and the folder
 * it runs in cannot be removed. The Windows cases set `win32` themselves, with a stub for the run.
 */
const PLATFORM = 'linux'

function setup(opts: { help?: string; bin?: string | null } = {}): {
  adapter: ReturnType<typeof createAntigravityAdapter>
  events: AdapterEvent[]
} {
  let text: string | null = null
  const prober: AntigravityProbeDeps = {
    resolveCommand: async () => (opts.bin === undefined ? BIN : opts.bin),
    stamp: async (b) => `${b}|100|1`,
    readVersion: async () => '1.5.30',
    runHelp: async () => opts.help ?? TOP,
    store: {
      read: async () => text,
      write: async (t) => {
        text = t
      }
    }
  }
  const adapter = createAntigravityAdapter({ prober, log: () => {} })
  const events: AdapterEvent[] = []
  const ctx = {
    emit: (e: AdapterEvent) => events.push(e),
    log: { info: () => {}, warn: () => {}, error: () => {} }
  } as unknown as AdapterContext
  void adapter.start(ctx)
  return { adapter, events }
}

const dropLine = (flag: string): string => TOP.replace(new RegExp(`^ {2}${flag} .*$`, 'm'), '')

describe('what Settings → Clients shows (E7)', () => {
  it("has the vendor's install command for each platform, and the resume command", () => {
    expect(antigravityInstallCommand('win32')).toBe(
      'irm https://antigravity.google/cli/install.ps1 | iex'
    )
    for (const platform of ['darwin', 'linux'] as const) {
      expect(antigravityInstallCommand(platform)).toBe(
        'curl -fsSL https://antigravity.google/cli/install.sh | bash'
      )
    }
    expect(ANTIGRAVITY_CLIENT_STATICS.installCommand).toBe(
      antigravityInstallCommand(process.platform)
    )
    expect(ANTIGRAVITY_CLIENT_STATICS.resumeCommand).toBe('agy --conversation={id}')
  })
})

describe('the manifest E3 turns on', () => {
  it('resumes, takes effort and lists five postures; still never mints', () => {
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS.resume).toBe(true)
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS.mintsSessionId).toBe(false)
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS.launch).toEqual({
      models: 'free-text',
      effort: true,
      postures: ['ask', 'accept-edits', 'auto', 'plan', 'bypass']
    })
  })
})

describe('a new session', () => {
  it('starts agy with the row id in its env, no native id, and announces the row only', async () => {
    const { adapter, events } = setup()
    const r = await adapter.launch({
      harnuSessionId: 'row-1',
      cwd: '/w',
      model: 'gemini-3',
      effort: 'high',
      posture: 'auto',
      prompt: 'say hi'
    })
    expect(r.nativeId).toBeUndefined()
    expect(r.spec).toEqual({
      command: BIN,
      args: ['--model=gemini-3', '--effort=high', '--mode=auto', '--prompt-interactive=say hi'],
      cwd: '/w',
      env: { [ANTIGRAVITY_ROW_ENV]: 'row-1' },
      secretEnv: []
    })
    expect(ANTIGRAVITY_ROW_ENV).toBe('HARNU_ANTIGRAVITY_ROW')
    expect(events.map((e) => e.type)).toEqual(['session.started'])
    expect(events[0]!.ref).toEqual({ harnuSessionId: 'row-1' })
  })

  it('refuses a first prompt over the budget, and announces nothing', async () => {
    const { adapter, events } = setup()
    await expect(
      adapter.launch({ harnuSessionId: 'r', cwd: '/w', prompt: 'x'.repeat(24_001) })
    ).rejects.toThrow(/^PROMPT_TOO_LARGE: /)
    expect(events).toEqual([])
  })
})

describe('standalone (T545 E6, plan E6-2)', () => {
  it('passes --no-server first while the installed help lists it, on launch and resume', async () => {
    const { adapter } = setup({ help: TOP_SERVER })
    const a = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    expect(a.spec.args[0]).toBe('--no-server')
    const b = await adapter.resume!({ harnuSessionId: 'row-2', cwd: '/w', nativeId: ID })
    expect(b.spec.args).toEqual(['--no-server', `--conversation=${ID}`])
  })

  it('keeps --no-server with the launch options and the Ask posture, on launch and resume', async () => {
    const { adapter } = setup({ help: TOP_SERVER })
    // An extra argument cannot turn the standalone run off: Harnu owns both forms of the flag.
    const options = {
      cwd: '/w',
      model: 'm',
      posture: 'ask',
      extraArgs: ['--no-server=false', '-server', '--sandbox']
    }
    const a = await adapter.launch({ harnuSessionId: 'row-1', ...options })
    const b = await adapter.resume!({ harnuSessionId: 'row-2', nativeId: ID, ...options })
    for (const { args } of [a.spec, b.spec]) {
      expect(args[0]).toBe('--no-server')
      expect(args.filter((x) => /server/.test(x))).toEqual(['--no-server'])
      expect(args.filter((x) => x.startsWith('--settings='))).toHaveLength(1)
      expect(args).toContain('--sandbox')
    }
  })

  it('drops the argument, never the launch, when the help does not list it', async () => {
    const { adapter } = setup()
    const r = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w', model: 'm' })
    expect(r.spec.args).toEqual(['--model=m'])
  })
})

describe('a resume', () => {
  it('names the conversation and binds the row at spawn', async () => {
    const { adapter, events } = setup()
    const r = await adapter.resume!({ harnuSessionId: 'row-2', cwd: '/w', nativeId: ID })
    expect(r.nativeId).toBe(ID)
    expect(r.spec.args).toEqual([`--conversation=${ID}`])
    expect(r.spec.env).toEqual({ [ANTIGRAVITY_ROW_ENV]: 'row-2' })
    expect(events.map((e) => e.type)).toEqual(['session.started', 'identity.bound'])
    expect(events[1]).toMatchObject({ harnuSessionId: 'row-2', nativeId: ID })
  })

  it('refuses a prompt before anything starts', async () => {
    const { adapter, events } = setup()
    await expect(
      adapter.resume!({ harnuSessionId: 'r', cwd: '/w', nativeId: ID, prompt: 'go on' })
    ).rejects.toThrow(/^RESUME_PROMPT_UNSUPPORTED: /)
    expect(events).toEqual([])
  })

  it('is refused when the installed help no longer lists --conversation', async () => {
    const { adapter, events } = setup({ help: dropLine('--conversation') })
    await expect(adapter.resume!({ harnuSessionId: 'r', cwd: '/w', nativeId: ID })).rejects.toThrow(
      /cannot resume/
    )
    expect(events).toEqual([])
  })
})

describe('refused before anything starts', () => {
  it('a posture the manifest does not list', async () => {
    const { adapter, events } = setup()
    await expect(
      adapter.launch({ harnuSessionId: 'r', cwd: '/w', posture: 'read-only' })
    ).rejects.toThrow(/"read-only" posture/)
    expect(events).toEqual([])
  })

  it('Ask once the installed help drops --settings', async () => {
    const { adapter, events } = setup({ help: dropLine('--settings') })
    await expect(
      adapter.launch({ harnuSessionId: 'r', cwd: '/w', posture: 'ask' })
    ).rejects.toThrow(/"ask" posture/)
    expect(events).toEqual([])
  })

  it('every posture once the installed help drops --mode', async () => {
    const { adapter, events } = setup({ help: dropLine('--mode') })
    await expect(
      adapter.launch({ harnuSessionId: 'r', cwd: '/w', posture: 'plan' })
    ).rejects.toThrow(/"plan" posture/)
    expect(events).toEqual([])
    // With no posture asked, the launch still goes ahead.
    await expect(adapter.launch({ harnuSessionId: 'r', cwd: '/w' })).resolves.toBeDefined()
  })

  it('an effort once the installed help drops --effort', async () => {
    const { adapter, events } = setup({ help: dropLine('--effort') })
    await expect(
      adapter.launch({ harnuSessionId: 'r', cwd: '/w', effort: 'high' })
    ).rejects.toThrow(/takes no effort/)
    expect(events).toEqual([])
  })

  it('agy not installed', async () => {
    const { adapter, events } = setup({ bin: null })
    await expect(adapter.launch({ harnuSessionId: 'r', cwd: '/w' })).rejects.toThrow(
      /not installed/
    )
    expect(events).toEqual([])
  })
})

/**
 * T545 E4: Harnu's hook group. `start()` writes the script and the `harnu` group and leaves a marker;
 * a launch hands `agy` the endpoint file only while the group is installed; the manifest answers
 * approvals only then. Temp directories only: the real home is never resolved here.
 */
describe('hooks (E4)', () => {
  const TOKEN_FREE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/

  function hookSetup(
    endpoint: string | null = '/ud/hook-endpoint',
    home?: (dir: string) => string,
    version: () => string = () => '1.5.30'
  ): {
    adapter: ReturnType<typeof createAntigravityAdapter>
    deps: AntigravityHookDeps
    dir: string
  } {
    const dir = mkdtempSync(join(realTmpdir(), 'harnu-agy-adapter-'))
    const deps: AntigravityHookDeps = {
      hooksFile: join(dir, 'home', '.gemini', 'config', 'hooks.json'),
      scriptDir: join(dir, 'userData', 'antigravity'),
      markerFile: join(dir, 'userData', 'antigravity', 'hook-group.json'),
      endpoint: () => endpoint,
      platform: PLATFORM
    }
    let text: string | null = null
    const prober: AntigravityProbeDeps = {
      resolveCommand: async () => BIN,
      stamp: async (b) => `${b}|100|${version()}`,
      readVersion: async () => version(),
      runHelp: async () => TOP,
      store: {
        read: async () => text,
        write: async (t) => {
          text = t
        }
      }
    }
    const adapter = createAntigravityAdapter({
      prober,
      hooks: deps,
      log: () => {},
      ...(home ? { homedir: () => home(dir) } : {})
    })
    return { adapter, deps, dir }
  }

  const ctx = {
    emit: () => {},
    log: { info: () => {}, warn: () => {}, error: () => {} }
  } as unknown as AdapterContext

  it('without hook deps nothing is written and approvals stay in the client', async () => {
    const { adapter } = setup()
    expect((await adapter.probe()).answersApprovals).toBe(false)
    expect((await adapter.probe()).toolCallGate).toBe('none')
    const r = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    expect(r.spec.env).toEqual({ [ANTIGRAVITY_ROW_ENV]: 'row-1' })
  })

  it('start writes the script, the group and the marker; a launch gets the endpoint file', async () => {
    const { adapter, deps, dir } = hookSetup()
    await adapter.start(ctx)
    await adapter.probe() // the group waits for the version check, which boot does not wait for
    expect(existsSync(join(deps.scriptDir, 'harnu-hook.sh'))).toBe(true)
    expect(
      await checkHarnuGroup(deps.hooksFile, join(deps.scriptDir, 'harnu-hook.sh'), PLATFORM)
    ).toBe('installed')
    expect(JSON.parse(readFileSync(deps.markerFile, 'utf8'))).toEqual({ hooksFile: deps.hooksFile })
    expect((await adapter.probe()).answersApprovals).toBe(true)
    // D-7: the live check passed (docs/studies/T545-E4-antigravity-live-check.md), so the
    // Sentinel may deny through the group while it is installed.
    expect((await adapter.probe()).toolCallGate).toBe('per-call')
    const r = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    expect(r.spec.env).toEqual({
      [ANTIGRAVITY_ROW_ENV]: 'row-1',
      [HARNU_ANTIGRAVITY_ENDPOINT_ENV]: '/ud/hook-endpoint'
    })
    expect(JSON.stringify(r.spec)).not.toMatch(TOKEN_FREE)
    rmSync(dir, { recursive: true, force: true })
  })

  it('an agy below the tested minimum gets no global group, and loses one Harnu left', async () => {
    let version = '1.5.29'
    const { adapter, deps, dir } = hookSetup('/ud/hook-endpoint', undefined, () => version)
    await adapter.start(ctx)
    expect((await adapter.probe()).answersApprovals).toBe(false)
    expect(existsSync(deps.hooksFile)).toBe(false)
    const old = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    expect(old.spec.env).toEqual({ [ANTIGRAVITY_ROW_ENV]: 'row-1' })
    // Settings → Clients must not promise the group at the next start.
    expect(adapter.hookFile!()).toMatchObject({ state: 'missing', problem: 'client-too-old' })
    // Updated while Harnu runs: the next probe installs it.
    version = '1.5.30'
    expect((await adapter.probe()).answersApprovals).toBe(true)
    expect(adapter.hookFile!()).toEqual({ path: deps.hooksFile, state: 'installed' })
    // And back: `{}` would deny every call there, so the group goes.
    version = '1.5.29'
    expect((await adapter.probe()).answersApprovals).toBe(false)
    expect(readFileSync(deps.hooksFile, 'utf8')).not.toContain('harnu')
    rmSync(dir, { recursive: true, force: true })
  })

  it('the bridge is not listening: the launch carries no endpoint and still starts', async () => {
    const { adapter, dir } = hookSetup(null)
    await adapter.start(ctx)
    const r = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    expect(r.spec.env).toEqual({ [ANTIGRAVITY_ROW_ENV]: 'row-1' })
    rmSync(dir, { recursive: true, force: true })
  })

  it.each([
    ['switched off by the operator', 'disabled'],
    ['removed after start', 'missing'],
    ['an unparseable file', 'corrupt']
  ])(
    'the group %s: no endpoint, approvals in the client, the launch still starts',
    async (_n, how) => {
      const { adapter, deps, dir } = hookSetup()
      await adapter.start(ctx)
      await adapter.probe()
      const script = join(deps.scriptDir, 'harnu-hook.sh')
      if (how === 'disabled') {
        writeFileSync(
          deps.hooksFile,
          JSON.stringify({ harnu: { ...harnuHookGroup(script, PLATFORM), enabled: false } })
        )
      } else if (how === 'missing') {
        writeFileSync(deps.hooksFile, '{}')
      } else {
        writeFileSync(deps.hooksFile, '{ nope')
      }
      const r = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
      expect(r.spec.env).toEqual({ [ANTIGRAVITY_ROW_ENV]: 'row-1' })
      expect((await adapter.probe()).answersApprovals).toBe(false)
      expect((await adapter.probe()).toolCallGate).toBe('none')
      rmSync(dir, { recursive: true, force: true })
    }
  )

  it('a group the operator switched off before start stays off, and no marker is written', async () => {
    const { adapter, deps, dir } = hookSetup()
    mkdirSync(join(deps.hooksFile, '..'), { recursive: true })
    const before = JSON.stringify({
      harnu: { ...harnuHookGroup(join(deps.scriptDir, 'harnu-hook.sh'), PLATFORM), enabled: false }
    })
    writeFileSync(deps.hooksFile, before)
    await adapter.start(ctx)
    expect(readFileSync(deps.hooksFile, 'utf8')).toBe(before)
    expect(existsSync(deps.markerFile)).toBe(false)
    expect((await adapter.probe()).answersApprovals).toBe(false)
    expect((await adapter.probe()).toolCallGate).toBe('none')
    rmSync(dir, { recursive: true, force: true })
  })

  // T545 E7: Settings → Clients names the file Harnu writes and the state of its group.
  it('reports no hooks file before start, and the installed group after', async () => {
    const { adapter, deps, dir } = hookSetup()
    expect(adapter.hookFile!()).toBeNull()
    const clientChanged = vi.fn()
    await adapter.start({ ...ctx, clientChanged })
    await adapter.probe()
    expect(adapter.hookFile!()).toEqual({ path: deps.hooksFile, state: 'installed' })
    expect(clientChanged).toHaveBeenCalledTimes(1)

    // A launch that reads the same state says nothing.
    clientChanged.mockClear()
    await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    expect(clientChanged).not.toHaveBeenCalled()

    // The operator switched the group off: the next launch sees it, once.
    writeFileSync(
      deps.hooksFile,
      JSON.stringify({
        harnu: {
          ...harnuHookGroup(join(deps.scriptDir, 'harnu-hook.sh'), PLATFORM),
          enabled: false
        }
      })
    )
    await adapter.launch({ harnuSessionId: 'row-2', cwd: '/w' })
    expect(adapter.hookFile!()).toEqual({ path: deps.hooksFile, state: 'disabled' })
    expect(clientChanged).toHaveBeenCalledTimes(1)
    rmSync(dir, { recursive: true, force: true })
  })

  // Delta 1: the Windows group names PowerShell under SystemRoot, at launch and at every probe.
  it('on Windows, reads its own group as installed with the same SystemRoot', async () => {
    const { adapter, deps, dir } = windowsSetup(async () => ({ stdout: '{}' }))
    await adapter.start(ctx)
    await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    expect(adapter.hookFile!()!.state).toBe('installed')
    expect(deps.systemRoot).toBe('C:\\Windows')
    rmSync(dir, { recursive: true, force: true })
  })

  // Delta 2: the group can read installed while the script never runs, and agy then fails open.
  function windowsSetup(run: HookRunner): ReturnType<typeof hookSetup> {
    const setup = hookSetup()
    setup.deps.platform = 'win32'
    setup.deps.systemRoot = 'C:\\Windows'
    setup.deps.run = run
    return setup
  }
  const settle = (): Promise<void> => new Promise((r) => setImmediate(r))

  it('on Windows, claims nothing while the self-check is out, and approvals once it passes', async () => {
    let answer: (r: { stdout: string }) => void = () => {}
    const run = vi.fn<HookRunner>(() => new Promise((r) => (answer = r)))
    const { adapter, dir } = windowsSetup(run)
    const told: CapabilityManifest[] = []
    const clientChanged = vi.fn()
    // `start` and `probe` come back with the check still out: neither waits for PowerShell.
    await adapter.start({ ...ctx, manifestChanged: (m) => told.push(m), clientChanged })
    const pending = await adapter.probe()
    expect(pending.answersApprovals).toBe(false)
    expect(pending.toolCallGate).toBe('none')
    // The doc can still arrive if the hook turns out to run.
    expect(pending.instructionInjection).toBe('append')
    expect(adapter.hookFile!()).toMatchObject({ state: 'installed', problem: 'check-pending' })
    expect(run).toHaveBeenCalledTimes(1)
    clientChanged.mockClear()

    answer({ stdout: '{}' })
    await settle()
    expect(clientChanged).toHaveBeenCalled()
    expect(told.at(-1)).toMatchObject({ answersApprovals: true, toolCallGate: 'per-call' })
    expect(adapter.hookFile!()).not.toHaveProperty('problem')
    expect((await adapter.probe()).answersApprovals).toBe(true)
    expect(run).toHaveBeenCalledTimes(1)
    rmSync(dir, { recursive: true, force: true })
  })

  // The app names no platform (`defaultAntigravityHookDeps`), so only this reaches the host default
  // on Windows: every other case here pins one. Elsewhere there is no check to wait for.
  it.runIf(process.platform === 'win32')(
    'on a Windows host, with no platform named, waits for the self-check before claiming approvals',
    async () => {
      let answer: (r: { stdout: string }) => void = () => {}
      const run = vi.fn<HookRunner>(() => new Promise((r) => (answer = r)))
      const { adapter, deps, dir } = hookSetup()
      delete deps.platform
      deps.run = run
      await adapter.start(ctx)
      expect((await adapter.probe()).answersApprovals).toBe(false)
      expect(adapter.hookFile!()).toMatchObject({ state: 'installed', problem: 'check-pending' })
      expect(run).toHaveBeenCalledTimes(1)

      answer({ stdout: '{}' })
      await settle()
      expect((await adapter.probe()).answersApprovals).toBe(true)
      rmSync(dir, { recursive: true, force: true })
    }
  )

  it('on Windows, a self-check that fails claims nothing, says why, and runs again at a launch only', async () => {
    const run = vi.fn<HookRunner>(async () => ({ stdout: '{"decision":"deny","reason":"x"}' }))
    const { adapter, dir } = windowsSetup(run)
    const events: AdapterEvent[] = []
    await adapter.start({ ...ctx, emit: (e) => events.push(e) })
    await adapter.probe()
    await settle()
    const m = await adapter.probe()
    expect(m).toMatchObject({
      answersApprovals: false,
      toolCallGate: 'none',
      instructionInjection: 'none'
    })
    expect(adapter.hookFile!()).toMatchObject({ state: 'installed', problem: 'check-failed' })
    await adapter.probe()
    await settle()
    expect(run).toHaveBeenCalledTimes(1)

    const r = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w', instructions: 'the doc' })
    await settle()
    expect(run).toHaveBeenCalledTimes(2)
    // No endpoint: what the row says, approvals in the client, is then what happens.
    expect(r.spec.env).toEqual({ [ANTIGRAVITY_ROW_ENV]: 'row-1' })
    // No hook, no doc: the row says it started without one.
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'session.metadata.updated',
        metadata: { environmentDoc: 'missed' }
      })
    )
    rmSync(dir, { recursive: true, force: true })
  })

  it('on macOS and Linux there is no self-check', async () => {
    const { adapter, deps, dir } = hookSetup()
    const run = vi.fn<HookRunner>()
    deps.platform = 'darwin'
    deps.run = run
    await adapter.start(ctx)
    expect((await adapter.probe()).answersApprovals).toBe(true)
    expect(adapter.hookFile!()).not.toHaveProperty('problem')
    expect(run).not.toHaveBeenCalled()
    rmSync(dir, { recursive: true, force: true })
  })

  // Delta 3: a session says how it was launched, whatever the client claims later.
  const approvalsInClient = (row: string): unknown =>
    expect.objectContaining({
      ref: { harnuSessionId: row },
      type: 'session.metadata.updated',
      metadata: { approvals: 'client' }
    })

  it('on Windows, a launch waits for the self-check that is running, then has the endpoint', async () => {
    let answer: (r: { stdout: string }) => void = () => {}
    const run = vi.fn<HookRunner>(() => new Promise((r) => (answer = r)))
    const { adapter, dir } = windowsSetup(run)
    const events: AdapterEvent[] = []
    await adapter.start({ ...ctx, emit: (e) => events.push(e) })
    let launched = false
    const out = adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' }).then((r) => {
      launched = true
      return r
    })
    // Longer than the launch's own file reads.
    await new Promise((r) => setTimeout(r, 100))
    expect(launched).toBe(false)

    answer({ stdout: '{}' })
    const r = await out
    expect(r.spec.env).toHaveProperty(HARNU_ANTIGRAVITY_ENDPOINT_ENV)
    expect(run).toHaveBeenCalledTimes(1)
    expect(events).not.toContainEqual(approvalsInClient('row-1'))
    rmSync(dir, { recursive: true, force: true })
  })

  it('a launch without the endpoint says so after it starts, and a relaunch decides again', async () => {
    const answers = ['', '', '{}']
    const run = vi.fn<HookRunner>(async () => ({ stdout: answers.shift() ?? '{}' }))
    const { adapter, dir } = windowsSetup(run)
    const events: AdapterEvent[] = []
    await adapter.start({ ...ctx, emit: (e) => events.push(e) })
    await adapter.probe()
    await settle()

    // The boot check failed, and so does the one this launch runs.
    const first = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    expect(first.spec.env).not.toHaveProperty(HARNU_ANTIGRAVITY_ENDPOINT_ENV)
    const types = events.map((e) => e.type)
    expect(events).toContainEqual(approvalsInClient('row-1'))
    // The host drops a fact about a row it does not know yet.
    expect(types.indexOf('session.metadata.updated')).toBeGreaterThan(
      types.indexOf('session.started')
    )

    events.length = 0
    const second = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    expect(second.spec.env).toHaveProperty(HARNU_ANTIGRAVITY_ENDPOINT_ENV)
    expect(events).not.toContainEqual(approvalsInClient('row-1'))
    rmSync(dir, { recursive: true, force: true })
  })

  it.each(['darwin', 'linux'] as const)(
    'on %s, a launch or resume with the group switched off says approvals stay in the client',
    async (platform) => {
      const { adapter, deps, dir } = hookSetup()
      deps.platform = platform
      const events: AdapterEvent[] = []
      await adapter.start({ ...ctx, emit: (e) => events.push(e) })
      await adapter.probe()
      const file = JSON.parse(readFileSync(deps.hooksFile, 'utf8'))
      file.harnu.enabled = false
      writeFileSync(deps.hooksFile, JSON.stringify(file))

      await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
      await adapter.resume!({
        harnuSessionId: 'row-2',
        nativeId: '11111111-2222-3333-4444-555555555555',
        cwd: '/w'
      })
      expect(events).toContainEqual(approvalsInClient('row-1'))
      expect(events).toContainEqual(approvalsInClient('row-2'))
      rmSync(dir, { recursive: true, force: true })
    }
  )

  it('on Windows, a self-check still pending when the wait ends gives the launch no endpoint', async () => {
    // The check never answers, as one whose runner is stuck: only the wait's own bound ends it.
    const run = vi.fn<HookRunner>(() => new Promise(() => {}))
    const { adapter, dir } = windowsSetup(run)
    const events: AdapterEvent[] = []
    await adapter.start({ ...ctx, emit: (e) => events.push(e) })

    const r = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })

    expect(r.spec.env).not.toHaveProperty(HARNU_ANTIGRAVITY_ENDPOINT_ENV)
    expect(events).toContainEqual(approvalsInClient('row-1'))
    rmSync(dir, { recursive: true, force: true })
  }, 20_000)

  // Note 5: "written again at the next start" is not true of a group Harnu will not write.
  it('on Windows, says why when it cannot write its group', async () => {
    const run = vi.fn<HookRunner>()
    const { adapter, deps, dir } = windowsSetup(run)
    deps.systemRoot = 'Windows'
    await adapter.start(ctx)
    await adapter.probe()
    expect(adapter.hookFile!()).toMatchObject({ state: 'missing', problem: 'system-root' })
    mkdirSync(join(deps.hooksFile, '..'), { recursive: true })
    writeFileSync(deps.hooksFile, '{"harnu":{"Stop":[]}}')
    await adapter.probe()
    expect(adapter.hookFile!()).toMatchObject({ state: 'changed', problem: 'system-root' })
    deps.systemRoot = 'C:\\Windows'
    deps.scriptDir = join(dir, 'a%b')
    await adapter.probe()
    expect(adapter.hookFile!()).toMatchObject({ state: 'changed', problem: 'path-percent' })
    expect(run).not.toHaveBeenCalled()
    rmSync(dir, { recursive: true, force: true })
  })

  it('shows the home folder as ~', async () => {
    const { adapter, dir } = hookSetup('/ud/hook-endpoint', (d) => join(d, 'home'))
    await adapter.start(ctx)
    await adapter.probe()
    expect(adapter.hookFile!()!.path).toBe(join('~', '.gemini', 'config', 'hooks.json'))
    rmSync(dir, { recursive: true, force: true })
  })

  it('leaves a path that only starts like the home folder as it is', async () => {
    const { adapter, deps, dir } = hookSetup('/ud/hook-endpoint', (d) => join(d, 'ho'))
    await adapter.start(ctx)
    await adapter.probe()
    expect(adapter.hookFile!()!.path).toBe(deps.hooksFile)
    rmSync(dir, { recursive: true, force: true })
  })

  it('is a hook source with the Antigravity translators', async () => {
    const { adapter } = hookSetup()
    expect(isHookSource(adapter)).toBe(true)
    const hs = adapter as unknown as HookSource
    expect(hs.serializeDecision?.('PreToolUse', { permissionDecision: 'allow', by: 'x' })).toBe(
      '{"decision":"auto_approve"}'
    )
    expect(
      hs.normalizeHook?.('SessionStart', { harnuRow: 'row-1', event: { conversationId: ID } })
    ).toMatchObject({ sessionId: ID, harnuSessionId: 'row-1' })
    expect(hs.foldHook({ sessionId: ID, event: 'Stop', ts: 1 })).toEqual([
      { ref: { nativeId: ID }, at: 1, type: 'state.changed', state: 'idle' }
    ])
  })
})

/**
 * T545 E6: while a `PreToolUse` body cannot be read, approvals are back in the client, and the host
 * hears every change of the manifest at once: a version replaced in place, the gate closing or
 * opening. Temp directories only.
 */
describe('what the host is told (E6)', () => {
  const UNREADABLE = { harnuRow: 'row-1', event: { conversationId: ID, toolCall: 'x' } }
  const READABLE = {
    harnuRow: 'row-1',
    event: { conversationId: ID, toolCall: { name: 'run_command', args: {} } }
  }

  let dirs: string[] = []
  afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
    dirs = []
  })

  async function watched(): Promise<{
    adapter: ReturnType<typeof createAntigravityAdapter>
    hooks: HookSource
    told: CapabilityManifest[]
    update: (stamp: string, version: string) => void
  }> {
    const dir = mkdtempSync(join(realTmpdir(), 'harnu-agy-told-'))
    dirs.push(dir)
    let stamp = `${BIN}|100|1`
    let version = '1.5.30'
    let text: string | null = null
    const told: CapabilityManifest[] = []
    const adapter = createAntigravityAdapter({
      prober: {
        resolveCommand: async () => BIN,
        stamp: async () => stamp,
        readVersion: async () => version,
        runHelp: async () => TOP,
        store: {
          read: async () => text,
          write: async (t) => {
            text = t
          }
        }
      },
      hooks: {
        hooksFile: join(dir, 'home', '.gemini', 'config', 'hooks.json'),
        scriptDir: join(dir, 'userData', 'antigravity'),
        markerFile: join(dir, 'userData', 'antigravity', 'hook-group.json'),
        endpoint: () => '/ud/hook-endpoint',
        platform: PLATFORM
      },
      log: () => {}
    })
    await adapter.start({
      emit: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} },
      manifestChanged: (m: CapabilityManifest) => told.push(m)
    } as unknown as AdapterContext)
    return {
      adapter,
      hooks: adapter as unknown as HookSource,
      told,
      update: (s, v) => {
        stamp = s
        version = v
      }
    }
  }

  const gate = (m: CapabilityManifest | undefined): unknown => ({
    answersApprovals: m?.answersApprovals,
    toolCallGate: m?.toolCallGate
  })
  const OPEN = { answersApprovals: true, toolCallGate: 'per-call' }
  const CLOSED = { answersApprovals: false, toolCallGate: 'none' }

  it('a binary replaced in place is told at the next launch, with its new version', async () => {
    const { adapter, told, update } = await watched()
    await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    expect(told.at(-1)).toMatchObject({ cliVersion: '1.5.30', withinTestedRange: true })
    update(`${BIN}|120|2`, '1.7.0')
    await adapter.launch({ harnuSessionId: 'row-2', cwd: '/w' })
    expect(told.at(-1)).toMatchObject({ cliVersion: '1.7.0', withinTestedRange: false })
    expect(gate(told.at(-1))).toEqual(OPEN)
  })

  it('an unreadable PreToolUse closes the gate once; the next readable one opens it', async () => {
    const { adapter, hooks, told } = await watched()
    await adapter.probe()
    told.length = 0

    expect(hooks.normalizeHook!('PreToolUse', UNREADABLE)).toBeNull()
    expect(told.map(gate)).toEqual([CLOSED])
    expect(gate(await adapter.probe())).toEqual(CLOSED)

    hooks.normalizeHook!('PreToolUse', UNREADABLE)
    expect(told).toHaveLength(1)

    // Told before normalizeHook returns: `askOperator` reads it right after (Review Focus 2).
    expect(hooks.normalizeHook!('PreToolUse', READABLE)).not.toBeNull()
    expect(told.map(gate)).toEqual([CLOSED, OPEN])
    expect(gate(await adapter.probe())).toEqual(OPEN)
  })

  it('no other event changes the gate', async () => {
    const { adapter, hooks, told } = await watched()
    await adapter.probe()
    told.length = 0
    hooks.normalizeHook!('Stop', { harnuRow: 'row-1', event: { conversationId: ID } })
    hooks.normalizeHook!('Stop', {
      harnuRow: 'row-1',
      event: { conversationId: ID, fullyIdle: true }
    })
    expect(told).toEqual([])
    hooks.normalizeHook!('PreToolUse', UNREADABLE)
    hooks.normalizeHook!('Stop', {
      harnuRow: 'row-1',
      event: { conversationId: ID, fullyIdle: true }
    })
    expect(told.map(gate)).toEqual([CLOSED])
  })

  it('before any probe nothing is told, and the first probe carries the closed gate', async () => {
    const { adapter, hooks, told } = await watched()
    hooks.normalizeHook!('PreToolUse', UNREADABLE)
    expect(told).toEqual([])
    expect(gate(await adapter.probe())).toEqual(CLOSED)
  })

  it('gives the bridge force_ask for a gate it could not read', async () => {
    const { hooks } = await watched()
    expect(hooks.unreadableReply!('PreToolUse')).toBe('{"decision":"force_ask"}')
  })
})

/**
 * T545 E6: the first hook body of a version Harnu cannot read raises one Activity notice, also across
 * a restart. `dispose` is awaited before each assertion: it settles the notice and its file.
 */
/** True for every kind of unreadable hook (verification of E6, finding 1). */
const UNREADABLE_DESCRIPTION =
  'Harnu was tested up to 1.6.2. Any tool call Harnu cannot read is asked in Antigravity CLI itself.'

describe('one notice per version (E6)', () => {
  let dir = ''
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const fresh = (): void => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu-agy-notice-'))
  }

  /** A row Harnu launched, so the adapter knows which version its hooks come from. */
  const launched = (
    adapter: ReturnType<typeof createAntigravityAdapter>,
    harnuSessionId = 'row-a'
  ): Promise<unknown> => adapter.launch({ harnuSessionId, cwd: '/work/row' })

  async function run(
    version: string | (() => string) = '1.7.0',
    deliver?: (n: AdapterNotice) => Promise<unknown>
  ): Promise<{
    adapter: ReturnType<typeof createAntigravityAdapter>
    hooks: HookSource
    notices: AdapterNotice[]
    logs: string[]
    scriptDir: string
  }> {
    const scriptDir = join(dir, 'userData', 'antigravity')
    let text: string | null = null
    const notices: AdapterNotice[] = []
    const logs: string[] = []
    const adapter = createAntigravityAdapter({
      prober: {
        resolveCommand: async () => BIN,
        stamp: async (b) => `${b}|100|${typeof version === 'string' ? version : version()}`,
        readVersion: async () => (typeof version === 'string' ? version : version()),
        runHelp: async () => TOP,
        store: {
          read: async () => text,
          write: async (t) => {
            text = t
          }
        }
      },
      hooks: {
        hooksFile: join(dir, 'home', '.gemini', 'config', 'hooks.json'),
        scriptDir,
        markerFile: join(scriptDir, 'hook-group.json'),
        endpoint: () => '/ud/hook-endpoint',
        platform: PLATFORM
      },
      log: (l) => logs.push(l)
    })
    await adapter.start({
      emit: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} },
      notice: deliver ?? ((n: AdapterNotice) => notices.push(n))
    } as unknown as AdapterContext)
    return { adapter, hooks: adapter as unknown as HookSource, notices, logs, scriptDir }
  }

  const bad = (cwd?: string, row = 'row-unknown', extra: object = {}): Record<string, unknown> => ({
    harnuRow: row,
    event: { conversationId: ID, toolCall: 'x', ...(cwd ? { cwd } : {}), ...extra }
  })
  const file = (scriptDir: string): string => join(scriptDir, 'noticed-versions.json')

  it('50 unreadable bodies make exactly one notice, with the body’s folder', async () => {
    fresh()
    const { adapter, hooks, notices } = await run()
    await launched(adapter)
    for (let i = 0; i < 50; i++) hooks.normalizeHook!('PreToolUse', bad('/work/example', 'row-a'))
    await adapter.dispose()
    expect(notices).toEqual([
      {
        folderPath: '/work/example',
        title: 'Harnu could not read a hook from Antigravity CLI 1.7.0',
        description: UNREADABLE_DESCRIPTION,
        kind: 'warning',
        sessionId: 'row-a',
        titleKey: 'clients.notice.unreadableHookTitle',
        descriptionKey: 'clients.notice.unreadableHookDescription',
        params: { client: 'Antigravity CLI', version: '1.7.0', tested: '1.6.2' }
      }
    ])
  })

  it('a notice that did not reach Activity is not recorded as given', async () => {
    fresh()
    // No window, then a refused push, then a delivered one.
    const outcomes = [
      (): Promise<unknown> => Promise.reject(new Error('NO_WINDOW')),
      (): Promise<unknown> => Promise.resolve({ ok: false, error: 'BAD_ARGS' }),
      (): Promise<unknown> => Promise.resolve({ ok: true })
    ]
    let asked = 0
    const { adapter, hooks, logs, scriptDir } = await run('1.7.0', () => outcomes[asked++]())
    await launched(adapter)
    const failed = (): number => logs.filter((l) => l.includes('notice failed')).length
    for (const attempt of [1, 2]) {
      hooks.normalizeHook!('PreToolUse', bad('/work/example', 'row-a'))
      await vi.waitFor(() => expect(failed()).toBe(attempt), { timeout: 1000 })
      expect(existsSync(file(scriptDir))).toBe(false)
    }
    hooks.normalizeHook!('PreToolUse', bad('/work/example', 'row-a'))
    hooks.normalizeHook!('PreToolUse', bad('/work/example', 'row-a'))
    await adapter.dispose()
    expect(asked).toBe(3)
    expect(JSON.parse(readFileSync(file(scriptDir), 'utf8'))).toEqual({ versions: ['1.7.0'] })
  })

  it('an unreadable Stop claims nothing about approvals, and a recovery cannot make it false', async () => {
    fresh()
    const { adapter, hooks, notices } = await run()
    await launched(adapter)
    hooks.normalizeHook!('Stop', { harnuRow: 'row-a', event: { conversationId: ID } })
    await adapter.dispose()
    expect(notices.map((n) => [n.title, n.description])).toEqual([
      ['Harnu could not read a hook from Antigravity CLI 1.7.0', UNREADABLE_DESCRIPTION]
    ])
  })

  it('names the version of the session that sent the hook, not the last one probed', async () => {
    fresh()
    let installed = '1.5.30'
    const { adapter, hooks, notices, logs } = await run(() => installed)
    await launched(adapter, 'row-old')
    installed = '1.7.0'
    await launched(adapter, 'row-new')
    hooks.normalizeHook!('PreToolUse', bad('/w', 'row-old'))
    hooks.normalizeHook!('PreToolUse', bad('/w', 'row-new'))
    hooks.normalizeHook!('PreToolUse', bad('/w', 'row-old'))
    await adapter.dispose()
    expect(notices.map((n) => n.params?.version)).toEqual(['1.5.30', '1.7.0'])
    expect(logs.filter((l) => l.includes('unreadable'))[0]).toContain('from 1.5.30 ')
  })

  it('a session whose version is not known gets a notice that names none, kept for this run only', async () => {
    fresh()
    const { adapter, hooks, notices, scriptDir } = await run()
    await launched(adapter)
    hooks.normalizeHook!('PreToolUse', bad('/w', 'row-nobody'))
    hooks.normalizeHook!('PreToolUse', bad('/w', 'row-nobody'))
    await adapter.dispose()
    expect(notices).toEqual([
      {
        folderPath: '/w',
        title: 'Harnu could not read a hook from Antigravity CLI, version unknown',
        description: UNREADABLE_DESCRIPTION,
        kind: 'warning',
        titleKey: 'clients.notice.unreadableHookTitleUnknown',
        descriptionKey: 'clients.notice.unreadableHookDescription',
        params: { client: 'Antigravity CLI', tested: '1.6.2' }
      }
    ])
    // Not remembered on disk: it would silence every later run.
    expect(existsSync(file(scriptDir))).toBe(false)
  })

  it('an event other than a gate counts too', async () => {
    fresh()
    const { adapter, hooks, notices } = await run()
    await adapter.probe()
    hooks.normalizeHook!('Stop', { harnuRow: 'r', event: { conversationId: ID, cwd: '/w' } })
    await adapter.dispose()
    expect(notices).toHaveLength(1)
  })

  it('a restart says nothing again for the version, and speaks for a new one', async () => {
    fresh()
    const first = await run()
    await launched(first.adapter)
    first.hooks.normalizeHook!('PreToolUse', bad('/w', 'row-a'))
    await first.adapter.dispose()

    const second = await run()
    await launched(second.adapter)
    second.hooks.normalizeHook!('PreToolUse', bad('/w', 'row-a'))
    await second.adapter.dispose()
    expect(second.notices).toEqual([])

    const third = await run('1.6.2')
    await launched(third.adapter)
    third.hooks.normalizeHook!('PreToolUse', bad('/w', 'row-a'))
    await third.adapter.dispose()
    expect(third.notices.map((n) => n.params?.version)).toEqual(['1.6.2'])
  })

  it('a body with no folder uses the latest row’s, and names the row it came from', async () => {
    fresh()
    const { adapter, hooks, notices } = await run()
    await adapter.launch({ harnuSessionId: 'row-a', cwd: '/work/a' })
    await adapter.launch({ harnuSessionId: 'row-b', cwd: '/work/b' })
    hooks.normalizeHook!('PreToolUse', bad())
    await adapter.dispose()
    expect(notices.map((n) => [n.folderPath, n.sessionId])).toEqual([['/work/b', undefined]])

    rmSync(dir, { recursive: true, force: true })
    fresh()
    const named = await run()
    await named.adapter.launch({ harnuSessionId: 'row-a', cwd: '/work/a' })
    await named.adapter.launch({ harnuSessionId: 'row-b', cwd: '/work/b' })
    named.hooks.normalizeHook!('PreToolUse', bad(undefined, 'row-a'))
    await named.adapter.dispose()
    expect(named.notices.map((n) => [n.folderPath, n.sessionId])).toEqual([['/work/a', 'row-a']])
  })

  it('with no folder to be found it waits for a body that has one', async () => {
    fresh()
    const { adapter, hooks, notices, scriptDir } = await run()
    await adapter.probe()
    hooks.normalizeHook!('PreToolUse', bad())
    hooks.normalizeHook!('PreToolUse', {})
    expect(existsSync(file(scriptDir))).toBe(false)
    hooks.normalizeHook!('PreToolUse', bad('/w'))
    await adapter.dispose()
    expect(notices.map((n) => n.folderPath)).toEqual(['/w'])
  })

  it('before any launch it posts once, naming no version', async () => {
    fresh()
    const { adapter, hooks, notices } = await run()
    hooks.normalizeHook!('PreToolUse', bad('/w'))
    await adapter.probe()
    hooks.normalizeHook!('PreToolUse', bad('/w'))
    await adapter.dispose()
    expect(notices).toHaveLength(1)
    expect(notices[0].params).not.toHaveProperty('version')
  })

  it('keeps the newest 20 versions in an owner-only file', async () => {
    fresh()
    const scriptDir = join(dir, 'userData', 'antigravity')
    mkdirSync(scriptDir, { recursive: true })
    const old = Array.from({ length: 20 }, (_, i) => `1.5.${i}`)
    writeFileSync(file(scriptDir), JSON.stringify({ versions: old }))
    const { adapter, hooks } = await run()
    await launched(adapter)
    hooks.normalizeHook!('PreToolUse', bad('/w', 'row-a'))
    await adapter.dispose()
    expect(JSON.parse(readFileSync(file(scriptDir), 'utf8'))).toEqual({
      versions: [...old.slice(1), '1.7.0']
    })
    if (process.platform !== 'win32') expect(statSync(file(scriptDir)).mode & 0o777).toBe(0o600)
  })

  it('logs one counted line per body, never the body', async () => {
    fresh()
    const { adapter, hooks, logs } = await run()
    await launched(adapter)
    logs.length = 0
    hooks.normalizeHook!('PreToolUse', bad('/w', 'row-a', { secret: 'MARKER-never-logged' }))
    hooks.normalizeHook!('PreToolUse', bad('/w', 'row-a'))
    await adapter.dispose()
    expect(logs.filter((l) => l.includes('unreadable'))).toEqual([
      '[antigravity] unreadable PreToolUse hook from 1.7.0 (1 so far): toolCall',
      '[antigravity] unreadable PreToolUse hook from 1.7.0 (2 so far): toolCall'
    ])
    expect(logs.join('\n')).not.toContain('MARKER-never-logged')
    expect(logs.join('\n')).not.toContain('/w')
  })
})

/** T545 E6, D-8: a version Harnu has not tested keeps Harnu's hooks; only config writes stop. */
describe('an untested version keeps the hook group (E6)', () => {
  let dir = ''
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('start() still writes the group and launch() still hands over the endpoint', async () => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu-agy-range-'))
    const hooksFile = join(dir, 'home', '.gemini', 'config', 'hooks.json')
    const scriptDir = join(dir, 'userData', 'antigravity')
    let text: string | null = null
    const adapter = createAntigravityAdapter({
      prober: {
        resolveCommand: async () => BIN,
        stamp: async (b) => `${b}|100|1`,
        readVersion: async () => '1.7.0',
        runHelp: async () => TOP,
        store: {
          read: async () => text,
          write: async (t) => {
            text = t
          }
        }
      },
      resolveCommand: async () => BIN,
      hooks: {
        hooksFile,
        scriptDir,
        markerFile: join(scriptDir, 'hook-group.json'),
        endpoint: () => '/ud/hook-endpoint',
        platform: PLATFORM
      },
      log: () => {}
    })
    await adapter.start({
      emit: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} }
    } as unknown as AdapterContext)
    const launched = await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    const manifest = await adapter.probe()
    await adapter.dispose()
    expect(manifest.withinTestedRange).toBe(false)
    expect(manifest.answersApprovals).toBe(true)
    if (process.platform !== 'win32') {
      expect(Object.keys(JSON.parse(readFileSync(hooksFile, 'utf8')))).toContain('harnu')
      expect(launched.spec.env).toMatchObject({ HARNU_ANTIGRAVITY_ENDPOINT: '/ud/hook-endpoint' })
    }
  })
})

// T545 E8: the launch hands over Harnu's environment doc; the adapter holds it in memory until that
// row's first `SessionStart`, and the bridge replies with it as one system message.
describe("Harnu's environment doc (T545 E8)", () => {
  const DOC = 'DOC-MARKER-5f2e: the environment doc'
  let dirs: string[] = []
  afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
    dirs = []
  })

  async function started(
    group: 'installed' | 'disabled' = 'installed',
    endpoint: string | null = '/ud/hook-endpoint'
  ): Promise<{
    adapter: ReturnType<typeof createAntigravityAdapter>
    hooks: HookSource
    logs: string[]
    /** The rows the adapter said started without the doc. */
    missed: () => string[]
  }> {
    const dir = mkdtempSync(join(realTmpdir(), 'harnu-agy-doc-'))
    dirs.push(dir)
    const scriptDir = join(dir, 'userData', 'antigravity')
    const hooksFile = join(dir, 'home', '.gemini', 'config', 'hooks.json')
    if (group === 'disabled') {
      mkdirSync(join(hooksFile, '..'), { recursive: true })
      writeFileSync(
        hooksFile,
        JSON.stringify({
          harnu: { ...harnuHookGroup(join(scriptDir, 'harnu-hook.sh'), PLATFORM), enabled: false }
        })
      )
    }
    let text: string | null = null
    const logs: string[] = []
    const adapter = createAntigravityAdapter({
      prober: {
        resolveCommand: async () => BIN,
        stamp: async (b) => `${b}|100|1`,
        readVersion: async () => '1.5.30',
        runHelp: async () => TOP,
        store: {
          read: async () => text,
          write: async (t) => {
            text = t
          }
        }
      },
      hooks: {
        hooksFile,
        scriptDir,
        markerFile: join(scriptDir, 'hook-group.json'),
        endpoint: () => endpoint,
        platform: PLATFORM
      },
      log: (line) => logs.push(line)
    })
    const events: AdapterEvent[] = []
    await adapter.start({
      emit: (e: AdapterEvent) => events.push(e),
      log: { info: () => {}, warn: () => {}, error: () => {} }
    } as unknown as AdapterContext)
    const missed = (): string[] =>
      events.flatMap((e) =>
        e.type === 'session.metadata.updated' && e.metadata.environmentDoc === 'missed'
          ? [e.ref.harnuSessionId!]
          : []
      )
    return { adapter, hooks: adapter as unknown as HookSource, logs, missed }
  }

  const sessionStart = (harnuSessionId?: string): NormalizedHook => ({
    sessionId: ID,
    event: 'SessionStart',
    ...(harnuSessionId !== undefined ? { harnuSessionId } : {}),
    body: {}
  })
  const INJECT = `{"injectSteps":[{"systemMessage":{"systemMessage":"${DOC}"}}]}`
  const launch = (
    a: ReturnType<typeof createAntigravityAdapter>,
    row: string,
    instructions = DOC
  ): Promise<unknown> => a.launch({ harnuSessionId: row, cwd: '/w', instructions })

  it('declares that it appends instructions while the group is installed', async () => {
    const { adapter } = await started()
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS.instructionInjection).toBe('append')
    expect((await adapter.probe()).instructionInjection).toBe('append')
  })

  it("answers a row's first SessionStart with the doc, and only the first", async () => {
    const { adapter, hooks } = await started()
    const r = await launch(adapter, 'row-1')
    expect(JSON.stringify(r)).not.toContain('DOC-MARKER')
    expect(hooks.replyTo!(sessionStart('row-1'))).toBe(INJECT)
    expect(hooks.replyTo!(sessionStart('row-1'))).toBeNull()
  })

  it('answers nothing to another event, another row or no row, and keeps the doc', async () => {
    const { adapter, hooks } = await started()
    await launch(adapter, 'row-1')
    expect(hooks.replyTo!({ ...sessionStart('row-1'), event: 'PreInvocation' })).toBeNull()
    expect(hooks.replyTo!(sessionStart('row-2'))).toBeNull()
    expect(hooks.replyTo!(sessionStart())).toBeNull()
    expect(hooks.replyTo!(sessionStart('row-1'))).toBe(INJECT)
  })

  it('a launch with no instructions, and a resume, hold nothing', async () => {
    const { adapter, hooks } = await started()
    await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    await adapter.resume!({ harnuSessionId: 'row-2', cwd: '/w', nativeId: ID, instructions: DOC })
    expect(hooks.replyTo!(sessionStart('row-1'))).toBeNull()
    expect(hooks.replyTo!(sessionStart('row-2'))).toBeNull()
  })

  it('a row launched again without it (the toggle turned off) holds nothing from before', async () => {
    const { adapter, hooks } = await started()
    await launch(adapter, 'row-1')
    await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    expect(hooks.replyTo!(sessionStart('row-1'))).toBeNull()
  })

  it('with the group switched off: says it injects nothing, and holds nothing', async () => {
    const { adapter, hooks } = await started('disabled')
    await launch(adapter, 'row-1')
    expect((await adapter.probe()).instructionInjection).toBe('none')
    expect(hooks.replyTo!(sessionStart('row-1'))).toBeNull()
  })

  it('the group switched back on: the next probe says so, and the next launch holds the doc', async () => {
    const { adapter, hooks } = await started('disabled')
    expect((await adapter.probe()).instructionInjection).toBe('none')
    const hooksFile = join(dirs.at(-1)!, 'home', '.gemini', 'config', 'hooks.json')
    const script = join(dirs.at(-1)!, 'userData', 'antigravity', 'harnu-hook.sh')
    writeFileSync(hooksFile, JSON.stringify({ harnu: harnuHookGroup(script, PLATFORM) }))
    // Asked before the launch, with nothing launched since the switch.
    expect((await adapter.probe()).instructionInjection).toBe('append')
    await launch(adapter, 'row-1')
    expect(hooks.replyTo!(sessionStart('row-1'))).toBe(INJECT)
  })

  it('an unreadable gate closes approvals, not the doc', async () => {
    const { adapter, hooks } = await started()
    hooks.normalizeHook!('PreToolUse', { harnuRow: 'row-1', event: {} })
    const m = await adapter.probe()
    expect([m.answersApprovals, m.instructionInjection]).toEqual([false, 'append'])
  })

  it('holds 32 rows: the 33rd drops the oldest, and says so without the text', async () => {
    const { adapter, hooks, logs, missed } = await started()
    for (let i = 1; i <= 33; i++) await launch(adapter, `r${i}`)
    expect(missed()).toEqual(['r1'])
    expect(logs).toContain('[antigravity] environment doc dropped for r1: 32 waiting')
    expect(hooks.replyTo!(sessionStart('r1'))).toBeNull()
    expect(hooks.replyTo!(sessionStart('r2'))).toBe(INJECT)
    expect(hooks.replyTo!(sessionStart('r33'))).toBe(INJECT)
    expect(logs.join('\n')).not.toContain('DOC-MARKER')
  })

  it('a launch that gets the doc to hold, or asks for none, is not said to miss it', async () => {
    const { adapter, hooks, missed } = await started()
    await launch(adapter, 'row-1')
    await adapter.launch({ harnuSessionId: 'row-2', cwd: '/w' })
    await adapter.resume!({ harnuSessionId: 'row-3', cwd: '/w', nativeId: ID, instructions: DOC })
    hooks.replyTo!(sessionStart('row-1'))
    expect(missed()).toEqual([])
  })

  it('with the bridge not listening, the doc cannot arrive: the session is said to miss it', async () => {
    const { adapter, hooks, missed } = await started('installed', null)
    await launch(adapter, 'row-1')
    expect(missed()).toEqual(['row-1'])
    expect(hooks.replyTo!(sessionStart('row-1'))).toBeNull()
  })

  it('with the group switched off at launch, the offered doc is said to be missed', async () => {
    const { adapter, missed } = await started('disabled')
    await launch(adapter, 'row-1')
    expect(missed()).toEqual(['row-1'])
  })

  it('told the doc was withheld from this launch, says the session misses it', async () => {
    const { adapter, missed } = await started('disabled')
    await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w', instructionsWithheld: true })
    expect(missed()).toEqual(['row-1'])
  })

  it('a row released before its first prompt drops the doc', async () => {
    const { adapter, hooks } = await started()
    await launch(adapter, 'row-1')
    await adapter.release({ harnuSessionId: 'row-1' })
    expect(hooks.replyTo!(sessionStart('row-1'))).toBeNull()
  })

  it('logs the length it answered with, never the text, and claims no delivery', async () => {
    const { adapter, hooks, logs } = await started()
    await launch(adapter, 'row-1')
    hooks.replyTo!(sessionStart('row-1'))
    expect(logs).toContain(`[antigravity] environment doc answered to row-1 (${DOC.length} chars)`)
    expect(logs.join('\n')).not.toMatch(/sent|delivered/i)
    expect(logs.join('\n')).not.toContain('DOC-MARKER')
  })
})
