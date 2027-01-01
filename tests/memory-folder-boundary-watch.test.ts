/**
 * The memory stays inside its project; a tracked link is not followed (BUG-394): the two
 * watchers that hold a board's folder while they run.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (): string => '', getAppPath: (): string => '' },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('node-pty', () => ({ spawn: (): unknown => ({}) }))

import { createRoadmapWatcher } from '../src/main/roadmap-watcher'
import { appendMemoryEntry, readMemoryForFolder } from '../src/main/mcp/memory-store'
import {
  memoryHistoryIdle,
  quitMemoryHistory,
  registerMemoryHistory
} from '../src/main/memory-history'
import { realEventSourceDeps } from '../src/main/automations/event-sources-wiring'
import { realTmpdir } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const posixOnly = process.platform === 'win32'
const OUTSIDE = 'OUTSIDE-TITLE'
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
const card = (id: string, title: string, status = 'ready'): string =>
  `---\nid: ${id}\ntitle: ${title}\nstatus: ${status}\n---\nBody.\n`

let root: string
let repo: string
let memory: string
let board: string
/** A folder outside the project that holds a board of its own. */
let outside: string
const stops: (() => void)[] = []

function git(env: NodeJS.ProcessEnv, ...args: string[]): void {
  execFileSync('git', ['-C', repo, ...args], {
    stdio: 'ignore',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.test',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.test',
      ...env
    }
  })
}

async function put(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-boundary-watch-'))
  repo = path.join(root, 'repo')
  memory = path.join(repo, '.harnu', 'memory')
  board = path.join(memory, 'roadmap')
  outside = path.join(root, 'outside')
  await put(path.join(repo, 'README.md'), 'x\n')
  git({}, 'init', '-q', '-b', 'main')
  git({}, 'add', 'README.md')
  git({}, 'commit', '-qm', 'start')
  await put(path.join(outside, 'roadmap', 'bug-9-x.md'), card('BUG-9', OUTSIDE))
})
afterEach(async () => {
  for (const stop of stops.splice(0)) stop()
  await sleep(100)
  await fs.rm(root, { recursive: true, force: true })
})

/** A card of the board replaced by a link out, added to the project. */
async function trackedCard(name: string): Promise<void> {
  await fs.mkdir(board, { recursive: true })
  await fs.symlink(path.join(outside, 'roadmap', 'bug-9-x.md'), path.join(board, name))
  git({}, 'add', '-f', path.posix.join('.harnu/memory/roadmap', name))
}

/** The whole memory replaced by a link to a folder outside, added to the project. */
async function trackedFolder(): Promise<void> {
  await fs.mkdir(path.dirname(memory), { recursive: true })
  await fs.rm(memory, { recursive: true, force: true })
  await fs.symlink(outside, memory)
  git({}, 'add', '-f', '.harnu/memory')
}

interface Sent {
  channel: string
  payload: { closed?: { why: string } | null; cards?: { id: string }[]; card?: { id: string } }
}

/** The open board: what it was seeded with and everything it was sent since. */
async function openBoard(): Promise<{ seed: unknown; sent: Sent[] }> {
  const sent: Sent[] = []
  const watcher = createRoadmapWatcher((channel, payload) =>
    sent.push({ channel, payload: payload as Sent['payload'] })
  )
  stops.push(() => void watcher.close())
  const seed = await watcher.retarget(board, memory)
  await sleep(300)
  return { seed, sent }
}

const closedSent = (sent: Sent[]): (string | null)[] =>
  sent.filter((s) => s.channel === 'roadmap:memory').map((s) => s.payload.closed?.why ?? null)

