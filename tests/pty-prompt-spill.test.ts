/**
 * Where an oversized `--append-system-prompt` is spilled (spawn → exit → next boot).
 *
 * Claude Code lists the directory ABOVE the prompt file's own before its first paint. Under the
 * OS temp directory that listing is as slow as the machine's temp directory is crowded (6 s and
 * more with 1.7 million entries), so the file lives under Harnu's userData instead. Nothing but
 * Harnu clears userData, so a boot sweep removes what a crash left behind.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  spawns: [] as Array<{ args: string[]; exit: (e: { exitCode: number }) => void }>,
  userDataDir: '',
  prompt: ''
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('node-pty', () => ({
  spawn: (_command: string, args: string[]): unknown => {
    const spawned = { args: [...args], exit: (_e: { exitCode: number }): void => {} }
    h.spawns.push(spawned)
    return {
      pid: 4242,
      onData: (): void => {},
      onExit: (cb: (e: { exitCode: number }) => void): void => {
        spawned.exit = cb
      },
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {}
    }
  }
}))
vi.mock('../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude'
}))
vi.mock('../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudeBootArgs: async (
    _cwd: string | undefined,
    base: string[]
  ): Promise<{ args: string[]; env: Record<string, string> }> => ({
    args: [...base, '--append-system-prompt', h.prompt],
    env: {}
  }),
  getResolvedConfig: async (): Promise<Record<string, unknown>> => ({})
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getUserProjectAutoOrganize: async (): Promise<boolean> => false,
  getUserProjectOrchestratorDefault: async (): Promise<boolean> => false
}))
vi.mock('../src/main/orchestrator-guard', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isArmed: async (): Promise<boolean> => false,
  arm: async (): Promise<void> => {},
  shouldArmAtSpawn: (): boolean => false
}))
vi.mock('../src/main/extensions/extensions-loader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveModeContract: async (): Promise<string> => ''
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))

let root = ''
let cwd = ''
let pty: typeof import('../src/main/pty')
/** What `os.tmpdir()` reads: `TMPDIR`, and on Windows `TEMP` then `TMP`. */
const TMP_VARS = ['TMPDIR', 'TEMP', 'TMP'] as const
const savedTmp = TMP_VARS.map((name) => [name, process.env[name]] as const)

beforeAll(async () => {
  root = mkRealTmp('harnu-spill-')
  h.userDataDir = path.join(root, 'userData')
  cwd = path.join(root, 'project')
  // A temp directory BESIDE userData: the fixture itself lives in the real one, so without this
  // "not under os.tmpdir()" could never hold.
  const tmp = path.join(root, 'tmp')
  for (const dir of [h.userDataDir, cwd, tmp]) mkdirSync(dir)
  for (const name of TMP_VARS) process.env[name] = tmp
  h.prompt = 'x'.repeat(100 * 1024)
  pty = await import('../src/main/pty')
  pty.registerPtyHandlers(() => null)
})

afterAll(() => {
  for (const [name, value] of savedTmp) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  rmSync(root, { recursive: true, force: true })
})

/** Start a session with an oversized prompt; its spilled file and the way to end it. */
async function start(): Promise<{ file: string; exit: () => void }> {
  await h.handlers.get('pty:create')!({}, { cwd, cols: 100, rows: 30, kind: 'claude-new' })
  const spawned = h.spawns[h.spawns.length - 1]
  const at = spawned.args.indexOf('--append-system-prompt-file')
  expect(at).toBeGreaterThanOrEqual(0)
  return { file: spawned.args[at + 1], exit: () => spawned.exit({ exitCode: 0 }) }
}

const isInside = (parent: string, file: string): boolean =>
  !path.relative(parent, file).startsWith('..')

describe('the spilled system prompt', () => {
  it('is written under userData, never under the OS temp directory', async () => {
    const { file, exit } = await start()
    expect(isInside(h.userDataDir, file), file).toBe(true)
    expect(isInside(os.tmpdir(), file), file).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe(h.prompt)
    exit()
  })

  it.skipIf(process.platform === 'win32')('is private to the user', async () => {
    const { file, exit } = await start()
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700)
    exit()
  })

  it('is removed when its session exits', async () => {
    const { file, exit } = await start()
    expect(existsSync(file)).toBe(true)
    exit()
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
  })
})

describe('sweepSpilledPromptFiles', () => {
  it('removes what a crash left and keeps the file of a live session', async () => {
    const { file, exit } = await start()
    const stale = path.join(path.dirname(file), 'dead-append-system-prompt.md')
    writeFileSync(stale, 'left by a crash')
    pty.sweepSpilledPromptFiles()
    expect(existsSync(stale)).toBe(false)
    expect(existsSync(file)).toBe(true)
    exit()
  })

  it('does not reach the prompts of an instance with another userData', async () => {
    const { file, exit } = await start()
    const mine = h.userDataDir
    h.userDataDir = path.join(root, 'second-instance')
    try {
      pty.sweepSpilledPromptFiles() // nothing there yet: not an error
      expect(existsSync(file)).toBe(true)
    } finally {
      h.userDataDir = mine
      exit()
    }
  })
})
