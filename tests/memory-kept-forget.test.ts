/**
 * The only ways a kept prompt is erased: Forget and the folder switch. Looked for on disk, in every
 * file of the index folder, temporary and set-aside ones included. Invented transcripts, real git
 * repositories, the real digest switch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: { handle: (): void => {} }
}))

import {
  createPromptIndex,
  forgetKeptPrompts,
  keptPromptSessions,
  setPromptIndex,
  type PromptIndex,
  type PromptIndexDeps,
  type PromptSession
} from '../src/main/mcp/prompt-index'
import {
  digestRefusal,
  sessionDigestsStamp,
  setSessionDigests,
  SESSION_DIGESTS_FILE
} from '../src/main/session-digests'
import { withLockFile } from '../src/main/gc/repo-lock-shell'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const T0 = Date.parse('2026-12-20T10:00:00.000Z')
const at = (n: number): string => new Date(T0 + n * 60_000).toISOString()

let tmp: string
let repo: string
let other: string
let sessions: PromptSession[]
let index: PromptIndex
let made: PromptIndex[]
let uuid = 0

const git = (cwd: string, ...args: string[]): void => {
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args],
    { stdio: 'ignore' }
  )
}

async function makeRepo(name: string): Promise<string> {
  const dir = path.join(tmp, name)
  await fs.mkdir(dir, { recursive: true })
  git(dir, 'init', '-q')
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'first')
  return dir
}

const indexDir = (): string => path.join(userData.dir, 'prompt-index')

function newIndex(over: Partial<PromptIndexDeps> = {}): PromptIndex {
  const out = createPromptIndex({
    dir: indexDir,
    sessions: async () => sessions,
    refusal: digestRefusal,
    switchStamp: sessionDigestsStamp,
    now: () => T0 + 86_400_000,
    ...over
  })
  made.push(out)
  return out
}

beforeEach(async () => {
  tmp = mkRealTmp('kept-forget-')
  userData.dir = path.join(tmp, 'userData')
  await fs.mkdir(userData.dir, { recursive: true })
  sessions = []
  made = []
  repo = await makeRepo('example-web')
  other = await makeRepo('api-gateway')
  index = newIndex()
})

afterEach(async () => {
  for (const each of made) {
    each.close()
    await each.settled()
  }
  setPromptIndex(null)
  await fs.rm(tmp, { recursive: true, force: true })
})

let nextSession = 0
async function session(folder: string, text: string): Promise<PromptSession> {
  const sessionId = `${(++nextSession).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
  const transcriptPath = path.join(tmp, 'projects', 'slug', `${sessionId}.jsonl`)
  await fs.mkdir(path.dirname(transcriptPath), { recursive: true })
  const records = [
    {
      uuid: `u-${++uuid}`,
      type: 'user',
      timestamp: at(1),
      message: { role: 'user', content: text },
      origin: { kind: 'human' },
      turnOrigin: 'human'
    },
    {
      uuid: `u-${++uuid}`,
      type: 'assistant',
      timestamp: at(2),
      message: { role: 'assistant', content: [{ type: 'text', text: `reply to ${text}` }] }
    }
  ]
  await fs.writeFile(transcriptPath, records.map((r) => `${JSON.stringify(r)}\n`).join(''))
  const out = { sessionId, transcriptPath, folder }
  sessions.push(out)
  return out
}

/** A transcript Claude Code removed: no longer on disk, no longer listed. */
async function remove(...gone: PromptSession[]): Promise<void> {
  for (const s of gone) await fs.rm(s.transcriptPath)
  sessions = sessions.filter((s) => !gone.includes(s))
}