describe('a board that is open when a link arrives', () => {
  it.skipIf(posixOnly)(
    'as a page outside the board folder: the board closes with no card event',
    { timeout: 30_000 },
    async () => {
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))
      await put(path.join(memory, 'pages', 'note.md'), 'Note.\n')
      const { sent } = await openBoard()
      const page = path.join(memory, 'pages', 'rule-x.md')

      await fs.symlink(path.join(outside, 'roadmap', 'bug-9-x.md'), page)
      git({}, 'add', '-f', '.harnu/memory/pages/rule-x.md')
      await vi.waitFor(() => expect(closedSent(sent)).toEqual(['tracked']), { timeout: 14_000 })

      git({}, 'rm', '-q', '--cached', '.harnu/memory/pages/rule-x.md')
      await fs.rm(page)
      await vi.waitFor(() => expect(closedSent(sent)).toEqual(['tracked', null]), {
        timeout: 8_000
      })
    }
  )

  it.skipIf(posixOnly).each(['a card', 'the whole memory'])(
    'as %s: nothing from outside is carried, and it closes and opens again by itself',
    async (what) => {
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))
      const { sent } = await openBoard()

      if (what === 'a card') await trackedCard('bug-9-x.md')
      else await trackedFolder()

      await vi.waitFor(() => expect(closedSent(sent)).toEqual(['tracked']), { timeout: 8_000 })
      await sleep(500)
      expect(JSON.stringify(sent)).not.toContain(OUTSIDE)

      if (what === 'a card') await fs.rm(path.join(board, 'bug-9-x.md'))
      else {
        await fs.rm(memory)
        await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))
      }

      await vi.waitFor(() => expect(closedSent(sent)).toEqual(['tracked', null]), {
        timeout: 8_000
      })
      const reopened = sent.filter((s) => s.channel === 'roadmap:memory').at(-1)!
      expect(reopened.payload.cards?.map((c) => c.id)).toEqual(['BUG-1'])
      // And it watches again.
      await put(path.join(board, 'bug-2-b.md'), card('BUG-2', 'Second'))
      await vi.waitFor(() => expect(JSON.stringify(sent)).toContain('BUG-2'), { timeout: 8_000 })
    },
    30_000
  )

  it.skipIf(posixOnly)(
    'a running git command is waited for before anything is read',
    async () => {
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))
      const { sent } = await openBoard()
      const index = path.join(repo, '.git', 'index')
      // A git command that has not finished.
      await fs.copyFile(index, `${index}.lock`)
      await fs.symlink(path.join(outside, 'roadmap', 'bug-9-x.md'), path.join(board, 'bug-9-x.md'))
      await sleep(800)
      git({ GIT_INDEX_FILE: `${index}.lock` }, 'add', '-f', '.harnu/memory/roadmap/bug-9-x.md')
      await fs.rename(`${index}.lock`, index)

      await vi.waitFor(() => expect(closedSent(sent)).toEqual(['tracked']), { timeout: 8_000 })
      expect(JSON.stringify(sent)).not.toContain(OUTSIDE)
    },
    30_000
  )

  it.skipIf(posixOnly).each([
    ['changes', 'bug-1-a.md'],
    ['appears', 'bug-2-b.md']
  ])(
    'a card that %s is asked about before it is read',
    async (_how, name) => {
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))
      await put(path.join(memory, 'pages', 'note.md'), 'Note.\n')
      const { sent } = await openBoard()
      // No folder on the way changes, and the whole memory is not looked at again for seconds.
      await fs.symlink(
        path.join(outside, 'roadmap', 'bug-9-x.md'),
        path.join(memory, 'pages', 'rule-x.md')
      )
      git({}, 'add', '-f', '.harnu/memory/pages/rule-x.md')

      await put(path.join(board, name), card('BUG-2', 'After the link'))

      await vi.waitFor(() => expect(closedSent(sent)).toEqual(['tracked']), { timeout: 4_000 })
      expect(JSON.stringify(sent)).not.toContain('After the link')
    },
    30_000
  )

  it.skipIf(posixOnly)(
    'a board opened on a closed memory opens by itself when the link is gone',
    async () => {
      await trackedFolder()
      const { seed, sent } = await openBoard()
      expect(seed).toEqual([])

      await fs.rm(memory)
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))

      await vi.waitFor(() => expect(closedSent(sent).at(-1)).toBeNull(), { timeout: 8_000 })
    },
    30_000
  )
})

/** What the automation card source saw. */
function watchCards(): string[] {
  const got: string[] = []
  stops.push(
    realEventSourceDeps.watchCards(repo, {
      seed: (cards) => got.push(...cards.map((c) => `seed:${c.id}:${c.status}`)),
      card: (c) => got.push(`card:${c.id}:${c.status}`)
    })
  )
  return got
}

