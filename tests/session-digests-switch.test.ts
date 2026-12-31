/**
 * The per-folder switch of the session digests (O2, O4), and the default a folder with no value of
 * its own follows (capture gaps S-6): who each covers, what it says, and what turning the default
 * off erases. Invented transcripts, real git repositories, the real switch and the real index.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  renameSync,
  symlinkSync
} from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

const userData = vi.hoisted(() => ({ dir: '' }))
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      handlers.set(channel, fn)
    }
  }
}))
// The known folders are the pinned ones here; this machine's own session index is not read.
vi.mock('../src/main/claude-reader', async (original) => ({
  ...(await original<object>()),
  scanFolders: async () => []
}))

import {
  captureByDefault,
  digestRefusal,
  sessionDigestSetting,
  sessionDigestsStamp,
  setCaptureByDefault,
  setSessionDigests,
  SESSION_DIGESTS_FILE
} from '../src/main/session-digests'
import { removeUserProject, setUserProjectHandoffInjection } from '../src/main/user-projects'
import {
  readCaptureDefault,
  readSessionDigests,
  registerMemoryReadHandlers,
  writeCaptureDefault,
  writeSessionDigests
} from '../src/main/memory-ipc'
import {
  createPromptIndex,
  setPromptIndex,
  type PromptIndex,
  type PromptIndexDeps,
  type PromptSession
} from '../src/main/mcp/prompt-index'
import {
  createDigestEngine,
  LONG_IDLE_MS,
  type DigestEngineDeps
} from '../src/main/mcp/digest-engine'
import { createCommandLog } from '../src/main/mcp/command-log'
import { clearGitProbeCache } from '../src/main/git-probe'
import { emptyFacts } from '../src/main/mcp/digest-transcript'
import { buildMemoryWrite, memoryDirFor } from '../src/main/mcp/memory-core'
import { createHandoffWriter } from '../src/main/memory-handoff'
import { deriveTranscriptTruth } from '../src/main/transcript-truth'
import type { HookTaskEvent } from '../src/main/detect/task-state-hub'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const T0 = Date.parse('2026-12-23T12:00:00.000Z')
const before = '2026-12-23T11:00:00.000Z'
const after = '2026-12-23T13:00:00.000Z'

let tmp: string
let repo: string
let worktree: string

const enabled = async (folder: string, owner?: string): Promise<boolean> =>
  (await sessionDigestSetting(folder, owner)).enabled

beforeEach(() => {
  tmp = mkRealTmp('digest-switch-')
  userData.dir = join(tmp, 'userData')
  repo = join(tmp, 'example-web')
  worktree = join(repo, '.claude', 'worktrees', 'card-one')
  mkdirSync(worktree, { recursive: true })
})

afterEach(() => rmSync(tmp, { recursive: true, force: true }))

describe('the session digest switch', () => {
  it('is on until a folder says otherwise', async () => {
    await expect(enabled(repo)).resolves.toBe(true)
    await expect(enabled(worktree)).resolves.toBe(true)
  })

  it('is stored on the folder, and a worktree inherits its repo until it has its own', async () => {
    await setSessionDigests(repo, false)
    await expect(enabled(repo)).resolves.toBe(false)
    await expect(enabled(worktree)).resolves.toBe(false)

    await setSessionDigests(worktree, true)
    await expect(enabled(worktree)).resolves.toBe(true)
    await expect(enabled(repo)).resolves.toBe(false)
  })

  it('holds in a subfolder of the checkout, the nearest value winning', async () => {
    const deep = join(repo, 'src', 'lib')
    mkdirSync(join(repo, '.git'))
    mkdirSync(deep, { recursive: true })
    await setSessionDigests(repo, false)
    await expect(enabled(deep)).resolves.toBe(false)
    await setSessionDigests(join(repo, 'src'), true)
    await expect(enabled(deep)).resolves.toBe(true)
  })

  it('follows the main checkout for a worktree kept beside the repository', async () => {
    const main = join(tmp, 'api')
    const beside = join(tmp, 'api-worktrees', 'two')
    mkdirSync(main)
    const git = (...args: string[]): void => {
      execFileSync('git', ['-C', main, ...args], { stdio: 'ignore' })
    }
    git('init', '-q', '-b', 'main')
    git(
      '-c',
      'user.name=Dev',
      '-c',
      'user.email=dev@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'chore: start'
    )
    git('worktree', 'add', '-q', '-b', 'two', beside)

    await setSessionDigests(main, false)
    await expect(enabled(beside)).resolves.toBe(false)
  })

  // Cleanup removes a worktree and Harnu drops its sidebar record; the answer must not go with it.
  it('stays off for a removed worktree whose sidebar record is gone', async () => {
    await setUserProjectHandoffInjection(worktree, true) // the worktree has a sidebar record
    await setSessionDigests(worktree, false)
    rmSync(worktree, { recursive: true })
    await removeUserProject(worktree)
    await expect(enabled(worktree, repo)).resolves.toBe(false)
    await expect(enabled(repo)).resolves.toBe(true)
  })

  it('gives a removed folder with no value of its own its owning repository value', async () => {
    const gone = join(tmp, 'example-web-worktrees', 'three')
    await setSessionDigests(repo, false)
    await expect(enabled(gone, repo)).resolves.toBe(false)
  })

  // A session started below the root of a worktree that is gone: the worktree's own value holds.
  it('keeps the value of a removed worktree for a session started below it', async () => {
    const gone = join(tmp, 'example-web-worktrees', 'three')
    mkdirSync(join(gone, 'src', 'lib'), { recursive: true })
    await setSessionDigests(gone, false)
    rmSync(gone, { recursive: true })
    await expect(enabled(join(gone, 'src', 'lib'), repo)).resolves.toBe(false)
    // Without the owning repository too: the handoff asks that way.
    await expect(enabled(join(gone, 'src', 'lib'))).resolves.toBe(false)
  })

  it('takes nothing from above a removed worktree but the owning repository', async () => {
    const gone = join(tmp, 'example-web-worktrees', 'four')
    mkdirSync(join(tmp, 'example-web-worktrees'), { recursive: true })
    await setSessionDigests(tmp, false) // the folder the repository sits in
    await setSessionDigests(repo, true)
    await expect(enabled(gone, repo)).resolves.toBe(true)
    await expect(enabled(join(gone, 'src'), repo)).resolves.toBe(true)
    // Also when that folder is itself a checkout around the repository.
    mkdirSync(join(tmp, '.git'))
    await expect(enabled(gone, repo)).resolves.toBe(true)
  })

  it('keeps the value above a removed folder that is inside the owning repository', async () => {
    mkdirSync(join(repo, '.git'))
    mkdirSync(join(repo, 'src'))
    await setSessionDigests(join(repo, 'src'), false)
    await expect(enabled(join(repo, 'src', 'gone'), repo)).resolves.toBe(false)
  })

  it('refuses a session by the folder switch, then by when it was turned back on', async () => {
    const source = { folder: repo, lastAt: before }
    await expect(digestRefusal(source)).resolves.toBeNull()

    await setSessionDigests(repo, false, T0 - 1_000)
    await expect(digestRefusal(source)).resolves.toBe('off')

    await setSessionDigests(repo, true, T0)
    await expect(digestRefusal(source)).resolves.toBe('before-on')
    await expect(digestRefusal({ folder: worktree, lastAt: before })).resolves.toBe('before-on')
    await expect(digestRefusal({ folder: repo, lastAt: null })).resolves.toBe('before-on')
    await expect(digestRefusal({ folder: repo, lastAt: after })).resolves.toBeNull()

    // Turning on what is already on moves nothing.
    await setSessionDigests(repo, true, T0 + 7_200_000)
    await expect(digestRefusal({ folder: repo, lastAt: after })).resolves.toBeNull()
  })

  it('records the moment for a worktree turned on under a repository that is off', async () => {
    await setSessionDigests(repo, false)
    await setSessionDigests(worktree, true, T0)
    await expect(digestRefusal({ folder: worktree, lastAt: before })).resolves.toBe('before-on')
    await expect(digestRefusal({ folder: worktree, lastAt: after })).resolves.toBeNull()
  })

  it('does not read a broken file as on', async () => {
    mkdirSync(userData.dir, { recursive: true })
    writeFileSync(join(userData.dir, SESSION_DIGESTS_FILE), '{ not json')
    await expect(sessionDigestSetting(repo)).rejects.toThrow()
    await expect(setSessionDigests(repo, true)).rejects.toThrow()
  })
})

describe('the switch over IPC', () => {
  it('reads and writes a folder Harnu knows, and refuses one it does not', async () => {
    const stranger = join(tmp, 'stranger')
    const refused = { ok: false, code: 'outside-roots' }
    await expect(readSessionDigests(stranger)).resolves.toEqual(refused)
    await expect(writeSessionDigests(stranger, false)).resolves.toEqual(refused)
    await expect(enabled(stranger)).resolves.toBe(true)

    await setUserProjectHandoffInjection(repo, true) // pins the folder
    await expect(writeSessionDigests(repo, 'no' as unknown as boolean)).resolves.toEqual({
      ok: false,
      code: 'invalid-path'
    })
    await expect(readSessionDigests(repo)).resolves.toEqual({ ok: true, enabled: true })
    await expect(writeSessionDigests(repo, false)).resolves.toEqual({ ok: true, enabled: false })
    await expect(readSessionDigests(repo)).resolves.toEqual({ ok: true, enabled: false })
  })
})

// ---- The default (capture gaps S-6) -------------------------------------------------

const git = (cwd: string, ...args: string[]): void => {
  execFileSync(
    'git',
    [
      '-C',
      cwd,
      '-c',
      'user.name=Dev',
      '-c',
      'user.email=dev@example.test',
      '-c',
      'commit.gpgsign=false',
      ...args
    ],
    { stdio: 'ignore' }
  )
}

function makeRepo(name: string): string {
  const dir = join(tmp, name)
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'chore: start')
  return dir
}

/** A worktree of `main`: under `.claude/worktrees`, or beside the repository. */
function addWorktree(main: string, name: string, beside = false): string {
  const dir = beside ? join(tmp, `${name}-beside`) : join(main, '.claude', 'worktrees', name)
  git(main, 'worktree', 'add', '-q', '-b', name, dir)
  return dir
}

