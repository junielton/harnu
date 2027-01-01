/**
 * Memory chapter 6 D-S-1 (spec docs/specs/2026-12-29-memory-safe-store/spec.md, AC-1 and AC-2):
 * a memory page is written whole or not at all, links, modes and names survive a write, and the
 * memories Harnu uses are announced for the history that follows. Real files under a tmp dir; a
 * write is cut short by making `writeFile` stop half way.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import {
  appendMemoryEntry,
  archiveDigest,
  finishSupersede,
  moveMemoryDir,
  queryMemory,
  readMemoryForFolder,
  readyArchive,
  regenerateIndex,
  resolveMemoryLocation,
  retractTypedPage,
  rewritePage,
  updateRollupPage,
  writeHandoffPage
} from '../src/main/mcp/memory-store'
import { hasSessionDigest, listDigestNames } from '../src/main/mcp/digest-io'
import { onMemoryNote } from '../src/main/mcp/memory-write-note'
import {
  acceptProposal,
  proposeGlobalPage,
  rejectProposal,
  retireGlobalPage
} from '../src/main/mcp/memory-global-store'
import { appendLines } from '../src/main/memory-runner/proposals'
import {
  archiveCardFile,
  createCardFile,
  deleteCardFile,
  replaceCardBodyCore,
  restoreCardFile,
  writeCardFields
} from '../src/main/roadmap-ipc'
import { fileTriggerMatches } from '../src/main/automations/events-core'
import { realTmpdir } from './helpers/tmp'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const NOW = Date.parse('2026-11-02T10:00:00Z')
const SESSION = 'sessions/2026-11-02-abcdef12'
/** A temporary file as a write that died with the process would leave it. */
const LEFTOVER = '.decisions.md.4242.0f8fad5b-d9cb-469f-a165-70867728950e.tmp'

let root: string
let dir: string

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-atomic-'))
  dir = path.join(root, 'memory')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

async function append(page: string, entry: string, extra: Record<string, unknown> = {}) {
  return appendMemoryEntry({
    memoryDir: dir,
    page,
    entry,
    author: 'agent',
    now: NOW,
    ...extra
  })
}

const read = (file: string): Promise<string> => fs.readFile(path.join(dir, file), 'utf8')

/** Every file under `at`, relative and sorted. */
async function filesUnder(at: string): Promise<string[]> {
  const entries = await fs.readdir(at, { recursive: true, withFileTypes: true })
  return entries
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(at, path.join(e.parentPath, e.name)))
    .sort()
}

const temps = async (at: string): Promise<string[]> =>
  (await filesUnder(at)).filter((f) => f.endsWith('.tmp'))

/** The next write of a file whose name holds `name` stops half way, as on a full disk. */
function failHalfWay(name: string): void {
  const real = fs.writeFile.bind(fs)
  vi.spyOn(fs, 'writeFile').mockImplementation(async (file, data, options) => {
    if (!path.basename(String(file)).includes(name)) return real(file, data, options)
    const text = String(data)
    await real(file, text.slice(0, Math.floor(text.length / 2)), options)
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
  })
}