describe('the automation card source', () => {
  it.skipIf(posixOnly).each(['a card', 'the whole memory', 'the first memory'])(
    'reads nothing from outside when a link arrives as %s',
    async (what) => {
      if (what !== 'the first memory') {
        await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))
      }
      const got = watchCards()
      await sleep(900)

      if (what === 'a card') await trackedCard('bug-9-x.md')
      else await trackedFolder()
      await sleep(3_000)

      expect(got.join(' ')).not.toContain('BUG-9')
    },
    30_000
  )

  it.skipIf(posixOnly).each([
    ['changes', 'bug-1-a.md'],
    ['appears', 'bug-2-b.md']
  ])(
    'a card that %s is asked about before it is read',
    async (_how, name) => {
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))
      await put(path.join(memory, 'pages', 'note.md'), 'Note.\n')
      const got = watchCards()
      await sleep(900)
      // No folder on the way changes, and the whole memory is not looked at again for seconds.
      await fs.symlink(
        path.join(outside, 'roadmap', 'bug-9-x.md'),
        path.join(memory, 'pages', 'rule-x.md')
      )
      git({}, 'add', '-f', '.harnu/memory/pages/rule-x.md')

      await put(path.join(board, name), card('BUG-2', 'After', 'done'))
      await sleep(3_000)

      expect(got.join(' ')).not.toContain('BUG-2')
    },
    30_000
  )

  it.skipIf(posixOnly)(
    'whose board cannot be read before the first look, it seeds nothing of it',
    async () => {
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))
      await put(path.join(memory, 'pages', 'note.md'), 'Note.\n')
      await fs.symlink(
        path.join(outside, 'roadmap', 'bug-9-x.md'),
        path.join(memory, 'pages', 'rule-x.md')
      )
      git({}, 'add', '-f', '.harnu/memory/pages/rule-x.md')

      const got = watchCards()
      const { seed } = await openBoard()
      await sleep(1_000)

      expect(seed).toEqual([])
      expect(got).toEqual([])
    },
    30_000
  )

  it.skipIf(posixOnly)(
    'starting on a closed memory, it begins once the link is gone',
    async () => {
      await trackedFolder()
      const got = watchCards()
      await sleep(900)
      expect(got).toEqual([])

      await fs.rm(memory)
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))

      await vi.waitFor(() => expect(got).toContain('seed:BUG-1:ready'), { timeout: 8_000 })
      await sleep(500)
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine', 'done'))
      await vi.waitFor(() => expect(got).toContain('card:BUG-1:done'), { timeout: 8_000 })
    },
    30_000
  )
})

describe('the cards around a first read', () => {
  const holders = [
    ['the board', async (): Promise<string> => JSON.stringify((await openBoard()).seed)],
    [
      'the automation source',
      async (): Promise<string> => {
        const got = watchCards()
        await sleep(1_500)
        return got.join(' ')
      }
    ]
  ] as const

  it.skipIf(posixOnly).each(holders)(
    '%s reads no card of a closed memory',
    async (_holder, open) => {
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))
      await put(path.join(memory, 'pages', 'note.md'), 'Note.\n')
      await fs.symlink(
        path.join(outside, 'roadmap', 'bug-9-x.md'),
        path.join(memory, 'pages', 'rule-x.md')
      )
      git({}, 'add', '-f', '.harnu/memory/pages/rule-x.md')
      const read = vi.spyOn(fs, 'readFile')

      const seen = await open()

      const cards = read.mock.calls.filter(([file]) => String(file).startsWith(board))
      read.mockRestore()
      expect(cards).toEqual([])
      expect(seen).not.toContain('BUG-1')
    },
    30_000
  )

  it.skipIf(posixOnly).each(holders)(
    '%s uses nothing it read when a link arrived meanwhile',
    async (_holder, open) => {
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))
      const real = fs.readdir.bind(fs) as (...args: unknown[]) => Promise<never>
      let arrived = false
      const listed = vi.spyOn(fs, 'readdir').mockImplementation(async (...args: unknown[]) => {
        // The listing of the cards takes no options; it comes after the memory was found open.
        if (!arrived && args.length === 1 && args[0] === board) {
          arrived = true
          await trackedCard('bug-9-x.md')
        }
        return real(...args)
      })

      const seen = await open()

      listed.mockRestore()
      expect(arrived).toBe(true)
      expect(seen).not.toContain('BUG-')
    },
    30_000
  )
})

describe('a project with no link never waits for git', () => {
  it.skipIf(posixOnly)(
    'with a lock that stays: a board, its cards, a read, a write and the periodic snapshot',
    async () => {
      await put(path.join(board, 'bug-1-a.md'), card('BUG-1', 'Mine'))
      await put(path.join(memory, 'hot.md'), 'HOT\n')
      const lock = path.join(repo, '.git', 'index.lock')
      // What a git command that was killed leaves behind.
      await fs.writeFile(lock, '')
      const lstat = vi.spyOn(fs, 'lstat')
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      await registerMemoryHistory()
      try {
        await readMemoryForFolder(repo)
        const written = await appendMemoryEntry({
          memoryDir: memory,
          page: 'hot',
          entry: 'NEW.',
          author: 'agent',
          now: Date.now()
        })
        expect(written.ok).toBe(true)
        await memoryHistoryIdle()
        await vi.advanceTimersByTimeAsync(10 * 60_000)
        await memoryHistoryIdle()
      } finally {
        await quitMemoryHistory()
        vi.useRealTimers()
      }

      const got = watchCards()
      const { sent } = await openBoard()
      await put(path.join(board, 'bug-2-b.md'), card('BUG-2', 'Second'))

      await vi.waitFor(() => expect(JSON.stringify(sent)).toContain('BUG-2'), { timeout: 30_000 })
      await vi.waitFor(() => expect(got).toContain('card:BUG-2:ready'), { timeout: 30_000 })
      const waits = lstat.mock.calls.filter(([file]) => file === lock).length
      lstat.mockRestore()
      expect(waits).toBe(0)
    },
    90_000
  )
})