const at = (minute: number): string => new Date(T0 + minute * 60_000).toISOString()

let listed: PromptSession[]
let indexes: PromptIndex[]
let counter = 0

const indexDir = (): string => join(userData.dir, 'prompt-index')
const logDir = (): string => join(userData.dir, 'command-log')

function newIndex(over: Partial<PromptIndexDeps> = {}): PromptIndex {
  const index = createPromptIndex({
    dir: indexDir,
    sessions: async () => listed,
    refusal: digestRefusal,
    switchStamp: sessionDigestsStamp,
    captureByDefault,
    now: () => T0 + 86_400_000,
    ...over
  })
  indexes.push(index)
  return index
}

/** One typed prompt, the reply to it, and one command with what it printed, each naming `word`. */
function exchange(word: string, minute: number, cwd: string): object[] {
  const n = ++counter
  return [
    {
      uuid: `u-${n}`,
      type: 'user',
      timestamp: at(minute),
      cwd,
      message: { role: 'user', content: `${word} typed` },
      origin: { kind: 'human' },
      turnOrigin: 'human'
    },
    {
      uuid: `a-${n}`,
      type: 'assistant',
      timestamp: at(minute),
      cwd,
      message: {
        id: `msg_${n}`,
        role: 'assistant',
        content: [
          { type: 'text', text: `${word} replied` },
          { type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: { command: `echo ${word}` } }
        ]
      }
    },
    {
      uuid: `r-${n}`,
      type: 'user',
      timestamp: at(minute),
      cwd,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: `${word} printed` }]
      },
      toolUseResult: { stdout: `${word} printed`, stderr: '', interrupted: false }
    }
  ]
}

