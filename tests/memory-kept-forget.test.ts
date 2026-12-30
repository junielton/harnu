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
import { useFakeHome } from './helpers/fake-home'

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