describe('AC-1', () => {
  it('a failed write keeps the old page', async () => {
    await append('decisions', '## Poll every minute')
    await append(SESSION, 'first half of the day')
    const decisions = await read('decisions.md')
    const session = await read(`${SESSION}.md`)
    const index = await read('index.md')

    failHalfWay('decisions.md')
    await expect(append('decisions', '## Wake on events')).rejects.toThrow('ENOSPC')
    vi.restoreAllMocks()
    expect(await read('decisions.md')).toBe(decisions)

    failHalfWay('abcdef12.md')
    await expect(append(SESSION, 'second half')).rejects.toThrow('ENOSPC')
    vi.restoreAllMocks()
    expect(await read(`${SESSION}.md`)).toBe(session)

    failHalfWay('index.md')
    await expect(regenerateIndex(dir, NOW)).rejects.toThrow('ENOSPC')
    vi.restoreAllMocks()
    expect(await read('index.md')).toBe(index)

    expect(await temps(dir)).toEqual([])
  })

  it('a new page that fails half way is no page at all', async () => {
    await append('decisions', '## Seed')
    const before = await filesUnder(dir)

    failHalfWay('2026-11-02-abcdef12.md')
    await expect(append(SESSION, 'a digest')).rejects.toThrow('ENOSPC')
    vi.restoreAllMocks()

    failHalfWay('gotcha-')
    await expect(
      append('pages/gotcha-new', 'it bites', { title: 'Sharp edge', evidence: ['[[decisions]]'] })
    ).rejects.toThrow('ENOSPC')
    vi.restoreAllMocks()

    expect(await filesUnder(dir)).toEqual(before)
  })

  it('a scaffold that fails half way leaves no half page', async () => {
    failHalfWay('decisions.md')
    await expect(append('hot', 'where we are')).rejects.toThrow('ENOSPC')
    vi.restoreAllMocks()
    expect((await filesUnder(dir)).filter((f) => f.includes('decisions'))).toEqual([])
  })

  it('a card write that fails half way keeps the old card', async () => {
    const folder = path.join(root, 'repo')
    await fs.mkdir(folder)
    await createCardFile(folder, 'T1-card', '---\nid: T1\nstatus: backlog\n---\nbody\n')
    const file = path.join(folder, '.harnu', 'memory', 'roadmap', 'T1-card.md')
    const before = await fs.readFile(file, 'utf8')

    failHalfWay('T1-card.md')
    expect(await writeCardFields(folder, 'T1-card', { status: 'ready' })).toMatchObject({
      ok: false
    })
    expect((await createCardFile(folder, 'T2-card', '---\nid: T2\n---\nbody')).ok).toBe(true)
    vi.restoreAllMocks()

    failHalfWay('T3-card.md')
    expect((await createCardFile(folder, 'T3-card', '---\nid: T3\n---\nbody')).ok).toBe(false)
    vi.restoreAllMocks()

    expect(await fs.readFile(file, 'utf8')).toBe(before)
    expect((await fs.readdir(path.dirname(file))).sort()).toEqual(['T1-card.md', 'T2-card.md'])
  })

  it('a temporary file never shows, and an old one is removed by the next write there', async () => {
    const folder = path.join(root, 'repo')
    await fs.mkdir(folder)
    const { memoryDir } = await resolveMemoryLocation(folder)
    dir = memoryDir
    await append('decisions', '## Poll every minute')
    const young = path.join(dir, 'sessions', `.${path.basename(SESSION)}.md.7.${uuid(1)}.tmp`)
    const old = path.join(dir, LEFTOVER)
    const operators = path.join(dir, '.notes.tmp')
    await fs.writeFile(young, 'UNSEEN half digest')
    await fs.writeFile(old, 'UNSEEN half page')
    await fs.writeFile(operators, 'mine')
    const hourAgo = new Date(Date.now() - 2 * 3_600_000)
    await fs.utimes(old, hourAgo, hourAgo)
    await fs.utimes(operators, hourAgo, hourAgo)

    await regenerateIndex(dir, NOW)
    expect(await read('index.md')).not.toContain('tmp')
    expect((await queryMemory(dir, 'UNSEEN')).matches).toEqual([])
    expect((await readMemoryForFolder(folder)).timeline).toEqual([])
    expect(await hasSessionDigest(dir, 'abcdef12-0000-0000-0000-000000000000')).toBe(false)

    // The next run of the app: a memory is swept again only after a while.
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 365 * 86_400_000)
    await append('decisions', '## Wake on events')
    await append(SESSION, 'a digest')
    const left = await temps(dir)
    expect(left).not.toContain(LEFTOVER)
    expect(left).toContain('.notes.tmp')
  })

  it('the temporary file a card write leaves behind is removed too', async () => {
    const folder = path.join(root, 'repo')
    await fs.mkdir(folder)
    await createCardFile(folder, 'T1-card', '---\nid: T1\nstatus: backlog\n---\nbody\n')
    const roadmap = path.join(folder, '.harnu', 'memory', 'roadmap')
    const names = ['T1-card.md.harnu-tmp-7-1.tmp', 'T1-card.md.harnu-tmp-7-2']
    const hourAgo = new Date(Date.now() - 2 * 3_600_000)
    for (const name of names) {
      await fs.writeFile(path.join(roadmap, name), 'half a card')
      await fs.utimes(path.join(roadmap, name), hourAgo, hourAgo)
    }

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 15 * 60_000)
    await writeCardFields(folder, 'T1-card', { status: 'ready' })

    expect(await fs.readdir(roadmap)).toEqual(['T1-card.md'])
  })

  it('a temporary file another instance may still be writing is left alone', async () => {
    await append('decisions', '## Seed')
    const young = `.hot.md.7.${uuid(2)}.tmp`
    await fs.writeFile(path.join(dir, young), 'in flight')

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 15 * 60_000)
    await append('decisions', '## Another')

    expect(await temps(dir)).toEqual([young])
  })
})