function session(
  folder: string,
  word: string,
  opts: { minute?: number; cwd?: string; id?: string } = {}
): PromptSession {
  const n = ++counter
  const sessionId = opts.id ?? `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
  const transcriptPath = join(tmp, 'projects', `slug-${n}`, `${sessionId}.jsonl`)
  mkdirSync(join(tmp, 'projects', `slug-${n}`), { recursive: true })
  const lines = exchange(word, opts.minute ?? 1, opts.cwd ?? folder)
  writeFileSync(transcriptPath, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  const out = { sessionId, transcriptPath, folder }
  listed.push(out)
  return out
}

/** A transcript Claude Code removed: what was kept of it is all there is. */
function remove(...gone: PromptSession[]): void {
  for (const s of gone) rmSync(s.transcriptPath)
  listed = listed.filter((s) => !gone.includes(s))
}

/** Every byte kept: the typed prompts and the replies, and the command log with its cursors. */
function kept(dir?: string): string {
  return (dir ? [dir] : [indexDir(), logDir()])
    .flatMap((at) => (existsSync(at) ? readdirSync(at).map((name) => join(at, name)) : []))
    .map((file) => (file.endsWith('.lock') ? '' : readFileSync(file, 'utf8')))
    .join('')
}

/** What is kept of one exchange: where each of its three texts is. */
const holds = (word: string): [boolean, boolean, boolean] => [
  kept(indexDir()).includes(`${word} typed`),
  kept(indexDir()).includes(`${word} replied`),
  kept(logDir()).includes(`${word} printed`)
]
const ALL = [true, true, true]
const NONE = [false, false, false]

function useIndexes(): void {
  beforeEach(() => {
    listed = []
    indexes = []
    mkdirSync(userData.dir, { recursive: true })
  })
  afterEach(async () => {
    for (const each of indexes) {
      each.close()
      await each.settled()
    }
    setPromptIndex(null)
  })
}

const stored = (): { version: number; folders: Record<string, unknown>; since?: string } =>
  JSON.parse(readFileSync(join(userData.dir, SESSION_DIGESTS_FILE), 'utf8'))

describe('the default for a folder with no value of its own', () => {
  it('is on until turned off', async () => {
    await expect(captureByDefault()).resolves.toBe(true)
    await setCaptureByDefault(false)
    await expect(captureByDefault()).resolves.toBe(false)
    await expect(enabled(repo)).resolves.toBe(false)
    await expect(enabled(worktree)).resolves.toBe(false)
  })

  it('gives way to a folder value, which survives it in both directions', async () => {
    const other = join(tmp, 'portal')
    mkdirSync(other)
    await setSessionDigests(repo, true)
    await setSessionDigests(other, false)
    for (const on of [false, true, false]) {
      await setCaptureByDefault(on)
      await expect(enabled(repo)).resolves.toBe(true)
      await expect(enabled(worktree)).resolves.toBe(true)
      await expect(enabled(other)).resolves.toBe(false)
    }
  })

  // An older Harnu reads version 1 only and writes nothing over anything else.
  it('is a version 2 file while off and version 1 again when on', async () => {
    await setSessionDigests(repo, false)
    await setCaptureByDefault(false)
    expect(stored().version).toBe(2)
    await setSessionDigests(worktree, true)
    expect(stored().version).toBe(2)
    await setCaptureByDefault(true)
    expect(stored().version).toBe(1)
    await expect(enabled(repo)).resolves.toBe(false)
    await expect(enabled(worktree)).resolves.toBe(true)
  })

  it('records when it went back on, for the folders that follow it only', async () => {
    const own = join(tmp, 'portal')
    mkdirSync(own)
    await setSessionDigests(own, true)
    await setCaptureByDefault(false, T0 - 1_000)
    await setCaptureByDefault(true, T0)
    await expect(digestRefusal({ folder: repo, lastAt: before })).resolves.toBe('before-on')
    await expect(digestRefusal({ folder: repo, lastAt: null })).resolves.toBe('before-on')
    await expect(digestRefusal({ folder: repo, lastAt: after })).resolves.toBeNull()
    await expect(digestRefusal({ folder: own, lastAt: before })).resolves.toBeNull()
    // Turning on what is already on moves nothing, and neither does a folder switch after it.
    await setCaptureByDefault(true, T0 + 7_200_000)
    await setSessionDigests(repo, true, T0 + 7_200_000)
    await expect(digestRefusal({ folder: repo, lastAt: after })).resolves.toBeNull()
    await expect(digestRefusal({ folder: repo, lastAt: before })).resolves.toBe('before-on')
  })

  it('records the moment for a folder turned on while it is off', async () => {
    await setCaptureByDefault(false)
    await setSessionDigests(repo, true, T0)
    await expect(digestRefusal({ folder: repo, lastAt: before })).resolves.toBe('before-on')
    await expect(digestRefusal({ folder: repo, lastAt: after })).resolves.toBeNull()
    await expect(digestRefusal({ folder: worktree, lastAt: after })).resolves.toBeNull()
  })

  it('is never read from a file that cannot be, nor written over it', async () => {
    mkdirSync(userData.dir, { recursive: true })
    const file = join(userData.dir, SESSION_DIGESTS_FILE)
    for (const text of ['{ not json', '{"version":3,"folders":{}}']) {
      writeFileSync(file, text)
      await expect(captureByDefault()).rejects.toThrow()
      await expect(sessionDigestSetting(repo)).rejects.toThrow()
      await expect(setCaptureByDefault(false)).rejects.toThrow()
      expect(readFileSync(file, 'utf8')).toBe(text)
    }
  })
})

describe('the default over IPC', () => {
  useIndexes()

  it('is read and written, and the folder menu shows what holds', async () => {
    setPromptIndex(newIndex())
    await setUserProjectHandoffInjection(repo, true) // pins the folder
    await expect(readCaptureDefault()).resolves.toEqual({ ok: true, enabled: true })
    await expect(writeCaptureDefault(false)).resolves.toEqual({ ok: true, enabled: false })
    await expect(readCaptureDefault()).resolves.toEqual({ ok: true, enabled: false })
    await expect(readSessionDigests(repo)).resolves.toEqual({ ok: true, enabled: false })
    await expect(writeSessionDigests(repo, true)).resolves.toEqual({ ok: true, enabled: true })
    await expect(writeCaptureDefault(true)).resolves.toEqual({ ok: true, enabled: true })
    await expect(writeCaptureDefault('no' as unknown as boolean)).resolves.toEqual({
      ok: false,
      code: 'save-failed'
    })
    await expect(captureByDefault()).resolves.toBe(true)
  })

  it('says it is erasing while it is, and then how it ended', async () => {
    let done!: () => void
    const erased = new Promise<void>((resolve) => (done = resolve))
    setPromptIndex({ ...newIndex(), eraseRefused: () => erased })
    const set = writeCaptureDefault(false)
    await vi.waitFor(async () => expect(await captureByDefault()).toBe(false))
    await expect(readCaptureDefault()).resolves.toEqual({
      ok: true,
      enabled: false,
      erasing: true
    })
    const waited = readCaptureDefault(true)
    let answered = false
    void waited.then(() => (answered = true))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(answered).toBe(false)
    done()
    await expect(set).resolves.toEqual({ ok: true, enabled: false })
    await expect(waited).resolves.toEqual({ ok: true, enabled: false })
  })

  it('answers that the file cannot be read, and erases nothing', async () => {
    const index = newIndex()
    setPromptIndex(index)
    session(makeRepo('portal'), 'walrus')
    await index.refresh()
    const file = join(userData.dir, SESSION_DIGESTS_FILE)
    writeFileSync(file, '{ not json')
    const unreadable = { ok: false, code: 'switch-unreadable', file }
    await expect(readCaptureDefault()).resolves.toEqual(unreadable)
    await expect(writeCaptureDefault(false)).resolves.toEqual(unreadable)
    await expect(index.eraseRefused()).rejects.toThrow()
    await newIndex().refresh()
    expect(holds('walrus')).toEqual(ALL)
  })

  it('says that text is left when a file cannot be erased, and erases it on the next press', async () => {
    const index = newIndex()
    setPromptIndex(index)
    const one = makeRepo('portal')
    const two = makeRepo('api-gateway')
    session(one, 'walrus')
    session(two, 'narwhal')
    await index.refresh()
    // One repository's index is a folder for a while: it can be neither read nor written.
    const name = readdirSync(indexDir()).find((n) =>
      readFileSync(join(indexDir(), n), 'utf8').includes('walrus')
    )!
    const text = readFileSync(join(indexDir(), name), 'utf8')
    rmSync(join(indexDir(), name))
    mkdirSync(join(indexDir(), name))
    await expect(writeCaptureDefault(false)).resolves.toEqual({ ok: false, code: 'erase-failed' })
    await expect(captureByDefault()).resolves.toBe(false)
    expect(kept(logDir())).not.toContain('walrus printed')
    expect(kept(logDir())).not.toContain('narwhal printed')
    rmSync(join(indexDir(), name), { recursive: true })
    writeFileSync(join(indexDir(), name), text)
    await expect(writeCaptureDefault(false)).resolves.toEqual({ ok: true, enabled: false })
    expect(holds('walrus')).toEqual(NONE)
    expect(holds('narwhal')).toEqual(NONE)
  })
})

describe('the default turned off', () => {
  useIndexes()

  it('default off captures nothing', async () => {
    const on = makeRepo('api-gateway')
    const off = makeRepo('portal')
    await setSessionDigests(on, true)
    const index = newIndex()
    setPromptIndex(index)
    session(on, 'ibex')
    session(off, 'walrus')
    const goneOn = session(on, 'okapi')
    const goneOff = session(off, 'puffin')
    await index.refresh()
    remove(goneOn, goneOff)
    await index.refresh()
    for (const word of ['ibex', 'walrus', 'okapi', 'puffin']) expect(holds(word)).toEqual(ALL)

    await expect(writeCaptureDefault(false)).resolves.toEqual({ ok: true, enabled: false })
    expect(holds('walrus')).toEqual(NONE)
    expect(holds('puffin')).toEqual(NONE)
    expect(holds('ibex')).toEqual(ALL)
    expect(holds('okapi')).toEqual(ALL)

    // Nothing new is taken in of a folder not turned on, by a build or for a digest.
    session(off, 'marmot', { minute: 20 })
    session(on, 'tapir', { minute: 20 })
    await index.refresh()
    await newIndex().refresh()
    expect(holds('marmot')).toEqual(NONE)
    expect(holds('tapir')).toEqual(ALL)
    await expect(digestRefusal({ folder: off, lastAt: at(30) })).resolves.toBe('off')
    await expect(digestRefusal({ folder: on, lastAt: at(30) })).resolves.toBeNull()
    expect(await index.search(off, 'marmot')).not.toHaveProperty('prompts')
    expect(await index.search(off, 'marmot')).not.toHaveProperty('commands')

    // Turned on: only the sessions active after.
    await setSessionDigests(off, true, Date.parse(at(40)))
    session(off, 'lemur', { minute: 50 })
    await index.refresh()
    expect(holds('lemur')).toEqual(ALL)
    expect(holds('marmot')).toEqual(NONE)
    expect(holds('walrus')).toEqual(NONE)
  })

  // The test that matters most.
  it('takes nothing from a folder that is on, by itself or by its main checkout', async () => {
    const main = makeRepo('example-api')
    const inner = addWorktree(main, 'card-two')
    const beside = addWorktree(main, 'card-three', true)
    const innerGone = addWorktree(main, 'card-four')
    const besideGone = addWorktree(main, 'card-five', true)
    mkdirSync(join(main, 'src'))
    const bare = makeRepo('portal')
    const own = addWorktree(bare, 'card-six')
    await setSessionDigests(main, true)
    await setSessionDigests(own, true)
    const on: [string, string, string?][] = [
      ['ibex', main],
      ['okapi', inner],
      ['tapir', beside],
      ['lemur', innerGone],
      ['bison', besideGone],
      ['gecko', join(main, 'src')],
      ['civet', own],
      // A command run below a folder that is on is that folder's.
      ['dingo', main, join(main, 'src')]
    ]
    const made = on.map(([word, folder, cwd]) => session(folder, word, { cwd }))
    session(bare, 'walrus')
    const index = newIndex()
    await index.refresh()
    // Some keep their transcript, some are the only copy, two lose their worktree.
    remove(made[0]!, made[1]!, made[2]!, made[3]!, made[4]!, made[6]!)
    await index.refresh()
    rmSync(innerGone, { recursive: true })
    rmSync(besideGone, { recursive: true })
    git(main, 'worktree', 'prune')
    await index.refresh()
    for (const [word] of on) expect([word, holds(word)]).toEqual([word, ALL])

    await setCaptureByDefault(false)
    await newIndex().refresh()
    for (const [word] of on) expect([word, holds(word)]).toEqual([word, ALL])
    expect(holds('walrus')).toEqual(NONE)
  })

  it('keeps the rows of a folder that is gone from the disk while its own value or its main checkout is on', async () => {
    const volume = join(tmp, 'volume')
    mkdirSync(volume)
    const main = makeRepo('volume/example-api')
    const beside = addWorktree(main, 'card-eight', true)
    const bare = makeRepo('volume/portal')
    const own = addWorktree(bare, 'card-nine')
    await setSessionDigests(main, true)
    await setSessionDigests(own, true)
    const made = [session(main, 'ibex'), session(beside, 'okapi'), session(own, 'civet')]
    session(bare, 'walrus')
    const index = newIndex()
    await index.refresh()
    remove(...made)
    await index.refresh()
    // The disk that held the repositories is not mounted, and the worktree beside them is gone.
    renameSync(volume, `${volume}-unplugged`)
    rmSync(beside, { recursive: true, force: true })
    await setCaptureByDefault(false)
    await newIndex().eraseRefused()
    for (const word of ['ibex', 'okapi', 'civet']) expect([word, holds(word)]).toEqual([word, ALL])
    expect(holds('walrus')).toEqual(NONE)
  })

  // The erase answers for a folder when it writes, not when it first looked.
  it('takes nothing from a folder turned on while it runs', async () => {
    const late = makeRepo('portal')
    const other = makeRepo('api-gateway')
    const made = [session(late, 'walrus'), session(other, 'narwhal')]
    const index = newIndex()
    await index.refresh()
    remove(...made)
    await index.refresh()
    await setCaptureByDefault(false)
    let turned = false
    await newIndex({
      refusal: async (source) => {
        const answer = await digestRefusal(source)
        // Told no, then turned on: its session is active after the moment recorded.
        if (!turned && source.folder === late) {
          turned = true
          await setSessionDigests(late, true, T0 - 86_400_000)
        }
        return answer
      }
    }).eraseRefused()
    expect(turned).toBe(true)
    expect(holds('walrus')).toEqual(ALL)
    expect(holds('narwhal')).toEqual(NONE)
  })

  it('keeps no command run in another folder that is not turned on', async () => {
    const on = makeRepo('api-gateway')
    const other = makeRepo('portal')
    const plain = join(tmp, 'scratch')
    mkdirSync(plain)
    await setSessionDigests(on, true)
    session(on, 'ibex')
    session(on, 'walrus', { cwd: other })
    session(on, 'narwhal', { cwd: plain })
    // Its own worktree kept beside it is its own.
    session(on, 'okapi', { cwd: addWorktree(on, 'card-ten', true) })
    await newIndex().refresh()
    await setCaptureByDefault(false)
    await newIndex().eraseRefused()
    expect(holds('ibex')).toEqual(ALL)
    expect(holds('okapi')).toEqual(ALL)
    expect(kept(logDir())).not.toContain('walrus printed')
    expect(kept(logDir())).not.toContain('narwhal printed')
  })

  // Turned on after one session was refused and before the file is written.
  it('writes no refusal it was given before the folder was turned on', async () => {
    const late = makeRepo('portal')
    const made = [session(late, 'walrus'), session(late, 'lemur')]
    const index = newIndex()
    await index.refresh()
    remove(...made)
    await index.refresh()
    await setCaptureByDefault(false)
    let refused = false
    let turned = false
    await newIndex({
      refusal: async (source) => {
        const answer = await digestRefusal(source)
        refused ||= answer === 'off'
        return answer
      },
      pause: async () => {
        if (!refused || turned) return
        turned = true
        await setSessionDigests(late, true, T0 - 86_400_000)
      }
    }).eraseRefused()
    expect(turned).toBe(true)
    expect(holds('walrus')).toEqual(ALL)
    expect(holds('lemur')).toEqual(ALL)
  })

  it('takes no command of a folder turned on while the command log is being erased', async () => {
    const late = makeRepo('portal')
    session(late, 'walrus')
    await newIndex().refresh()
    await setCaptureByDefault(false)
    let turned = false
    const ask = (folder: string, ownerRepo: string, lastAt: string | null) =>
      digestRefusal({ folder, ownerRepo, lastAt })
    await createCommandLog({
      dir: logDir,
      refusal: ask,
      refusalOf: async (folder, ownerRepo, lastAt) => {
        const answer = await ask(folder, ownerRepo, lastAt)
        if (!turned) {
          turned = true
          await setSessionDigests(late, true, T0 - 86_400_000)
        }
        return answer
      },
      switchStamp: sessionDigestsStamp,
      locked: async (_hash, work) => work(),
      markOf: async (_path, offset) => String(offset),
      pause: async () => undefined,
      closed: () => false
    }).build(late, new Map())
    expect(turned).toBe(true)
    expect(kept(logDir())).toContain('walrus printed')
  })

  it('keeps what came from a folder that is on when the session is now listed in one that is not', async () => {
    const bare = makeRepo('portal')
    const on = addWorktree(bare, 'card-seven')
    await setSessionDigests(on, true)
    const first = session(on, 'ibex')
    const index = newIndex()
    await index.refresh()
    remove(first)
    session(bare, 'walrus', { id: first.sessionId })
    await setCaptureByDefault(false)
    await newIndex().refresh()
    expect(holds('ibex')).toEqual(ALL)
    expect(holds('walrus')).toEqual(NONE)
  })

  it('erases what cannot be told apart, and only while it is off', async () => {
    const off = makeRepo('portal')
    const index = newIndex()
    session(off, 'walrus')
    await index.refresh()
    const name = readdirSync(indexDir()).find((n) => n.endsWith('.kept.jsonl'))!
    const torn = join(indexDir(), `${name}.1.aside`)
    const head = JSON.stringify({ schema: 6, checkout: off })
    writeFileSync(torn, `${head}\n{"sessionId":"s","prompts":[{"text":"narwhal typed`)
    // Nothing refused: the file set aside stays as it is.
    await newIndex().refresh()
    expect(kept()).toContain('narwhal typed')
    await setCaptureByDefault(false)
    await newIndex().refresh()
    expect(kept()).not.toContain('narwhal typed')
  })

  it('leaves nothing of a build that began before it', async () => {
    const one = makeRepo('portal')
    const two = makeRepo('api-gateway')
    await setSessionDigests(two, true)
    session(one, 'walrus')
    session(two, 'ibex')
    let turned = false
    const slow = newIndex({
      refusal: async (source) => {
        // By now the first repository is written.
        if (!turned && source.folder === two) {
          turned = true
          await setCaptureByDefault(false)
        }
        return digestRefusal(source)
      }
    })
    await slow.refresh()
    expect(turned).toBe(true)
    expect(holds('walrus')).toEqual(NONE)
    expect(holds('ibex')).toEqual(ALL)
  })

  it('leaves nothing of a build another Harnu had running', async () => {
    const off = makeRepo('portal')
    session(off, 'walrus')
    let go!: () => void
    const gate = new Promise<void>((resolve) => (go = resolve))
    let reached!: () => void
    const paused = new Promise<void>((resolve) => (reached = resolve))
    let first = true
    const other = newIndex({
      refusal: async (source) => {
        const answer = await digestRefusal(source)
        // Held after it was told yes, so it writes after the erase.
        if (first && source.lastAt !== null) {
          first = false
          reached()
          await gate
        }
        return answer
      },
      pause: async () => undefined
    })
    const mine = newIndex()
    // Asked with a date, as a folder turned on again is.
    await setCaptureByDefault(false)
    await setCaptureByDefault(true, T0 - 86_400_000)
    const building = other.refresh()
    await paused
    await setCaptureByDefault(false)
    await mine.eraseRefused()
    go()
    await building
    expect(holds('walrus')).toEqual(NONE)
  })

  it('is finished at the next start when it was cut short', async () => {
    const off = makeRepo('portal')
    const index = newIndex()
    const gone = session(off, 'walrus')
    await index.refresh()
    remove(gone)
    // The file says off and the app ended before anything was erased.
    await setCaptureByDefault(false)
    await newIndex().refresh()
    expect(holds('walrus')).toEqual(NONE)
  })
})

