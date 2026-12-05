import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { __resetHeaderCacheForTests, type FoldersChunk } from '../src/main/claude-reader'
import { encodePathToSlug as pathToSlug } from '../src/shared/claude-slug'
import {
  getFleetFolders,
  openFoldersStream,
  setPinnedPathsProvider,
  __setRootDirForTests,
  __resetFleetModelForTests,
  __setCompletionDepsForTests
} from '../src/main/fleet-model'
import { realTmpdir } from './helpers/tmp'

/**
 * S-2 streamed folders (spec 2026-12-01-fast-cold-boot, AC-11, AC-13, AC-18, AC-23). Real fixture
 * roots: the scan under test is the one production runs, only the root differs. A "slow late slug"
 * is a slug whose directory listing waits on a gate the test opens, so a chunk that must arrive
 * before the end of the scan can be observed while the scan is provably still running.
 */

const SLUG_RE = /[^a-zA-Z0-9]/g
/** The encoding Claude Code writes, restated here so the fixture does not lean on the code under test. */
const slugOf = (cwd: string): string => cwd.replace(SLUG_RE, '-')

let root: string
let gate: Promise<void>
let release: () => void
let gatedSlugs: Set<string>
let readdirSpy: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  __resetHeaderCacheForTests()
  await __resetFleetModelForTests()
  root = await fs.mkdtemp(join(realTmpdir(), 'harnu-stream-'))
  __setRootDirForTests(root)
  // The completion job is S-1's business; keep it out of these scans.
  __setCompletionDepsForTests({ autoStart: false })
  gatedSlugs = new Set()
  gate = new Promise<void>((r) => {
    release = r
  })
  const real = fs.readdir.bind(fs)
  readdirSpy = vi.spyOn(fs, 'readdir').mockImplementation(((p: string, o?: unknown) => {
    const name = String(p).split('/').pop() ?? ''
    if (gatedSlugs.has(name)) return gate.then(() => real(p, o as never))
    return real(p, o as never)
  }) as never)
})
afterEach(async () => {
  release()
  readdirSpy.mockRestore()
  setPinnedPathsProvider(null)
  await __resetFleetModelForTests()
  await fs.rm(root, { recursive: true, force: true })
})

function line(sid: string, cwd: string): string {
  return (
    JSON.stringify({
      type: 'user',
      sessionId: sid,
      cwd,
      gitBranch: '',
      entrypoint: 'cli',
      isSidechain: false,
      message: { role: 'user', content: `hello from ${cwd}` },
      uuid: `${sid}-u1`,
      timestamp: '2026-12-01T00:00:00.000Z'
    }) + '\n'
  )
}

/** One slug with one transcript, its directory mtime `ageSec` seconds in the past (newest slug = smallest age). */
async function addSlug(cwd: string, ageSec: number): Promise<string> {
  const slug = slugOf(cwd)
  const dir = join(root, slug)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(join(dir, `s-${slug}.jsonl`), line(`s-${slug}`, cwd))
  const t = new Date(Date.now() - ageSec * 1000)
  await fs.utimes(join(dir, `s-${slug}.jsonl`), t, t) // slugs rank by transcript activity
  await fs.utimes(dir, t, t)
  return slug
}

/** `n` slugs `/w/p01`…: p01 is the newest slug, p<n> the oldest. */
async function addMany(n: number): Promise<string[]> {
  const cwds: string[] = []
  for (let i = 1; i <= n; i++) {
    const cwd = `/w/p${String(i).padStart(2, '0')}`
    cwds.push(cwd)
    await addSlug(cwd, i * 10)
  }
  return cwds
}

const pathsOf = (c: FoldersChunk): string[] => c.folders.map((f) => f.path).sort()

