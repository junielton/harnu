import { afterAll, afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  ipcMain: { handle: (): void => {} }
}))

import type { HookTaskEvent } from '../src/main/detect/task-state-hub'
import { createHandoffWriter } from '../src/main/memory-handoff'
import {
  createDigestEngine,
  LONG_IDLE_MS,
  type DigestEngineDeps
} from '../src/main/mcp/digest-engine'
import { emptyFacts, type TranscriptFacts } from '../src/main/mcp/digest-transcript'
import { deriveTranscriptTruth } from '../src/main/transcript-truth'
import {
  buildTimeline,
  extractHotPreview,
  memoryDirFor,
  parseDigestMeta,
  parseProvenanceLine,
  renderProvenance,
  HOT_PREVIEW_MAX_LINES,
  type DigestFile
} from '../src/main/mcp/memory-core'

/**
 * T79 S3 — the pure memory-UI core: the folder-hover `hot.md` preview trim and
 * the session-digest timeline parse. Framework-free + side-effect-free (no
 * fs/clock) so the resolution/parse decisions are pinned here; the env shell
 * (`memory-store.ts`, `readMemoryForFolder`) only marshals the fs effect.
 */

// ---- extractHotPreview (the 1s hover cue) -----------------------------------

describe('extractHotPreview', () => {
  it('returns the snapshot of a real hot, dropping the trailing provenance stamp', () => {
    // A real hot after a `memory_append(page:hot)` replace: <snapshot> + stamp.
    const hot =
      'NOW: T79 S3 memory UI.\n\n' +
      '- hover-hot done\n- memory pane in progress\n\n' +
      '> provenance: author=human · at=2026-07-06 · branch=feat/t79-s3-memory-ui\n'
    const out = extractHotPreview(hot)
    expect(out).toContain('NOW: T79 S3 memory UI.')
    expect(out).toContain('- hover-hot done')
    expect(out).not.toContain('provenance')
  })

  it('strips the H1 title and the scaffold guidance blockquote, keeping the placeholder', () => {
    const seed =
      '# Harnu — hot (where we left off)\n' +
      '> ≤500 words · 1s resume cue · edit by hand or via memory_append(page:hot) (replace).\n\n' +
      '_(memory just created — no state recorded yet)_\n'
    const out = extractHotPreview(seed)
    expect(out).toBe('_(memory just created — no state recorded yet)_')
    expect(out).not.toContain('#')
    expect(out).not.toContain('≤500')
  })

  it('respects the max-lines cap', () => {
    const body = Array.from({ length: 20 }, (_, i) => `linha ${i + 1}`).join('\n')
    const out = extractHotPreview(body, 3)
    expect(out.split('\n')).toHaveLength(3)
    expect(out).toBe('linha 1\nlinha 2\nlinha 3')
  })

  it('defaults the cap to HOT_PREVIEW_MAX_LINES', () => {
    const body = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n')
    expect(extractHotPreview(body).split('\n')).toHaveLength(HOT_PREVIEW_MAX_LINES)
  })

  it('ignores YAML frontmatter', () => {
    const hot = '---\ntitle: x\n---\nreal content line\n'
    expect(extractHotPreview(hot)).toBe('real content line')
  })

  it('previews a derived page by what comes next, the branch, the PR and the last session', () => {
    const typed =
      '---\nkind: handoff\nschema: 1\nlocale: en\n---\n\n# Where we left off — feat/x · 2026-12-23\n\n' +
      '## Branch\n\n`feat/x` · 0 uncommitted files\n\n## Files touched\n\n- a.ts (+1 −0)\n\n' +
      '## Next action\n\n- Run the check\n\n## Last session\n\n> It is in. ([[sessions/x]])\n\n' +
      '## Notes\n\n<!-- harnu:notes:begin -->\n<!-- harnu:notes:end -->\n\n' +
      '> provenance: author=harnu · at=2026-12-23\n'
    expect(extractHotPreview(typed)).toBe(
      '- Run the check\n\n`feat/x` · 0 uncommitted files\n\n> It is in. ([[sessions/x]])'
    )
    expect(parseProvenanceLine(typed).author).toBe('harnu')
  })

  it('returns empty string when there is nothing but chrome', () => {
    expect(extractHotPreview('# only a title\n')).toBe('')
    expect(extractHotPreview('')).toBe('')
  })
})

// ---- parseProvenanceLine ----------------------------------------------------