describe('with the default off, what else asks the switch', () => {
  const NOW = Date.parse('2026-12-23T12:00:00.000Z')

  function engine(folderOf: (id: string) => string) {
    const facts = {
      ...emptyFacts(),
      userTurns: 3,
      firstAt: '2026-12-23T10:00:00.000Z',
      lastAt: before
    }
    const written: string[] = []
    const timers: Array<() => unknown> = []
    const deps: DigestEngineDeps = {
      resolveSession: async (id) => ({ transcriptPath: `/t/${id}.jsonl`, folder: folderOf(id) }),
      readFacts: async () => ({ facts, offset: 1 }),
      readTruth: async () => deriveTranscriptTruth([]),
      gatherGit: async () => ({ kind: 'no-git' }),
      writeDigest: async (_folder, _page, _entry, id) => {
        written.push(id)
        return { ok: true }
      },
      writeHandoff: async () => undefined,
      memoryCheckout: async (folder) => folder,
      captureRefusal: digestRefusal,
      now: () => NOW,
      setTimer: (fn, ms) => {
        if (ms === LONG_IDLE_MS) timers.push(fn)
        return timers.length
      },
      clearTimer: () => undefined
    }
    return { e: createDigestEngine(deps), written, timers }
  }

  const edge = (sessionId: string, event: string, taskState: string): HookTaskEvent =>
    ({ sessionId, event, taskState, ts: NOW, source: 'hook' }) as HookTaskEvent

  it('writes no digest by any route for a folder not turned on', async () => {
    const off = join(tmp, 'quiet')
    const on = join(tmp, 'loud')
    mkdirSync(off)
    mkdirSync(on)
    await setCaptureByDefault(false)
    await setSessionDigests(on, true, T0 - 86_400_000)
    const { e, written, timers } = engine((id) => (id.startsWith('off') ? off : on))
    await e.onTaskEdge(edge('off-end', 'SessionEnd', 'completed'))
    await e.onTaskEdge(edge('on-end', 'SessionEnd', 'completed'))
    await e.onTaskEdge(edge('off-compact', 'PreCompact', 'working'))
    await e.onTaskEdge(edge('on-compact', 'PreCompact', 'working'))
    void e.onTaskEdge(edge('off-idle', 'Stop', 'idle'))
    void e.onTaskEdge(edge('on-idle', 'Stop', 'idle'))
    for (const fire of [...timers]) await fire()
    const candidate = (id: string) => ({
      sessionId: id,
      folder: id.startsWith('off') ? off : on,
      transcriptPath: `/t/${id}.jsonl`,
      mtimeMs: NOW - 3_600_000
    })
    await e.catchUp([candidate('off-late'), candidate('on-late')])
    // Cleanup, for a removed worktree's session, into the repository that owns it.
    const orphan = (id: string, folder: string) => ({
      sessionId: id,
      transcriptPath: `/t/${id}.jsonl`,
      folder,
      memoryFolder: folder,
      branch: null
    })
    await e.digestTranscriptInto(orphan('off-orphan', off))
    await e.digestTranscriptInto(orphan('on-orphan', on))
    // The operator's own import of an older session is no way round it either.
    await e.importSession(orphan('off-import', off))
    expect(written.filter((id) => id.startsWith('off'))).toEqual([])
    expect(written.sort()).toEqual(
      ['on-compact', 'on-end', 'on-idle', 'on-late', 'on-orphan'].sort()
    )
  })

  it('quotes no session of a folder not turned on in the hand-off', async () => {
    const at = makeRepo('example-web-two')
    const sessions = join(memoryDirFor(at), 'sessions')
    mkdirSync(sessions, { recursive: true })
    const id = '7d2ce4e5-0000-4000-8000-000000000001'
    writeFileSync(
      join(sessions, '2026-12-23-7d2ce4e5.md'),
      buildMemoryWrite({
        existing: '',
        entry:
          '# T\n\n_Session `7d2ce4e5` · ended · auto-digest · evidence: commits_\n\n## Last message\n\n> The importer is done.',
        provenance: { author: 'agent', at: '2026-12-23', branch: 'main', sessionId: id },
        mode: 'append'
      })
    )
    const page = async (): Promise<string> => {
      await createHandoffWriter({
        now: () => T0,
        locale: () => 'en',
        prs: async () => null,
        log: () => undefined,
        folderOfSession: async () => undefined
      })(at, id)
      return readFileSync(join(memoryDirFor(at), 'hot.md'), 'utf8')
    }
    await setCaptureByDefault(false)
    expect(await page()).not.toContain('The importer is done.')
    await setSessionDigests(at, true)
    expect(await page()).toContain('The importer is done.')
  })
})