/** Writes the transcript anew: each turn is a prompt, its minute and the reply, if it got one. */
async function write(s: PromptSession, ...turns: [string, number, string?][]): Promise<void> {
  const records = turns.flatMap(([text, minute, reply]) => [
    {
      uuid: `u-${++uuid}`,
      type: 'user',
      timestamp: at(minute),
      message: { role: 'user', content: text },
      origin: { kind: 'human' },
      turnOrigin: 'human'
    },
    ...(reply
      ? [
          {
            uuid: `u-${++uuid}`,
            type: 'assistant',
            timestamp: at(minute + 1),
            message: { role: 'assistant', content: [{ type: 'text', text: reply }] }
          }
        ]
      : [])
  ])
  await fs.writeFile(s.transcriptPath, records.map((r) => `${JSON.stringify(r)}\n`).join(''))
}

async function everything(): Promise<string> {
  const names = await fs.readdir(indexDir()).catch((): string[] => [])
  const texts = await Promise.all(
    names.map((name) => fs.readFile(path.join(indexDir(), name), 'utf8'))
  )
  return texts.join('')
}

const hash = (checkout: string): string =>
  createHash('sha256').update(checkout).digest('hex').slice(0, 24)

/** What a crash leaves: a whole copy under a temporary name. */
async function leftover(checkout: string, text: string): Promise<void> {
  const name = `.${hash(checkout)}.kept.jsonl.999.abc.tmp`
  await fs.writeFile(path.join(indexDir(), name), text)
}

/** A file set aside, with its last line cut short. */
async function aside(checkout: string, folder: string, text: string): Promise<string> {
  const file = path.join(indexDir(), `${hash(checkout)}.kept.jsonl.1.aside`)
  const head = JSON.stringify({ schema: 6, checkout })
  const row = JSON.stringify({ sessionId: 's', path: '/gone', folder, lastAt: at(2), text })
  await fs.writeFile(file, `${head}\n${row.slice(0, -2)}`)
  return file
}