/** A UUID nobody else has, built at run time. */
function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

/** `dir/file` replaced by a link to `root/elsewhere/<name>`, holding what the file held. */
async function linkAway(file: string): Promise<string> {
  const at = path.join(dir, file)
  const target = path.join(root, 'elsewhere', file.replace(/\//g, '-'))
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.rename(at, target)
  await fs.symlink(path.relative(path.dirname(at), target), at)
  return target
}

const isLink = async (file: string): Promise<boolean> =>
  (await fs.lstat(path.join(dir, file))).isSymbolicLink()

const modeOf = async (file: string): Promise<number> => (await fs.stat(file)).mode & 0o777

describe('AC-2', () => {
  it('links, modes and names survive', async () => {
    await append('decisions', '## Poll every minute')
    await append(SESSION, 'first half')
    await writeHandoffPage({ memoryDir: dir, now: NOW, build: () => '# hot\n' })

    const pages = ['decisions.md', `${SESSION}.md`, 'hot.md', 'index.md']
    const targets: string[] = []
    for (const page of pages) {
      const target = await linkAway(page)
      await fs.chmod(target, 0o600)
      targets.push(target)
    }

    await append('decisions', '## Wake on events')
    await append(SESSION, 'second half')
    await writeHandoffPage({ memoryDir: dir, now: NOW, build: () => '# hot again\n' })

    for (const page of pages) expect(await isLink(page), page).toBe(true)
    for (const target of targets) expect(await modeOf(target), target).toBe(0o600)
    expect(await fs.readFile(targets[0], 'utf8')).toContain('## Wake on events')
    expect(await fs.readFile(targets[1], 'utf8')).toContain('second half')
    expect(await fs.readFile(targets[2], 'utf8')).toBe('# hot again\n')
    expect(await temps(root)).toEqual([])
  })

  it('a link to a page not made yet is written through, not replaced', async () => {
    await append('decisions', '## Seed')
    const target = path.join(root, 'elsewhere', 'digest.md')
    await fs.mkdir(path.dirname(target))
    await fs.symlink(target, path.join(dir, `${SESSION}.md`))

    await append(SESSION, 'through the link')

    expect(await isLink(`${SESSION}.md`)).toBe(true)
    expect(await fs.readFile(target, 'utf8')).toContain('through the link')
  })

  it('a card keeps its link and mode, through a field and a body write', async () => {
    const folder = path.join(root, 'repo')
    await fs.mkdir(folder)
    await createCardFile(folder, 'T1-card', '---\nid: T1\nstatus: backlog\n---\nbody\n')
    dir = path.join(folder, '.harnu', 'memory')
    const target = await linkAway('roadmap/T1-card.md')
    await fs.chmod(target, 0o600)

    await writeCardFields(folder, 'T1-card', { status: 'ready' })
    await replaceCardBodyCore(folder, 'T1-card', 'a new body')
    await append('roadmap/T1-card', 'a note')

    expect(await isLink('roadmap/T1-card.md')).toBe(true)
    expect(await modeOf(target)).toBe(0o600)
    const card = await fs.readFile(target, 'utf8')
    expect(card).toContain('status: ready')
    expect(card).toContain('a new body')
    expect(card).toContain('a note')
  })

  it('a rollup page keeps its mode', async () => {
    await append('decisions', '## Seed')
    await updateRollupPage(dir, '2026-W44', () => 'one\n')
    const file = path.join(dir, 'sessions', 'rollup-2026-W44.md')
    await fs.chmod(file, 0o600)
    await updateRollupPage(dir, '2026-W44', () => 'two\n')
    expect(await modeOf(file)).toBe(0o600)
  })

  // Root writes a read-only file anyway, and so has nothing to refuse.
  it.skipIf(process.getuid?.() === 0)('a page made read-only is not replaced', async () => {
    await append('decisions', '## Seed')
    const file = path.join(dir, 'decisions.md')
    const before = await read('decisions.md')
    await fs.chmod(file, 0o400)

    await expect(append('decisions', '## Another')).rejects.toThrow('EACCES')
    expect(await read('decisions.md')).toBe(before)
  })

  for (const links of ['with', 'without'] as const) {
    it(`two typed pages of one title never replace each other, ${links} hard links`, async () => {
      if (links === 'without') {
        vi.spyOn(fs, 'link').mockRejectedValue(
          Object.assign(new Error('EPERM: no hard links here'), { code: 'EPERM' })
        )
      }
      await append('decisions', '## Seed')
      // A file the index of names does not know of yet: only the create itself can see it.
      await fs.mkdir(path.join(dir, 'pages'), { recursive: true })
      const readdir = fs.readdir.bind(fs)
      const typed = (body: string) =>
        append('pages/gotcha-new', body, { title: 'Sharp edge', evidence: ['[[decisions]]'] })
      const first = await typed('first body')
      vi.spyOn(fs, 'readdir').mockImplementation((async (at: string, options?: object) =>
        String(at).endsWith('pages') ? [] : readdir(at, options as never)) as typeof fs.readdir)
      const second = await typed('second body')
      vi.restoreAllMocks()

      if (!first.ok || !second.ok) throw new Error('setup')
      expect(second.file).not.toBe(first.file)
      expect(await read(first.file)).toContain('first body')
      expect(await read(second.file)).toContain('second body')
      expect(await temps(dir)).toEqual([])
    })
  }

  it('a 0-byte digest page does not count as a digest, and the next write fills it', async () => {
    const id = 'abcdef12-0000-0000-0000-000000000000'
    await append('decisions', '## Seed')
    await fs.writeFile(path.join(dir, `${SESSION}.md`), '')
    expect(await hasSessionDigest(dir, id)).toBe(false)
    expect(await listDigestNames(dir)).toEqual([])

    await append(SESSION, 'a digest at last')
    expect(await hasSessionDigest(dir, id)).toBe(true)
    expect(await listDigestNames(dir)).toEqual(['2026-11-02-abcdef12.md'])
  })
})

describe('the notes the history listens to', () => {
  let resolved: string[]
  let written: string[]
  let off: () => void

  beforeEach(() => {
    resolved = []
    written = []
    off = onMemoryNote({ resolved: (d) => resolved.push(d), written: (d) => written.push(d) })
  })
  afterEach(() => off())

  /** `run` tells of exactly the memory `at`. */
  async function notes(at: string, run: () => Promise<unknown>): Promise<void> {
    written.length = 0
    await run()
    expect([...new Set(written)]).toEqual([at])
  }

  it('a memory is told of once, when it is first resolved, to a late listener too', async () => {
    const folder = path.join(root, 'repo')
    await fs.mkdir(folder)
    const { memoryDir } = await resolveMemoryLocation(folder)
    await resolveMemoryLocation(folder)
    expect(resolved.filter((d) => d === memoryDir)).toEqual([memoryDir])

    const late: string[] = []
    onMemoryNote({ resolved: (d) => late.push(d) })()
    expect(late).toContain(memoryDir)
  })

  it('the memory store tells of every page write, and of none that failed', async () => {
    await notes(dir, () => append('decisions', '## One'))
    await notes(dir, () => append(SESSION, 'a digest'))
    await notes(dir, () =>
      append('pages/gotcha-new', 'it bites', { title: 'Sharp edge', evidence: ['[[decisions]]'] })
    )
    await notes(dir, () => writeHandoffPage({ memoryDir: dir, now: NOW, build: () => '# hot\n' }))
    await notes(dir, () => updateRollupPage(dir, '2026-W44', () => 'week\n'))

    written.length = 0
    await writeHandoffPage({ memoryDir: dir, now: NOW, build: () => null })
    failHalfWay('decisions.md')
    await expect(append('decisions', '## Two')).rejects.toThrow('ENOSPC')
    expect(written).toEqual([])
  })

  it('the runner tells of a line added to its proposal log', async () => {
    await notes(dir, () => appendLines(dir, [{ id: 'p-20261102-1', state: 'rejected' }]))
  })

  it('the card writer tells of each write, removal and restore', async () => {
    const folder = path.join(root, 'repo')
    await fs.mkdir(folder)
    const at = path.join(folder, '.harnu', 'memory')
    await notes(at, () => createCardFile(folder, 'T1-card', '---\nid: T1\n---\nbody\n'))
    await notes(at, () => writeCardFields(folder, 'T1-card', { status: 'ready' }))
    await notes(at, () => replaceCardBodyCore(folder, 'T1-card', 'a new body'))
    await notes(at, () => archiveCardFile(folder, 'T1-card'))
    await notes(at, () => restoreCardFile(folder, 'T1-card'))
    await notes(at, () => deleteCardFile(folder, 'T1-card'))
  })

  it('the global store tells of a proposal, a reject, an accept and a retire', async () => {
    const home = path.join(root, 'home')
    const global = path.join(home, '.harnu', 'memory')
    const checkout = path.join(root, 'zebra')
    await fs.mkdir(checkout, { recursive: true })
    await fs.mkdir(home, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: checkout })
    const memoryDir = path.join(checkout, '.harnu', 'memory')
    const propose = async (title: string): Promise<string> => {
      const made = await appendMemoryEntry({
        memoryDir,
        page: 'pages/rule-new',
        entry: 'Finish the new text before it takes the old title.',
        author: 'agent',
        title,
        evidence: ['[[decisions]]'],
        now: NOW
      })
      if (!made.ok) throw new Error(made.detail)
      written.length = 0
      const res = await proposeGlobalPage(global, {
        page: made.page,
        memoryDir,
        checkout,
        home,
        proposedBy: 'agent',
        now: new Date(NOW)
      })
      if (!res.ok) throw new Error(res.detail)
      return res.proposalId
    }

    let id = ''
    const proposed = async (title: string): Promise<void> => {
      id = await propose(title)
      expect([...new Set(written)]).toEqual([global])
    }
    await proposed('Whole or nothing')
    await notes(global, () => rejectProposal(global, id))
    await proposed('Swap at the very end')
    let page = ''
    await notes(global, async () => {
      const res = await acceptProposal(global, id, { now: new Date(NOW), home })
      if (!res.ok) throw new Error(res.detail)
      page = res.page
    })
    const accepted = path.join(global, `${page.slice('global/'.length)}.md`)
    expect((await fs.stat(accepted)).mode & 0o777).toBe(0o600)
    await notes(global, () => retireGlobalPage(global, page))
  })
})

/** A typed page, and the `id:` it was given. */
async function typedPage(
  title: string,
  extra: Record<string, unknown> = {}
): Promise<{ file: string; page: string; id: string }> {
  const res = await append('pages/gotcha-new', `${title} body`, {
    title,
    evidence: ['[[decisions]]'],
    ...extra
  })
  if (!res.ok || !res.entryId) throw new Error('setup')
  return { file: res.file, page: res.page, id: res.entryId }
}

const textAt = (file: string): Promise<string | null> => fs.readFile(file, 'utf8').catch(() => null)

describe('delta 1 · a link is followed as the file system follows it', () => {
  /** `memory/hop` links to `far/deep`, so `hop/..` is `far/`, not `memory/`. */
  for (const form of ['relative', 'absolute'] as const) {
    for (const there of ['a page that is there', 'a page not made yet'] as const) {
      it(`${form} link through a linked folder and "..", to ${there}`, async () => {
        await append('decisions', '## Seed')
        const far = path.join(root, 'far')
        await fs.mkdir(path.join(far, 'deep'), { recursive: true })
        await fs.symlink(path.join(far, 'deep'), path.join(dir, 'hop'))
        await fs.writeFile(path.join(dir, 'dec.md'), 'BYSTANDER\n')
        if (there === 'a page that is there') {
          await fs.writeFile(path.join(far, 'dec.md'), '# real page\n')
        }
        const link = path.join(dir, 'decisions.md')
        await fs.rm(link)
        await fs.symlink(form === 'relative' ? 'hop/../dec.md' : `${dir}/hop/../dec.md`, link)

        await append('decisions', '## Through the hop')

        expect(await textAt(path.join(far, 'dec.md'))).toContain('## Through the hop')
        expect(await read('dec.md')).toBe('BYSTANDER\n')
        expect(await isLink('decisions.md')).toBe(true)
      })
    }
  }

  for (const there of ['a page that is there', 'a page not made yet'] as const) {
    it(`a relative link in a linked folder counts from where the folder is, to ${there}`, async () => {
      await append('decisions', '## Seed')
      const far = path.join(root, 'far')
      await fs.mkdir(path.join(far, 'sessions'), { recursive: true })
      await fs.rm(path.join(dir, 'sessions'), { recursive: true })
      await fs.symlink(path.join(far, 'sessions'), path.join(dir, 'sessions'))
      await fs.symlink('../kept.md', path.join(dir, `${SESSION}.md`))
      if (there === 'a page that is there') await fs.writeFile(path.join(far, 'kept.md'), 'old\n')

      await append(SESSION, 'where the folder really is')

      expect(await textAt(path.join(far, 'kept.md'))).toContain('where the folder really is')
      expect(await textAt(path.join(dir, 'kept.md'))).toBeNull()
    })
  }
})

// Root writes a read-only file anyway, and so has nothing to refuse.
describe.skipIf(process.getuid?.() === 0)('delta 1 · who may write is as it was', () => {
  const readOnly = (file: string): Promise<void> => fs.chmod(path.join(dir, file), 0o444)

  it('an append to a read-only page is refused, and nothing changes', async () => {
    await append('decisions', '## Seed')
    await append(SESSION, 'a digest')
    for (const [page, file] of [
      [SESSION, `${SESSION}.md`],
      ['hot', 'hot.md']
    ]) {
      const before = await read(file)
      await readOnly(file)
      await expect(append(page, 'more')).rejects.toThrow('EACCES')
      expect(await read(file)).toBe(before)
      await fs.chmod(path.join(dir, file), 0o644)
    }
  })

  it('a read-only index.md still refuses the append before anything lands', async () => {
    await append('decisions', '## Seed')
    const before = await read('decisions.md')
    await readOnly('index.md')
    await expect(append('decisions', '## Once')).rejects.toThrow('EACCES')
    expect(await read('decisions.md')).toBe(before)
  })

  it('a read-only card is still written, and stays read-only', async () => {
    const folder = path.join(root, 'repo')
    await fs.mkdir(folder)
    await createCardFile(folder, 'T1-card', '---\nid: T1\nstatus: backlog\n---\nbody\n')
    dir = path.join(folder, '.harnu', 'memory')
    await append('decisions', '## Seed')
    await readOnly('roadmap/T1-card.md')

    expect((await writeCardFields(folder, 'T1-card', { status: 'ready' })).ok).toBe(true)
    expect((await replaceCardBodyCore(folder, 'T1-card', 'a new body')).ok).toBe(true)
    expect((await append('roadmap/T1-card', 'a note')).ok).toBe(true)

    const card = await read('roadmap/T1-card.md')
    for (const part of ['status: ready', 'a new body', 'a note']) expect(card).toContain(part)
    expect(await modeOf(path.join(dir, 'roadmap', 'T1-card.md'))).toBe(0o444)
  })

  it('a read-only page is still marked superseded or retracted', async () => {
    const decision = await append('decisions', '## Old decision')
    if (!decision.ok) throw new Error('setup')
    const old = await typedPage('Old gotcha')
    await readOnly('decisions.md')
    await readOnly(old.file)

    await typedPage('Replaces a decision', { supersedes: decision.entryId })
    const next = await typedPage('Replaces a page', { supersedes: old.id })
    expect(await read('decisions.md')).toContain('superseded_by=')
    expect(await read(old.file)).toContain(`superseded_by: ${next.id}`)
    expect(await retractTypedPage(dir, old.page, NOW)).toBe(true)
    expect(await read(old.file)).toContain('retracted:')
  })

  it('a read-only rollup, hot.md for the handoff and a page of the runner are still rewritten', async () => {
    await append('decisions', '## Seed')
    await updateRollupPage(dir, '2026-W44', () => 'one\n')
    await readOnly('sessions/rollup-2026-W44.md')
    await readOnly('hot.md')
    const page = await typedPage('A gotcha')
    await readOnly(page.file)

    await updateRollupPage(dir, '2026-W44', () => 'two\n')
    await writeHandoffPage({ memoryDir: dir, now: NOW, build: () => '# handoff\n' })
    await rewritePage(dir, path.join(dir, page.file), 'rewritten\n')

    expect(await read('sessions/rollup-2026-W44.md')).toBe('two\n')
    expect(await read('hot.md')).toBe('# handoff\n')
    expect(await read(page.file)).toBe('rewritten\n')
  })

  it('a folder with no write right fails the append, and the caller is told', async () => {
    await append('decisions', '## Seed')
    const before = await read('decisions.md')
    await fs.chmod(dir, 0o555)
    try {
      await expect(append('decisions', '## Once')).rejects.toThrow('EACCES')
    } finally {
      await fs.chmod(dir, 0o755)
    }
    expect(await read('decisions.md')).toBe(before)
  })
})

describe('delta 1 · a write that landed is not reported as failed', () => {
  it('an index that fails after the page is logged, and the write is reported as done', async () => {
    await append('decisions', '## Seed')
    const old = await typedPage('Old gotcha')
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})

    failHalfWay('index.md')
    expect((await append('decisions', '## Once')).ok).toBe(true)
    const made = await typedPage('A second gotcha')
    expect(await retractTypedPage(dir, made.page, NOW + 86_400_000)).toBe(true)
    await expect(
      writeHandoffPage({ memoryDir: dir, now: NOW + 86_400_000, build: () => '# handoff\n' })
    ).resolves.toBe('# handoff\n')
    await fs.writeFile(path.join(dir, old.file), await read(old.file))
    await expect(finishSupersede(dir, old.id, made.id)).resolves.toBeUndefined()

    expect((await read('decisions.md')).match(/## Once/g)).toHaveLength(1)
    expect(warned.mock.calls.flat().join(' ')).toContain('index.md was not updated')
  })
})

describe('delta 1 · only our temporary files are swept, and no trigger hears them', () => {
  const theirs = [
    `.report.xlsx.${uuid(3)}.tmp`,
    `.${uuid(4)}.tmp`,
    'export.harnu-tmp-2-3',
    'mine.tmp'
  ]
  const hourAgo = new Date(Date.now() - 2 * 3_600_000)
  async function plant(at: string, names: string[]): Promise<void> {
    for (const name of names) {
      await fs.writeFile(path.join(at, name), 'x')
      await fs.utimes(path.join(at, name), hourAgo, hourAgo)
    }
  }

  it('leaves another program its temporary files, and behind a link takes only its own', async () => {
    await append('decisions', '## Seed')
    const outside = path.join(root, 'their-notes')
    await fs.mkdir(outside)
    await fs.rename(path.join(dir, 'decisions.md'), path.join(outside, 'dec.md'))
    await fs.symlink(path.join(outside, 'dec.md'), path.join(dir, 'decisions.md'))
    const otherPage = `.other.md.7.${uuid(5)}.tmp`
    const ownPage = `.dec.md.7.${uuid(6)}.tmp`
    await plant(dir, theirs)
    await plant(outside, [...theirs, otherPage, ownPage])

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 15 * 60_000)
    await append('decisions', '## Another')

    expect((await temps(dir)).sort()).toEqual(theirs.filter((n) => n.endsWith('.tmp')).sort())
    const left = await fs.readdir(outside)
    expect(left).not.toContain(ownPage)
    for (const name of [...theirs, otherPage]) expect(left, name).toContain(name)
  })

  it('a file trigger on the memory does not fire for a temporary file of ours', () => {
    const at = '.harnu/memory'
    for (const name of [`.decisions.md.7.${uuid(7)}.tmp`, 'roadmap/T1-card.md.harnu-tmp-7-1.tmp']) {
      expect(fileTriggerMatches(at, `${at}/${name}`), name).toBe(false)
    }
    expect(fileTriggerMatches(at, `${at}/decisions.md`)).toBe(true)
    expect(fileTriggerMatches(at, `${at}/.notes.tmp`)).toBe(true)
  })
})