// ---- Text is erased only when Harnu is sure its folder is off ------------------------

interface Broken {
  main: string
  wt: string
  volume: string
}

/** A state in which git cannot say whose the worktree is, and what mends it. */
const unfollowable: Record<string, (b: Broken) => (() => void) | void> = {
  'the main checkout moved': ({ main }) => {
    renameSync(main, `${main}-moved`)
    return () => renameSync(`${main}-moved`, main)
  },
  'the main checkout on a disk that is not mounted': ({ volume }) => {
    renameSync(volume, `${volume}-unplugged`)
    return () => renameSync(`${volume}-unplugged`, volume)
  },
  'the .git file of the worktree unreadable': ({ wt }) => unreadable(join(wt, '.git')),
  'the HEAD of the worktree unreadable': ({ main }) =>
    unreadable(join(main, '.git', 'worktrees', 'wt-beside', 'HEAD')),
  'the .git/config of the main checkout unreadable': ({ main }) =>
    unreadable(join(main, '.git', 'config')),
  'the commondir of the worktree missing': ({ main }) => damagedCommondir(main, null),
  'the commondir of the worktree empty': ({ main }) => damagedCommondir(main, ''),
  'the commondir of the worktree cut short': ({ main }) => damagedCommondir(main, '..')
}

function damagedCommondir(main: string, content: string | null): () => void {
  const file = join(main, '.git', 'worktrees', 'wt-beside', 'commondir')
  const sound = readFileSync(file, 'utf8')
  if (content === null) rmSync(file)
  else writeFileSync(file, content)
  return () => writeFileSync(file, sound)
}