describe('parseProvenanceLine', () => {
  it('round-trips renderProvenance', () => {
    const line = renderProvenance({
      author: 'agent',
      at: '2026-07-06',
      branch: 'feat/x',
      sessionId: 'abc123def456'
    })
    expect(parseProvenanceLine(line)).toEqual({
      author: 'agent',
      at: '2026-07-06',
      branch: 'feat/x',
      sessionId: 'abc123def456'
    })
  })

  it('finds the stamp among other lines and returns the first one', () => {
    const content =
      '# Digest\n\nsome text\n\n' +
      '> provenance: author=human · at=2026-07-01\n' +
      '> provenance: author=agent · at=2026-07-02\n'
    expect(parseProvenanceLine(content)).toEqual({ author: 'human', at: '2026-07-01' })
  })

  it('coerces an unknown author to agent (fail-closed vocabulary)', () => {
    expect(parseProvenanceLine('> provenance: author=robot · at=2026-07-06').author).toBe('agent')
  })

  it('returns {} when there is no stamp', () => {
    expect(parseProvenanceLine('# just a heading\nno stamp here')).toEqual({})
  })
})

// ---- parseDigestMeta --------------------------------------------------------

describe('parseDigestMeta', () => {
  it('parses date + short id from the filename and title from the first heading', () => {
    const content =
      '# Shipped the memory pane\n\nDid the thing.\n\n' +
      '> provenance: author=agent · at=2026-07-06 · branch=feat/t79 · session=abcd1234ef\n'
    const meta = parseDigestMeta('2026-07-06-abcd1234.md', content)
    expect(meta).toMatchObject({
      page: 'sessions/2026-07-06-abcd1234',
      file: 'sessions/2026-07-06-abcd1234.md',
      date: '2026-07-06',
      sessionShort: 'abcd1234',
      title: 'Shipped the memory pane',
      author: 'agent',
      branch: 'feat/t79',
      sessionId: 'abcd1234ef'
    })
  })

  it('falls back to the filename stem as the title when there is no heading', () => {
    const meta = parseDigestMeta('2026-07-06-deadbeef.md', 'no heading, just prose\n')
    expect(meta.title).toBe('2026-07-06-deadbeef')
  })

  it('still parses a hand-authored digest whose name breaks the convention', () => {
    const meta = parseDigestMeta('random-notes.md', '# Notes\n')
    expect(meta.date).toBe('')
    expect(meta.sessionShort).toBe('')
    expect(meta.page).toBe('sessions/random-notes')
    expect(meta.title).toBe('Notes')
  })

  it('parses the digest evidence token', () => {
    const digest = (kind: string): string =>
      `# Session abcd1234\n\n_Session \`abcd1234\` · branch \`main\` · ended · auto-digest · evidence: ${kind}_\n\n` +
      '## Evidence\n\n_Nothing to show._\n\n' +
      '> provenance: author=agent · at=2026-11-03 · branch=main · session=abcd1234ef\n'
    for (const kind of ['commits', 'no-commits', 'no-git', 'orphan'] as const) {
      expect(parseDigestMeta('2026-11-03-abcd1234.md', digest(kind)).evidence).toBe(kind)
    }
    // A header without a branch part reads the same.
    expect(
      parseDigestMeta(
        '2026-11-03-abcd1234.md',
        '# T\n\n_Session `abcd1234` · ended · auto-digest · evidence: no-git_\n'
      ).evidence
    ).toBe('no-git')

    // Undefined without the token: an older digest, an unknown kind, or a quoted look-alike.
    expect(
      parseDigestMeta(
        '2026-11-03-abcd1234.md',
        '# T\n\n_Session `abcd1234` · ended · auto-digest_\n'
      ).evidence
    ).toBeUndefined()
    expect(parseDigestMeta('2026-11-03-abcd1234.md', digest('mystery')).evidence).toBeUndefined()
    expect(
      parseDigestMeta(
        '2026-11-03-abcd1234.md',
        '# T\n\n> _Session `x` · evidence: no-git_\n\nplain prose · evidence: orphan_\n'
      ).evidence
    ).toBeUndefined()
    expect('evidence' in parseDigestMeta('2026-11-03-abcd1234.md', '# T\n')).toBe(false)
  })

  it('reads the latest evidence token of a page digested more than once', () => {
    const header = (kind: string): string =>
      `_Session \`abcd1234\` · ended · auto-digest · evidence: ${kind}_`
    const page = (...kinds: string[]): string =>
      '# Session abcd1234\n\n' +
      kinds
        .map(
          (k) =>
            `${header(k)}\n\n## Evidence\n\n_x_\n\n> provenance: author=agent · at=2026-11-03 · session=abcd1234ef\n`
        )
        .join('\n')
    // First digested without commits, later with commits: the later state shows.
    expect(parseDigestMeta('2026-11-03-abcd1234.md', page('no-commits', 'commits')).evidence).toBe(
      'commits'
    )
    expect(parseDigestMeta('2026-11-03-abcd1234.md', page('commits', 'no-commits')).evidence).toBe(
      'no-commits'
    )
    // A later digest of an older, token-less format does not erase an earlier token.
    expect(
      parseDigestMeta('2026-11-03-abcd1234.md', page('no-git') + '\n_Session `x` · ended_\n')
        .evidence
    ).toBe('no-git')
  })

  it('omits provenance fields when the stamp is absent', () => {
    const meta = parseDigestMeta('2026-07-06-aaaa1111.md', '# T\n\nbody\n')
    expect(meta.author).toBeUndefined()
    expect(meta.branch).toBeUndefined()
    expect(meta.sessionId).toBeUndefined()
  })
})