describe('delta 1 · what the next slice and the criteria lean on', () => {
  it('the runner, a retract, a finished supersede, an archived digest and a move each tell', async () => {
    await append('decisions', '## Seed')
    await append(SESSION, 'a digest')
    const old = await typedPage('Old gotcha')
    const next = await typedPage('New gotcha')
    const other = await typedPage('Third gotcha')
    const written: string[] = []
    const off = onMemoryNote({ written: (d) => written.push(d) })
    const told = async (at: string, run: () => Promise<unknown>): Promise<void> => {
      written.length = 0
      await run()
      expect([...new Set(written)]).toEqual([at])
    }
    try {
      await told(dir, () => rewritePage(dir, path.join(dir, other.file), 'rewritten\n'))
      await told(dir, () => finishSupersede(dir, old.id, next.id))
      await told(dir, () => retractTypedPage(dir, next.page, NOW))
      await readyArchive(dir)
      const stem = SESSION.slice('sessions/'.length)
      await told(dir, () => archiveDigest(dir, stem, stem))
      const to = path.join(root, 'moved')
      await told(to, () => moveMemoryDir(dir, to))
    } finally {
      off()
    }
  })

  it('a card create never writes over a card, with hard links or without', async () => {
    const folder = path.join(root, 'repo')
    await fs.mkdir(folder)
    await createCardFile(folder, 'T1-card', 'first\n')
    dir = path.join(folder, '.harnu', 'memory')
    expect((await createCardFile(folder, 'T1-card', 'second\n')).ok).toBe(false)
    noHardLinks()
    expect((await createCardFile(folder, 'T1-card', 'third\n')).ok).toBe(false)
    expect(await read('roadmap/T1-card.md')).toBe('first\n')
  })

  it('without hard links, a new page that fails half way leaves no file', async () => {
    const folder = path.join(root, 'repo')
    await fs.mkdir(folder)
    await createCardFile(folder, 'T0-card', 'first\n')
    noHardLinks()
    // Only the create in place: the file written aside holds the name, it is not the name.
    const real = fs.writeFile.bind(fs)
    vi.spyOn(fs, 'writeFile').mockImplementation(async (file, data, options) => {
      if (path.basename(String(file)) !== 'T1-card.md') return real(file, data, options)
      await real(file, 'ha', options)
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
    })
    expect((await createCardFile(folder, 'T1-card', 'whole\n')).ok).toBe(false)
    const roadmap = path.join(folder, '.harnu', 'memory', 'roadmap')
    expect(await fs.readdir(roadmap)).toEqual(['T0-card.md'])
  })

  it('a page keeps its setgid bit', async () => {
    await append('decisions', '## Seed')
    const file = path.join(dir, 'decisions.md')
    await fs.chmod(file, 0o2660)
    await append('decisions', '## Another')
    expect((await fs.stat(file)).mode & 0o7777).toBe(0o2660)
  })
})

/** A file system that cannot make a hard link. */
function noHardLinks(): void {
  vi.spyOn(fs, 'link').mockRejectedValue(
    Object.assign(new Error('EPERM: no hard links here'), { code: 'EPERM' })
  )
}