function unreadable(path: string): () => void {
  chmodSync(path, 0o000)
  return () => chmodSync(path, 0o644)
}

/** A repository on its own "disk", a worktree beside it, and what each of the two folders ran. */
async function besideOnItsOwnDisk(mainIsOn: boolean): Promise<Broken> {
  const volume = join(tmp, 'volume')
  mkdirSync(volume)
  const main = makeRepo('volume/example-api')
  const wt = addWorktree(main, 'wt', true)
  mkdirSync(join(wt, 'src'))
  if (mainIsOn) await setSessionDigests(main, true)
  // Some folder has a value of its own, so the default is not the only thing there is to ask.
  await setSessionDigests(makeRepo('portal'), true)
  return { main, wt, volume }
}

/** Sessions of the worktree, one of them the only copy, and a command another folder ran in it. */
async function runIn({ main, wt }: Broken, index: PromptIndex): Promise<void> {
  const onlyCopy = session(wt, 'okapi')
  session(wt, 'tapir')
  session(join(wt, 'src'), 'gecko')
  session(main, 'heron', { cwd: wt })
  await index.refresh()
  remove(onlyCopy)
  await index.refresh()
}

const printedKept = (word: string): boolean => kept(logDir()).includes(`${word} printed`)

describe('with the default off, a worktree git cannot follow', () => {
  useIndexes()

  for (const [state, breakIt] of Object.entries(unfollowable)) {
    it(`keeps what an on folder holds when the switch is turned off: ${state}`, async () => {
      const b = await besideOnItsOwnDisk(true)
      const index = newIndex()
      // A command this repository's session ran in one that is off: the erase has something to
      // take out of the same command log.
      session(b.main, 'moth', { cwd: makeRepo('web-api') })
      await runIn(b, index)
      clearGitProbeCache() // a later start of the app
      const mend = breakIt(b)
      try {
        await setCaptureByDefault(false)
        await newIndex()
          .eraseRefused()
          .catch(() => undefined)
        for (const word of ['okapi', 'tapir', 'gecko']) expect(holds(word)).toEqual(ALL)
        // A command another folder ran there: not known to be of a folder that is off.
        expect(printedKept('heron')).toBe(true)
        // What is off goes all the same, out of the same log.
        expect(printedKept('moth')).toBe(false)
      } finally {
        mend?.()
      }
    })

    it(`keeps what an on folder holds at an ordinary later build: ${state}`, async () => {
      const b = await besideOnItsOwnDisk(true)
      await setCaptureByDefault(false)
      const index = newIndex()
      await runIn(b, index)
      for (const word of ['okapi', 'tapir', 'gecko', 'heron']) expect(holds(word)).toEqual(ALL)
      clearGitProbeCache()
      const mend = breakIt(b)
      try {
        await newIndex().refresh()
        for (const word of ['okapi', 'tapir', 'gecko']) expect(holds(word)).toEqual(ALL)
        expect(printedKept('heron')).toBe(true)
      } finally {
        mend?.()
      }
    })

    it(`erases that of an off folder once git can tell: ${state}`, async () => {
      const b = await besideOnItsOwnDisk(false)
      const index = newIndex()
      await runIn(b, index)
      clearGitProbeCache()
      const mend = breakIt(b)
      try {
        await setCaptureByDefault(false)
        await index.eraseRefused().catch(() => undefined)
      } finally {
        mend?.()
      }
      clearGitProbeCache()
      await index.refresh()
      for (const word of ['okapi', 'tapir', 'gecko']) expect(holds(word)).toEqual(NONE)
      expect(printedKept('heron')).toBe(false)
    })

    it(`takes in no command another folder runs there while it cannot tell: ${state}`, async () => {
      const b = await besideOnItsOwnDisk(true)
      await setCaptureByDefault(false)
      clearGitProbeCache()
      const mend = breakIt(b)
      try {
        // Only where the session's own folder is still there to be read.
        if (!existsSync(b.main)) return
        session(b.main, 'stoat', { cwd: b.wt })
        await newIndex().refresh()
        expect(printedKept('stoat')).toBe(false)
      } finally {
        mend?.()
      }
    })
  }

  it('keeps the text of a repository git cannot read until it can', async () => {
    const b = await besideOnItsOwnDisk(false)
    const index = newIndex()
    session(b.main, 'heron')
    await index.refresh()
    clearGitProbeCache()
    const mend = unreadable(join(b.main, '.git', 'config'))
    try {
      await setCaptureByDefault(false)
      await newIndex().refresh()
      expect(holds('heron')).toEqual(ALL)
    } finally {
      mend()
    }
    clearGitProbeCache()
    await newIndex().refresh()
    expect(holds('heron')).toEqual(NONE)
  })

  it('goes by the recorded repository for a worktree removed with a folder left at its path', async () => {
    const b = await besideOnItsOwnDisk(true)
    await setCaptureByDefault(false)
    const index = newIndex()
    await runIn(b, index)
    git(b.main, 'worktree', 'remove', '--force', b.wt)
    mkdirSync(join(b.wt, '.cache'), { recursive: true })
    clearGitProbeCache()
    await newIndex().refresh()
    for (const word of ['okapi', 'tapir', 'gecko']) expect(holds(word)).toEqual(ALL)
  })

  it('erases it when the recorded repository is off', async () => {
    const b = await besideOnItsOwnDisk(false)
    const index = newIndex()
    await runIn(b, index)
    git(b.main, 'worktree', 'remove', '--force', b.wt)
    mkdirSync(join(b.wt, '.cache'), { recursive: true })
    clearGitProbeCache()
    await setCaptureByDefault(false)
    await newIndex().eraseRefused()
    for (const word of ['okapi', 'tapir', 'gecko']) expect(holds(word)).toEqual(NONE)
  })

  it('refuses a digest there without calling the folder off', async () => {
    const b = await besideOnItsOwnDisk(true)
    await setCaptureByDefault(false)
    clearGitProbeCache()
    renameSync(b.main, `${b.main}-moved`)
    await expect(digestRefusal({ folder: b.wt, lastAt: at(1) })).resolves.toBe('unknown')
    await expect(
      digestRefusal({ folder: b.wt, ownerRepo: b.main, lastAt: at(1) })
    ).resolves.toBeNull()
  })
})