describe('Forget', () => {
  it('forget removes only gone sessions', async () => {
    const gone = await session(repo, 'walrus gone')
    const live = await session(repo, 'walrus live')
    const elsewhere = await session(other, 'walrus elsewhere')
    await index.refresh()
    await remove(gone, elsewhere)
    await index.refresh()
    await leftover(repo, 'walrus gone in a temporary file')
    await aside(repo, repo, 'walrus gone in a file set aside')
    const theirs = await fs.readFile(path.join(indexDir(), `${hash(other)}.kept.jsonl`), 'utf8')

    expect(await index.keptSessions(repo)).toBe(1)
    expect(await index.forget(repo)).toBe(1)

    const after = await everything()
    expect(after).not.toContain('walrus gone')
    expect(after).toContain('walrus live')
    expect(await fs.readFile(path.join(indexDir(), `${hash(other)}.kept.jsonl`), 'utf8')).toBe(
      theirs
    )
    expect(await index.keptSessions(repo)).toBe(0)
    expect(await index.keptSessions(other)).toBe(1)
    await index.refresh()
    expect(await everything()).not.toContain('walrus gone')
    const answer = await index.search(repo, 'walrus', { build: false })
    expect(answer.prompts!.map((p) => p.sessionId)).toEqual([live.sessionId])
  })

  it('is not undone by a build of another Harnu that had read the file before', async () => {
    const gone = await session(repo, 'walrus gone')
    await session(repo, 'walrus live')
    await index.refresh(repo)
    await remove(gone)
    // Something new, so the other build has a file to write.
    await session(repo, 'walrus new')

    let release!: () => void
    let reached!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const paused = new Promise<void>((resolve) => (reached = resolve))
    const second = newIndex({
      pause: () => {
        reached()
        return held
      }
    })
    const building = second.refresh(repo)
    await paused
    expect(await index.forget(repo)).toBe(1)
    release()
    await building
    expect(await everything()).not.toContain('walrus gone')
    expect(await everything()).toContain('walrus live')
  })

  /** The only file of an index an older version built. */
  async function schema5Only(...from: { s: PromptSession; text: string }[]): Promise<string> {
    await fs.mkdir(indexDir(), { recursive: true })
    const rows = from.map(({ s, text }) =>
      JSON.stringify({
        sessionId: s.sessionId,
        path: s.transcriptPath,
        folder: s.folder,
        born: 1,
        firstAt: at(1),
        lastAt: at(2),
        prompts: [{ at: at(1), text }]
      })
    )
    const file = path.join(indexDir(), `${hash(repo)}.jsonl`)
    const head = JSON.stringify({ schema: 5, checkout: repo })
    await fs.writeFile(file, `${[head, ...rows].join('\n')}\n`)
    return file
  }

  it('removes the schema-5 file too', async () => {
    const gone = await session(repo, 'walrus gone')
    const legacy = await schema5Only({ s: gone, text: 'walrus gone' })
    await remove(gone)
    expect(await index.forget(repo)).toBe(1)
    await expect(fs.stat(legacy)).rejects.toThrow()
    expect(await everything()).not.toContain('walrus')
  })

  it('does not bring back what it erased when it stops before the schema-5 file is gone', async () => {
    const gone = await session(repo, 'walrus gone')
    const live = await session(repo, 'walrus live')
    const legacy = await schema5Only(
      { s: gone, text: 'walrus gone' },
      { s: live, text: 'walrus live' }
    )
    await remove(gone)
    // The process stops at the step that takes the old file away.
    const stop = async (from: unknown): Promise<void> => {
      if (from === legacy) throw new Error('stopped')
    }
    const { rm, rename } = fs
    const spies = [
      vi.spyOn(fs, 'rm').mockImplementation(async (p, o) => {
        await stop(p)
        return rm(p, o)
      }),
      vi.spyOn(fs, 'rename').mockImplementation(async (a, b) => {
        await stop(a)
        return rename(a, b)
      })
    ]
    await index.forget(repo).catch(() => undefined)
    spies.forEach((spy) => spy.mockRestore())
    await newIndex().refresh()
    expect(await everything()).not.toContain('walrus gone')
    expect(await everything()).toContain('walrus live')
  })

  it('removes a file that does not parse, and says it could not count', async () => {
    const gone = await session(repo, 'walrus gone')
    await session(repo, 'walrus live')
    await index.refresh(repo)
    await remove(gone)
    const file = path.join(indexDir(), `${hash(repo)}.kept.jsonl`)
    await fs.appendFile(file, '{"sessionId":"cut')
    await aside(repo, repo, 'walrus gone in a file set aside')
    expect(await index.forget(repo)).toBeNull()
    expect(await everything()).not.toContain('walrus gone')
    expect(await everything()).toContain('walrus live')
    expect((await fs.readdir(indexDir())).filter((n) => n.endsWith('.aside'))).toEqual([])
    // Not one line of it can be read.
    await fs.writeFile(file, 'walrus gone, and no index\n')
    expect(await index.forget(repo)).toBeNull()
    expect(await everything()).not.toContain('walrus gone')
  })

  it('is not held up by an empty lock a dead process left', async () => {
    const gone = await session(repo, 'walrus gone')
    await index.refresh(repo)
    await remove(gone)
    const lock = path.join(indexDir(), `${hash(repo)}.lock`)
    const leave = async (): Promise<void> => {
      await fs.writeFile(lock, '')
      const then = new Date(Date.now() - 10_000)
      await fs.utimes(lock, then, then)
    }
    await leave()
    await session(repo, 'ibex new')
    await index.refresh(repo)
    expect(await everything()).toContain('ibex new')
    await leave()
    expect(await index.forget(repo)).toBe(1)
  }, 10_000)

  it('erases what a present transcript no longer holds', async () => {
    const built = await session(repo, 'x')
    await write(built, ['walrus cut', 1, 'ferret reply'], ['ibex stays', 3, 'ibex answer'])
    const unbuilt = await session(repo, 'x')
    await write(unbuilt, ['walrus too', 1], ['ibex also', 3])
    await index.refresh(repo)
    await write(built, ['ibex stays', 3, 'ibex answer'])
    await index.refresh(repo)
    // Cut after the last build.
    await write(unbuilt, ['ibex also', 3])

    expect(await index.keptSessions(repo)).toBe(2)
    expect(await index.forget(repo)).toBe(2)
    const after = await everything()
    expect(after).not.toContain('walrus')
    expect(after).not.toContain('ferret')
    expect(after).toContain('ibex stays')
    expect(after).toContain('ibex answer')
    expect(after).toContain('ibex also')
    expect(await index.keptSessions(repo)).toBe(0)
    await newIndex().refresh()
    expect(await everything()).not.toContain('walrus')
  })

  it('erases a reply only memory holds, and keeps its prompt', async () => {
    const s = await session(repo, 'x')
    await write(s, ['ibex stays', 1, 'walrus reply'])
    await index.refresh(repo)
    await write(s, ['ibex stays', 1])
    await index.refresh(repo)
    expect(await index.forget(repo)).toBe(1)
    expect(await everything()).not.toContain('walrus')
    expect(await everything()).toContain('ibex stays')
  })

  it('leaves what a second transcript of the session still holds', async () => {
    const s = await session(repo, 'x')
    await write(s, ['walrus copied', 1], ['ibex stays', 3])
    const copy = {
      ...s,
      transcriptPath: path.join(tmp, 'projects', 'copy', `${s.sessionId}.jsonl`)
    }
    await fs.mkdir(path.dirname(copy.transcriptPath), { recursive: true })
    await fs.copyFile(s.transcriptPath, copy.transcriptPath)
    sessions.push(copy)
    await index.refresh(repo)
    await write(s, ['ibex stays', 3])
    await index.refresh(repo)
    expect(await index.forget(repo)).toBe(0)
    expect(await everything()).toContain('walrus copied')
    // The other way round: whichever of the two the record was built from.
    await write(s, ['walrus copied', 1], ['ibex stays', 3])
    await write(copy, ['ibex stays', 3])
    await index.refresh(repo)
    expect(await index.forget(repo)).toBe(0)
    expect(await everything()).toContain('walrus copied')
  })

  it('takes neither a grown session nor a prompt an older schema cut for kept', async () => {
    const long = await session(repo, `walrus long ${'order export '.repeat(300)}`)
    await schema5Only({ s: long, text: `walrus long ${'order export '.repeat(150)}…` })
    expect(await index.keptSessions(repo)).toBe(0)
    expect(await index.forget(repo)).toBe(0)
    expect(await everything()).toContain('walrus long')

    // As many prompts as are kept, and one more typed since the last build.
    const full = await session(repo, 'x')
    const turns = Array.from({ length: 201 }, (_, i): [string, number] => [`ibex ${i} end`, i])
    await write(full, ...turns.slice(0, 200))
    await index.refresh(repo)
    await write(full, ...turns)
    expect(await index.keptSessions(repo)).toBe(0)
    expect(await index.forget(repo)).toBe(0)
    expect(await everything()).toContain('ibex 199 end')
  })

  it('erases nothing of a session whose transcript it cannot read, and says so', async () => {
    const closed = await session(repo, 'ibex unreadable')
    const gone = await session(repo, 'walrus gone')
    await index.refresh(repo)
    await remove(gone)
    // A folder in the transcript's place: there, and not readable.
    await fs.rm(closed.transcriptPath)
    await fs.mkdir(closed.transcriptPath)
    expect(await index.forget(repo)).toBeNull()
    expect(await everything()).not.toContain('walrus')
    expect(await everything()).toContain('ibex unreadable')
  })

  it('looks at the files again before it writes', async () => {
    const gone = await session(repo, 'walrus gone')
    await index.refresh(repo)
    await remove(gone)
    // Forget reads outside the lock: meanwhile another Harnu indexes a new session.
    let written = false
    const mine = newIndex({
      pause: async () => {
        if (written) return
        written = true
        await session(repo, 'ibex meanwhile')
        await newIndex().refresh(repo)
      }
    })
    expect(await mine.forget(repo)).toBe(1)
    expect(await everything()).toContain('ibex meanwhile')
    expect(await everything()).not.toContain('walrus')
  })

  it('reads again a transcript put back with its old time', async () => {
    const s = await session(repo, 'x')
    await write(s, ['walrus one', 1], ['walrus two', 3])
    // A whole second, so that putting it back restores it exactly.
    const when = new Date('2026-12-20T12:00:00.000Z')
    await fs.utimes(s.transcriptPath, when, when)
    await index.refresh(repo)
    const whole = await fs.readFile(s.transcriptPath, 'utf8')
    await write(s, ['walrus one', 1])
    expect(await index.forget(repo)).toBe(1)
    await fs.writeFile(s.transcriptPath, whole)
    await fs.utimes(s.transcriptPath, when, when)
    await newIndex().refresh()
    expect(await everything()).toContain('walrus two')
  })

  it('counts what it would remove also with the folder off and nothing built since', async () => {
    const gone = await session(repo, 'walrus gone')
    await index.refresh(repo)
    await remove(gone)
    await setSessionDigests(repo, false)
    expect(await index.keptSessions(repo)).toBe(1)
    expect(await index.forget(repo)).toBe(1)
  })

  it('says what it could not do', async () => {
    const gone = await session(repo, 'walrus gone')
    await index.refresh(repo)
    await remove(gone)
    // No index set up: nothing is counted, and nothing is claimed as forgotten.
    expect(await keptPromptSessions(repo)).toBe(0)
    await expect(forgetKeptPrompts(repo)).rejects.toThrow()
    setPromptIndex(index)
    expect(await keptPromptSessions(repo)).toBe(1)

    const file = path.join(userData.dir, SESSION_DIGESTS_FILE)
    await fs.writeFile(file, 'not json')
    await expect(keptPromptSessions(repo)).rejects.toThrow()
    await fs.rm(file)
    index.close()
    await expect(forgetKeptPrompts(repo)).rejects.toThrow()
    expect(await everything()).toContain('walrus gone')
  })
})