describe('S-2 folders:chunk (spec 2026-12-01-fast-cold-boot)', () => {
  it('first chunk before the scan ends', async () => {
    const cwds = await addMany(25)
    // The five oldest slugs are slow: the first chunk (20 newest, D-4) must not wait for them.
    for (const c of cwds.slice(20)) gatedSlugs.add(slugOf(c))

    const chunks: FoldersChunk[] = []
    let result: Awaited<ReturnType<typeof openFoldersStream>> | null = null
    const run = openFoldersStream((c) => chunks.push(c)).then((r) => (result = r))

    await vi.waitFor(() => expect(chunks.length).toBeGreaterThanOrEqual(1), { timeout: 4000 })
    expect(result).toBeNull() // the scan is still running
    expect(chunks[0].seq).toBe(1)
    expect(pathsOf(chunks[0])).toEqual(cwds.slice(0, 20).sort())

    release()
    await run
    // `folders:load` still resolves with the complete list, whatever the chunks held.
    expect(result!.ok).toBe(true)
    expect(result!.folders.map((f) => f.path).sort()).toEqual([...cwds].sort())
    const streamed = new Set(chunks.flatMap(pathsOf))
    expect([...streamed].sort()).toEqual([...cwds].sort())
    expect(chunks.map((c) => c.seq)).toEqual(chunks.map((_, i) => i + 1))
  })

  it('late subscriber is replayed', async () => {
    const cwds = await addMany(25)
    for (const c of cwds.slice(20)) gatedSlugs.add(slugOf(c))

    const first: FoldersChunk[] = []
    const runA = openFoldersStream((c) => first.push(c))
    await vi.waitFor(() => expect(first.length).toBeGreaterThanOrEqual(1), { timeout: 4000 })

    // A second folders:load that starts after the boot scan began.
    const late: FoldersChunk[] = []
    const runB = openFoldersStream((c) => late.push(c))
    // Replayed at once: the chunks emitted so far, in their original order.
    expect(late.map((c) => c.seq)).toEqual(first.map((c) => c.seq))
    expect(pathsOf(late[0])).toEqual(pathsOf(first[0]))

    release()
    const [a, b] = await Promise.all([runA, runB])
    // Then the live ones, with no gap and no duplicate.
    expect(late.map((c) => c.seq)).toEqual(first.map((c) => c.seq))
    expect(late.map((c) => c.seq)).toEqual(late.map((_, i) => i + 1))
    expect(b.folders).toBe(a.folders) // both resolve with the one sealed list

    // After the seal a folders:load is a plain model read: nothing to replay.
    const after: FoldersChunk[] = []
    const c = await openFoldersStream((x) => after.push(x))
    expect(after).toEqual([])
    expect(c.folders).toBe(a.folders)
  })

  it('a failed scan never wipes the sidebar', async () => {
    // ENOENT is a machine with no Claude data yet: an empty list, and the onboarding.
    __setRootDirForTests(join(root, 'does-not-exist'))
    const missing = await openFoldersStream(() => {})
    expect(missing).toEqual({ folders: [], ok: true })

    // Any other readdir error (here ENOTDIR: the root is a file) is a failure: done carries ok: false.
    await __resetFleetModelForTests()
    __setCompletionDepsForTests({ autoStart: false })
    const file = join(root, 'a-file')
    await fs.writeFile(file, 'x')
    __setRootDirForTests(file)
    const chunks: FoldersChunk[] = []
    const failed = await openFoldersStream((c) => chunks.push(c))
    expect(failed.ok).toBe(false)
    expect(failed.folders).toEqual([])
    expect(chunks).toEqual([])
    // Main's consumers still get an answer (the never-throws contract), they just never see a chunk.
    expect(await getFleetFolders()).toEqual([])
  })

  it('first chunk ranks slugs by transcript activity, not directory mtime', async () => {
    // 22 idle fillers, so only 20 of the 24 slugs fit in the first chunk.
    const cwds = await addMany(22)
    const setAges = async (cwd: string, dirAgeSec: number, fileAgeSec: number): Promise<void> => {
      const dir = join(root, slugOf(cwd))
      const file = join(dir, `s-${slugOf(cwd)}.jsonl`)
      const ft = new Date(Date.now() - fileAgeSec * 1000)
      await fs.utimes(file, ft, ft)
      const dt = new Date(Date.now() - dirAgeSec * 1000)
      await fs.utimes(dir, dt, dt)
    }
    // Fillers: files as old as their directories (10 s .. 220 s), i.e. every filler is younger than B's file.
    for (const [i, c] of cwds.entries()) await setAges(c, (i + 1) * 10, (i + 1) * 10)

    // A: a long-running session. Its directory has not changed for a month, but a transcript was appended a minute ago.
    const a = '/w/long-running'
    await addSlug(a, 1)
    await setAges(a, 30 * 86400, 60)
    // B: a newer directory (it changed 5 s ago) whose transcripts are idle for a day.
    const b = '/w/idle-but-new-dir'
    await addSlug(b, 1)
    await setAges(b, 5, 86400)

    const chunks: FoldersChunk[] = []
    // Hold the two oldest fillers (in the tail under either ranking) so the scan cannot end before chunk 1 is read.
    for (const c of cwds.slice(20)) gatedSlugs.add(slugOf(c))
    const run = openFoldersStream((c) => chunks.push(c))
    await vi.waitFor(() => expect(chunks.length).toBeGreaterThanOrEqual(1), { timeout: 4000 })
    const first = pathsOf(chunks[0])
    expect(first).toContain(a) // most recent transcript activity wins over the directory's age
    expect(first).not.toContain(b) // ...and a newer directory with idle transcripts does not
    expect(first).toHaveLength(20)
    release()
    await run
  })

  it('pinned slug encoding matches Claude directory names', async () => {
    // Shapes taken from real directory names under ~/.claude/projects (dot dirs, underscores, dots,
    // `.claude/worktrees`, spaces).
    const shapes: Array<[string, string]> = [
      ['/home/u/Workspace/org/proj', '-home-u-Workspace-org-proj'],
      ['/home/u/.cache/harnu-bakeoff/judge-cwd', '-home-u--cache-harnu-bakeoff-judge-cwd'],
      ['/home/u/.claude/skills', '-home-u--claude-skills'],
      [
        '/home/u/Workspace/org/proj/.claude/worktrees/card-PROJ-231',
        '-home-u-Workspace-org-proj--claude-worktrees-card-PROJ-231'
      ],
      ['/home/u/my_repo.v2', '-home-u-my-repo-v2'],
      ['/home/u/dir with space/x', '-home-u-dir-with-space-x']
    ]
    for (const [path, slug] of shapes) expect(pathToSlug(path)).toBe(slug)

    // A fixture tree built from those slugs: a pinned path resolves to its slug directory, so it
    // scans in the first chunk even when it is the oldest slug; a pinned path with no directory
    // falls back to newest-first.
    const cwds = await addMany(30)
    const oldestPinned = cwds[29]
    for (const c of cwds.slice(20, 29)) gatedSlugs.add(slugOf(c))
    setPinnedPathsProvider(async () => [oldestPinned, '/nowhere/at/all'])

    const chunks: FoldersChunk[] = []
    const run = openFoldersStream((c) => chunks.push(c))
    await vi.waitFor(() => expect(chunks.length).toBeGreaterThanOrEqual(1), { timeout: 4000 })
    expect(pathsOf(chunks[0])).toEqual([...cwds.slice(0, 20), oldestPinned].sort())
    release()
    const done = await run
    expect(done.folders).toHaveLength(30)
  })
})