// ---- buildTimeline ----------------------------------------------------------

describe('buildTimeline', () => {
  const file = (name: string): DigestFile => ({ name, content: `# ${name}\n` })

  it('orders newest-first by filename date', () => {
    const files = [
      file('2026-07-01-aaaaaaaa.md'),
      file('2026-07-06-bbbbbbbb.md'),
      file('2026-07-03-cccccccc.md')
    ]
    expect(buildTimeline(files).map((d) => d.date)).toEqual([
      '2026-07-06',
      '2026-07-03',
      '2026-07-01'
    ])
  })

  it('breaks a same-day tie by filename descending (deterministic)', () => {
    const files = [file('2026-07-06-aaaa0001.md'), file('2026-07-06-zzzz9999.md')]
    expect(buildTimeline(files).map((d) => d.sessionShort)).toEqual(['zzzz9999', 'aaaa0001'])
  })

  it('is empty for no digests', () => {
    expect(buildTimeline([])).toEqual([])
  })
})

// ---- the handoff on the digest edges (memory U2) -----------------------------

const T0 = Date.parse('2026-12-23T12:00:00.000Z')
/** Taken before any test fakes the timers. */
const realSetTimeout = globalThis.setTimeout
const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const HANDOFF_MS = 30_000

const edge = (sessionId: string, event: string, taskState: string): HookTaskEvent =>
  ({ sessionId, event, taskState, ts: Date.now(), source: 'hook' }) as HookTaskEvent