describe('a folder that was not known for a while', () => {
  useIndexes()

  it('has what its sessions wrote meanwhile taken in once it is', async () => {
    session(makeRepo('portal'), 'walrus')
    let known = false
    const index = newIndex({ refusal: async () => (known ? null : 'unknown') })
    await index.refresh()
    expect(holds('walrus')).toEqual(NONE)
    known = true
    await index.refresh()
    expect(holds('walrus')).toEqual(ALL)
  })
})

describe('a folder that is no git repository, and what is under it', () => {
  useIndexes()

  function notes(): { root: string; drafts: string; nested: string } {
    const root = join(tmp, 'notes')
    const drafts = join(root, 'drafts')
    mkdirSync(drafts, { recursive: true })
    return { root, drafts, nested: makeRepo('notes/lib') }
  }

  it('captures and keeps what is under one that is on', async () => {
    const { root, drafts, nested } = notes()
    await setSessionDigests(root, true)
    session(drafts, 'okapi')
    session(root, 'tapir', { cwd: drafts })
    session(nested, 'lemur')
    const index = newIndex()
    await index.refresh()
    await setCaptureByDefault(false)
    await newIndex().eraseRefused()
    expect(holds('okapi')).toEqual(ALL)
    expect(holds('tapir')).toEqual(ALL)
    // A repository inside it answers for itself.
    expect(holds('lemur')).toEqual(NONE)
    await expect(enabled(drafts)).resolves.toBe(true)
    await expect(enabled(nested)).resolves.toBe(false)
    session(drafts, 'gecko', { minute: 20 })
    await newIndex().refresh()
    expect(holds('gecko')).toEqual(ALL)
  })

  it('captures and keeps nothing under one that is off', async () => {
    const { root, drafts, nested } = notes()
    session(drafts, 'okapi')
    session(root, 'tapir', { cwd: drafts })
    session(nested, 'lemur')
    const index = newIndex()
    await index.refresh()
    await setSessionDigests(root, false)
    await index.eraseRefused()
    expect(holds('okapi')).toEqual(NONE)
    expect(printedKept('tapir')).toBe(false)
    expect(holds('lemur')).toEqual(ALL)
    await expect(enabled(drafts)).resolves.toBe(false)
    await expect(enabled(nested)).resolves.toBe(true)

    // Back on: only what is active after, as for the folder itself.
    await setSessionDigests(root, true, T0)
    await expect(digestRefusal({ folder: drafts, lastAt: before })).resolves.toBe('before-on')
  })

  // Before this rule a subfolder did not follow the folder above, so its text was kept.
  it('erases what was kept under one already off, but not of one that is on by itself', async () => {
    const { root, drafts } = notes()
    const own = join(root, 'own')
    mkdirSync(own)
    // Switched on by itself first, so no moment is recorded from which it counts.
    await setSessionDigests(own, true)
    await setSessionDigests(root, false)
    const gone = session(drafts, 'okapi')
    session(drafts, 'tapir')
    session(own, 'gecko')
    const older = newIndex({ refusal: async () => null })
    await older.refresh()
    remove(gone)
    await older.refresh()
    for (const word of ['okapi', 'tapir', 'gecko']) expect(holds(word)).toEqual(ALL)

    session(drafts, 'heron', { minute: 20 })
    await newIndex().refresh()
    for (const word of ['okapi', 'tapir', 'heron']) expect(holds(word)).toEqual(NONE)
    expect(holds('gecko')).toEqual(ALL)
  })

  it('keeps the text of a removed subfolder of one that is on', async () => {
    const { root, drafts } = notes()
    await setSessionDigests(root, true)
    session(drafts, 'okapi')
    const index = newIndex()
    await index.refresh()
    rmSync(drafts, { recursive: true })
    await setCaptureByDefault(false)
    await newIndex().eraseRefused()
    expect(holds('okapi')).toEqual(ALL)
  })

  // It may have been a repository of its own, which the folder above does not answer for.
  it('does not turn a removed folder off by the folder above it', async () => {
    const { root, nested } = notes()
    session(nested, 'lemur')
    const index = newIndex()
    await index.refresh()
    rmSync(nested, { recursive: true })
    await setSessionDigests(root, false)
    await newIndex().eraseRefused()
    expect(holds('lemur')).toEqual(ALL)
  })

  it('keeps a removed subfolder that is on by itself, recorded through a link', async () => {
    const data = join(tmp, 'data')
    mkdirSync(data)
    symlinkSync(data, join(tmp, 'link'))
    makeRepo('data/portal')
    mkdirSync(join(data, 'portal', 'pkg'))
    const linked = join(tmp, 'link', 'portal', 'pkg')
    await setSessionDigests(linked, true)
    session(linked, 'gecko')
    const index = newIndex()
    await index.refresh()
    rmSync(join(data, 'portal', 'pkg'), { recursive: true })
    clearGitProbeCache()
    await setCaptureByDefault(false)
    await newIndex().eraseRefused()
    expect(holds('gecko')).toEqual(ALL)
  })
})