describe('the folder switch', () => {
  it('erases kept prompts also when no session of that repository is listed', async () => {
    const gone = await session(repo, 'walrus gone')
    const theirs = await session(other, 'narwhal theirs')
    await index.refresh()
    await remove(gone, theirs)
    await index.refresh()
    await leftover(repo, 'walrus gone in a temporary file')
    await aside(repo, repo, 'walrus gone in a file set aside')
    const mine = await aside(other, other, 'narwhal in a file set aside')
    const untouched = await fs.readFile(mine, 'utf8')

    await setSessionDigests(repo, false)
    await index.refresh()
    expect(await everything()).not.toContain('walrus')
    expect(await everything()).toContain('narwhal theirs')
    expect(await fs.readFile(mine, 'utf8')).toBe(untouched)
  })

  it('erases them on the first build after it changes, of any repository', async () => {
    const gone = await session(repo, 'walrus gone')
    await index.refresh()
    await remove(gone)
    await session(other, 'narwhal theirs')
    await index.refresh(other)
    await setSessionDigests(repo, false)
    await index.refresh(other)
    expect(await everything()).not.toContain('walrus')
  })

  it('erases them on the first build after a start', async () => {
    const gone = await session(repo, 'walrus gone')
    await index.refresh()
    await remove(gone)
    await setSessionDigests(repo, false)
    // A new run of the app, with no session anywhere.
    await newIndex().refresh()
    expect(await everything()).not.toContain('walrus')
  })

  it('erases them when the folder went off and on again before any build', async () => {
    const gone = await session(repo, 'walrus gone')
    await index.refresh()
    await remove(gone)
    await setSessionDigests(repo, false)
    await setSessionDigests(repo, true, Date.parse(at(10)))
    await index.refresh()
    expect(await everything()).not.toContain('walrus')
  })

  it('holds nothing of a folder turned off while a full build ran', async () => {
    await session(repo, 'walrus here')
    await session(other, 'narwhal theirs')
    let turned = false
    const slow = newIndex({
      refusal: async (source) => {
        // By now the first repository is written.
        if (!turned && source.folder === other) {
          turned = true
          await setSessionDigests(repo, false)
        }
        return digestRefusal(source)
      }
    })
    await slow.refresh()
    expect(turned).toBe(true)
    expect(await everything()).not.toContain('walrus')
    expect(await everything()).toContain('narwhal theirs')
  })

  it('does not merge back what it erased when the transcript goes on after off and on', async () => {
    const s = await session(repo, 'walrus erased')
    await index.refresh(repo)
    await fs.rm(s.transcriptPath)
    await setSessionDigests(repo, false)
    await setSessionDigests(repo, true, Date.parse(at(10)))
    await write(s, ['ibex after', 20])
    await index.refresh(repo)
    await index.refresh(repo)
    expect(await everything()).toContain('ibex after')
    expect(await everything()).not.toContain('walrus')
  })

  it('keeps every kept prompt while nothing is off', async () => {
    const gone = await session(repo, 'walrus gone')
    await index.refresh()
    await remove(gone)
    await setSessionDigests(other, false)
    await index.refresh()
    await newIndex().refresh()
    // A scan that lists nothing erases nothing either.
    sessions = []
    await newIndex().refresh()
    expect(await everything()).toContain('walrus gone')
    expect(await index.keptSessions(repo)).toBe(1)
  })
})