describe('the handoff on digest edges', () => {
  const dirs: string[] = []
  let folder: string
  let logs: string[]
  let writes: { sessionId: string; done: Promise<void> }[]
  let digests: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(T0)
    folder = mkRealTmp('harnu-edges-')
    dirs.push(folder)
    userData.dir = join(folder, 'userData')
    mkdirSync(join(folder, 'work'))
    folder = join(folder, 'work')
    logs = []
    writes = []
  })
  afterEach(() => vi.useRealTimers())
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

  /** A session with no commit and too few turns to be digested, and the real handoff writer. */
  function engine(
    userTurns = 2,
    writeDigest: () => Promise<{ ok: boolean }> = async () => ({ ok: true })
  ): ReturnType<typeof createDigestEngine> {
    const writer = createHandoffWriter({
      now: () => Date.now(),
      locale: () => 'en',
      prs: async () => null,
      log: (m) => logs.push(m)
    })
    const facts: TranscriptFacts = { ...emptyFacts(), userTurns }
    digests = vi.fn(writeDigest)
    return createDigestEngine({
      resolveSession: async () => ({ transcriptPath: '/t/x.jsonl', folder }),
      readFacts: async () => ({ facts, offset: 1 }),
      readTruth: async () => deriveTranscriptTruth([]),
      gatherGit: async () => ({ kind: 'no-git' }),
      writeDigest: digests,
      writeHandoff: (dir, sessionId, opts) => {
        const done = writer(dir, sessionId, opts)
        writes.push({ sessionId, done })
        return done
      },
      captureRefusal: async () => null,
      memoryCheckout: async (dir) => dir,
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
    } as DigestEngineDeps)
  }

  const hotPath = (): string => join(memoryDirFor(folder), 'hot.md')
  const written = (): Promise<unknown> => Promise.all(writes.map((w) => w.done))
  const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

  it('handoff regenerates on every digest edge regardless of commits', async () => {
    const e = engine()
    mkdirSync(memoryDirFor(folder), { recursive: true })
    writeFileSync(hotPath(), 'an old snapshot\n')

    // Two idle edges, 10 s apart: each is the 5-minute idle timer of its session.
    e.onTaskEdge(edge(A, 'Stop', 'idle'))
    await pass(10_000)
    e.onTaskEdge(edge(B, 'Stop', 'idle'))
    await pass(LONG_IDLE_MS - 10_000)
    await pass(10_000)
    expect(writes).toEqual([])
    await pass(HANDOFF_MS - 1)
    expect(writes).toEqual([])
    await pass(1)
    expect(writes.map((w) => w.sessionId)).toEqual([B])
    await written()

    // The digest page stays behind its commit gate; the handoff does not.
    expect(digests).not.toHaveBeenCalled()
    const page = readFileSync(hotPath(), 'utf8')
    expect(page).toContain('kind: handoff')
    expect(page).toContain(`session: ${B}`)
    expect(parseProvenanceLine(page)).toMatchObject({ author: 'harnu', sessionId: B })
    expect(logs).toEqual(['[memory:handoff] hot.md derived — _ (session bbbbbbbb)'])
    e.close()
  })

  it('writes the handoff after the digest it quotes, however late that one lands', async () => {
    let land!: () => void
    const landed = new Promise<void>((r) => (land = r))
    const e = engine(6, async () => {
      await landed
      const sessions = join(memoryDirFor(folder), 'sessions')
      mkdirSync(sessions, { recursive: true })
      writeFileSync(
        join(sessions, `2026-12-23-${A.slice(0, 8)}.md`),
        `# T\n\n_Session \`${A.slice(0, 8)}\` \u00b7 ended \u00b7 auto-digest \u00b7 evidence: no-commits_\n\n## Last message\n\n> Landed late.\n`
      )
      return { ok: true }
    })
    const done = e.onTaskEdge(edge(A, 'SessionEnd', 'completed'))
    // A write that did not wait for the digest gets all the time it needs to finish.
    while (writes.length === 0) await new Promise((r) => setImmediate(r))
    await Promise.race([writes[0].done, new Promise((r) => realSetTimeout(r, 1_500))])
    expect(existsSync(hotPath())).toBe(false)
    land()
    await done
    await written()
    expect(readFileSync(hotPath(), 'utf8')).toContain('> Landed late.')
    expect(digests).toHaveBeenCalledTimes(1)
    e.close()
  })

  it('session end and pre-compact write the handoff at once', async () => {
    const e = engine(3)
    for (const [event, state] of [
      ['SessionEnd', 'completed'],
      ['SessionEnd', 'idle'],
      ['PreCompact', 'working']
    ]) {
      const before = writes.length
      // No timer is advanced: awaiting the edge is enough.
      await e.onTaskEdge(edge(A, event, state))
      expect(writes).toHaveLength(before + 1)
    }
    expect(existsSync(hotPath())).toBe(true)

    // A `completed` edge and an idle edge wait for the 30 s.
    writes = []
    await pass(60_000)
    await e.onTaskEdge(edge(A, 'Stop', 'completed'))
    await pass(HANDOFF_MS - 1)
    expect(writes).toEqual([])
    await pass(1)
    expect(writes).toHaveLength(1)
    await written()

    e.onTaskEdge(edge(A, 'Stop', 'idle'))
    await pass(LONG_IDLE_MS)
    expect(writes).toHaveLength(1)
    await pass(HANDOFF_MS - 1)
    expect(writes).toHaveLength(1)
    await pass(1)
    expect(writes).toHaveLength(2)
    await written()

    // A trailing write of an identical page is skipped.
    const page = readFileSync(hotPath(), 'utf8')
    logs = []
    await pass(60_000)
    await e.onTaskEdge(edge(A, 'Stop', 'completed'))
    await pass(HANDOFF_MS)
    expect(writes).toHaveLength(3)
    await written()
    expect(readFileSync(hotPath(), 'utf8')).toBe(page)
    expect(logs).toEqual([])
    e.close()
  })
})