describe('an erase that could not be done is remembered', () => {
  useIndexes()

  /** The index of one repository becomes a folder: it can be neither read nor written. */
  async function stuck(word: string): Promise<() => void> {
    const name = readdirSync(indexDir()).find((n) =>
      readFileSync(join(indexDir(), n), 'utf8').includes(word)
    )!
    const file = join(indexDir(), name)
    const text = readFileSync(file, 'utf8')
    rmSync(file)
    mkdirSync(file)
    return () => {
      rmSync(file, { recursive: true })
      writeFileSync(file, text)
    }
  }

  async function withText(): Promise<PromptIndex> {
    session(makeRepo('portal'), 'walrus')
    const index = newIndex()
    setPromptIndex(index)
    await index.refresh()
    return index
  }

  const failedAnswer = { ok: true, enabled: false, eraseFailed: true }
  const offAnswer = { ok: true, enabled: false }

  it('from the switch until an erase gets through', async () => {
    const index = await withText()
    const mend = await stuck('walrus')
    await expect(writeCaptureDefault(false)).resolves.toEqual({ ok: false, code: 'erase-failed' })
    await expect(readCaptureDefault()).resolves.toEqual(failedAnswer)
    mend()
    await index.refresh()
    await expect(readCaptureDefault()).resolves.toEqual(offAnswer)
  })

  it('from the first build of a later start', async () => {
    await withText()
    const mend = await stuck('walrus')
    await setCaptureByDefault(false)
    const later = newIndex()
    setPromptIndex(later)
    await expect(readCaptureDefault()).resolves.toEqual(offAnswer)
    await later.refresh()
    await expect(readCaptureDefault()).resolves.toEqual(failedAnswer)
    mend()
    await later.refresh()
    await expect(readCaptureDefault()).resolves.toEqual(offAnswer)
  })

  // A later build failed: one that looks at another repository only has not erased anything there.
  it('is still said after a build of another repository gets through', async () => {
    const portal = makeRepo('portal')
    await setSessionDigests(portal, true)
    session(portal, 'walrus')
    const index = newIndex()
    setPromptIndex(index)
    await index.refresh()
    await expect(writeCaptureDefault(false)).resolves.toEqual(offAnswer)
    await stuck('walrus')
    await index.refresh()
    await expect(readCaptureDefault()).resolves.toEqual(failedAnswer)
    await index.refreshFolder(makeRepo('api-gateway'))
    await expect(readCaptureDefault()).resolves.toEqual(failedAnswer)
  })

  it('is nothing to say once capture is on again', async () => {
    await withText()
    await stuck('walrus')
    await writeCaptureDefault(false)
    await expect(writeCaptureDefault(true)).resolves.toEqual({ ok: true, enabled: true })
    await expect(readCaptureDefault()).resolves.toEqual({ ok: true, enabled: true })
  })

  it('is said where the command log could not be erased', async () => {
    await withText()
    const name = readdirSync(logDir()).find((n) => n.endsWith('.jsonl'))!
    rmSync(join(logDir(), name))
    mkdirSync(join(logDir(), name))
    await expect(writeCaptureDefault(false)).resolves.toEqual({ ok: false, code: 'erase-failed' })
    await expect(readCaptureDefault()).resolves.toEqual(failedAnswer)
  })

  it('is not said for a newer Harnu index that had nothing of an on folder', async () => {
    await withText()
    const name = readdirSync(indexDir()).find((n) => n.endsWith('.kept.jsonl'))!
    const file = join(indexDir(), name)
    writeFileSync(file, readFileSync(file, 'utf8').replace(/"schema":\d+/, '"schema":999'))
    setPromptIndex(newIndex())
    await expect(writeCaptureDefault(false)).resolves.toEqual(offAnswer)
    expect(kept(indexDir())).not.toContain('walrus typed')
    await expect(readCaptureDefault()).resolves.toEqual(offAnswer)
  })
})

describe('the default over IPC, two asks at once', () => {
  useIndexes()

  it('makes a second change wait for the first erase', async () => {
    let done!: () => void
    const erased = new Promise<void>((resolve) => (done = resolve))
    setPromptIndex({ ...newIndex(), eraseRefused: () => erased })
    const off = writeCaptureDefault(false)
    const on = writeCaptureDefault(true)
    await vi.waitFor(async () => expect(await captureByDefault()).toBe(false))
    await new Promise((resolve) => setTimeout(resolve, 50))
    await expect(captureByDefault()).resolves.toBe(false)
    done()
    await expect(off).resolves.toEqual({ ok: true, enabled: false })
    await expect(on).resolves.toEqual({ ok: true, enabled: true })
    await expect(captureByDefault()).resolves.toBe(true)
  })

  it('waits for the change where the pane asks to', async () => {
    let done!: () => void
    const erased = new Promise<void>((resolve) => (done = resolve))
    setPromptIndex({ ...newIndex(), eraseRefused: () => erased })
    registerMemoryReadHandlers()
    const set = writeCaptureDefault(false)
    await vi.waitFor(async () => expect(await captureByDefault()).toBe(false))
    let answered = false
    const waited = Promise.resolve(
      handlers.get('memory:captureDefault:get')!({}, { untilEnd: true })
    ).then(() => (answered = true))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(answered).toBe(false)
    done()
    await set
    await waited
  })
})