describe('the index lock', () => {
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
  const opts = { staleMs: 60_000, emptyStaleMs: 20 }

  it('is not taken from a holder that has written its name', async () => {
    const lock = path.join(tmp, 'x.lock')
    let release!: () => void
    const holder = withLockFile(lock, () => new Promise<void>((r) => (release = r)), opts)
    await sleep(60)
    expect((await withLockFile(lock, async () => 1, opts)).ok).toBe(false)
    release()
    expect((await holder).ok).toBe(true)
  })

  it('is not left behind when it cannot be read back', async () => {
    // Cleanup's lock: left there with a live holder, it would be waited out for half an hour.
    const lock = path.join(tmp, 'x.lock')
    const { readFile } = fs
    let failed = false
    const spy = vi.spyOn(fs, 'readFile').mockImplementation((async (p, o) => {
      if (p === lock && !failed) {
        failed = true
        throw Object.assign(new Error('too many open files'), { code: 'EMFILE' })
      }
      return readFile(p, o)
    }) as typeof fs.readFile)
    await withLockFile(lock, async () => 1)
    spy.mockRestore()
    expect(failed).toBe(true)
    await expect(fs.stat(lock)).rejects.toThrow()
    expect((await withLockFile(lock, async () => 1)).ok).toBe(true)
  })

  it('is given up by a holder that froze before writing its name', async () => {
    const lock = path.join(tmp, 'x.lock')
    let release!: () => void
    let second!: Promise<unknown>
    const { open } = fs
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (p, flags, mode) => {
      const handle = await open(p, flags, mode)
      if (p !== lock || flags !== 'wx') return handle
      spy.mockRestore()
      const writeName = handle.writeFile.bind(handle)
      handle.writeFile = async (...args) => {
        // Frozen: meanwhile another takes the lock for a dead one.
        await sleep(60)
        await new Promise<void>((held) => {
          second = withLockFile(lock, () => new Promise<void>((r) => ((release = r), held())), opts)
        })
        return writeName(...args)
      }
      return handle
    })
    let worked = false
    const first = await withLockFile(lock, async () => (worked = true), opts)
    expect(first).toMatchObject({ ok: false, reason: 'locked' })
    expect(worked).toBe(false)
    release()
    expect(await second).toMatchObject({ ok: true })
  })
})
