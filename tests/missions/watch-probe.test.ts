/**
 * Automations P2 S-2 — the probe of a mission's linked worktrees (spec
 * `docs/specs/2026-12-04-automations-p2-missions`, "Where the inputs come from").
 *
 * The file system and git are a plain in-memory fake: every `git` call is counted, so "probed" means
 * "git ran", and a stamp on `HEAD`, the reflog or the index is the only thing that moves.
 */
import { describe, it, expect } from 'vitest'
import * as path from 'node:path'
import {
  WATCH_PROBE_MIN_MS,
  createWorktreeProber,
  type ProbeIo
} from '../../src/main/missions/watch-probe'

const MIN = 60 * 1000
const T0 = Date.parse('2026-12-06T12:00:00.000Z')
const WT = '/work/example-web/.claude/worktrees/importer'
const GITDIR = '/work/example-web/.git/worktrees/importer'

interface Fake {
  io: ProbeIo
  gitCalls: string[][]
  /** Bump a file's stamp, as a commit or a staged change would. */
  touch(file: string): void
  remove(p: string): void
  setStatus(text: string): void
  setHead(sha: string): void
}

function fake(): Fake {
  const files = new Map<string, { mtimeMs: number; size: number; text?: string }>([
    [WT, { mtimeMs: 1, size: 0 }],
    [path.join(WT, '.git'), { mtimeMs: 1, size: 40, text: `gitdir: ${GITDIR}\n` }],
    [path.join(GITDIR, 'HEAD'), { mtimeMs: 1, size: 30 }],
    [path.join(GITDIR, 'logs', 'HEAD'), { mtimeMs: 1, size: 300 }],
    [path.join(GITDIR, 'index'), { mtimeMs: 1, size: 900 }]
  ])
  let status = ''
  let head = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
  const gitCalls: string[][] = []
  return {
    gitCalls,
    touch: (file) => {
      const f = files.get(file)
      if (f) files.set(file, { ...f, mtimeMs: f.mtimeMs + 1, size: f.size + 1 })
    },
    remove: (p) => {
      for (const k of [...files.keys()]) if (k === p || k.startsWith(`${p}/`)) files.delete(k)
    },
    setStatus: (t) => {
      status = t
    },
    setHead: (sha) => {
      head = sha
    },
    io: {
      stat: async (p) => {
        const f = files.get(p)
        return f ? { mtimeMs: f.mtimeMs, size: f.size } : null
      },
      readFile: async (p) => files.get(p)?.text ?? null,
      git: async (cwd, args) => {
        gitCalls.push([cwd, ...args])
        if (!files.has(cwd)) throw new Error('not a directory')
        const cmd = args.filter((a) => !a.startsWith('--no-optional-locks')).join(' ')
        if (cmd === 'status --porcelain') return status
        if (cmd === 'rev-parse HEAD') return `${head}\n`
        if (cmd === 'rev-parse --abbrev-ref origin/HEAD') return 'origin/main\n'
        if (cmd === 'rev-list --count origin/main..HEAD') return '3\n'
        throw new Error(`unexpected git ${cmd}`)
      }
    }
  }
}

describe('bounded', () => {
  it('probes a linked worktree at most once in 5 minutes while nothing changes', async () => {
    const f = fake()
    const prober = createWorktreeProber(f.io)

    const first = await prober.probe(WT, T0)
    expect(first).toEqual({
      ref: WT,
      head: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
      commitsPastBase: 3,
      clean: true
    })
    const ran = f.gitCalls.length
    expect(ran).toBeGreaterThan(0)

    // Four more passes a minute apart inside the window: no git at all, the same answer.
    for (let i = 1; i <= 4; i++) {
      expect(await prober.probe(WT, T0 + i * MIN)).toEqual(first)
    }
    expect(f.gitCalls.length).toBe(ran)

    // Exactly 5 minutes is still inside the window; past it, git runs again.
    await prober.probe(WT, T0 + WATCH_PROBE_MIN_MS)
    expect(f.gitCalls.length).toBe(ran)
    await prober.probe(WT, T0 + WATCH_PROBE_MIN_MS + 1)
    expect(f.gitCalls.length).toBe(ran * 2)
  })

  it('probes again sooner when HEAD moves (a commit) or the index changes (a staged edit)', async () => {
    const f = fake()
    const prober = createWorktreeProber(f.io)
    await prober.probe(WT, T0)
    const ran = f.gitCalls.length

    // A commit: the worktree's reflog grows and HEAD points at a new sha.
    f.touch(path.join(GITDIR, 'logs', 'HEAD'))
    f.setHead('b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3')
    const afterCommit = await prober.probe(WT, T0 + MIN)
    expect(f.gitCalls.length).toBe(ran * 2)
    expect(afterCommit?.head).toBe('b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3')

    // A staged edit: the index changes and the tree is no longer clean.
    f.touch(path.join(GITDIR, 'index'))
    f.setStatus('M  src/importer.ts\n')
    const afterStage = await prober.probe(WT, T0 + 2 * MIN)
    expect(f.gitCalls.length).toBe(ran * 3)
    expect(afterStage?.clean).toBe(false)

    // A checkout of another branch rewrites HEAD itself.
    f.touch(path.join(GITDIR, 'HEAD'))
    await prober.probe(WT, T0 + 3 * MIN)
    expect(f.gitCalls.length).toBe(ran * 4)

    // And then nothing moves again: the window holds.
    await prober.probe(WT, T0 + 4 * MIN)
    expect(f.gitCalls.length).toBe(ran * 4)
  })

  it('skips a worktree path that is gone: no git, no probe, and no error', async () => {
    const f = fake()
    const prober = createWorktreeProber(f.io)
    await prober.probe(WT, T0)
    const ran = f.gitCalls.length

    f.remove(WT)
    await expect(prober.probe(WT, T0 + MIN)).resolves.toBeNull()
    await expect(prober.probe(WT, T0 + 10 * MIN)).resolves.toBeNull()
    expect(f.gitCalls.length).toBe(ran)

    // A path that never existed is skipped the same way.
    await expect(prober.probe('/work/example-web/.claude/worktrees/gone', T0)).resolves.toBeNull()
    expect(f.gitCalls.length).toBe(ran)
  })

  it('a path git cannot read is skipped, and not retried before the window ends', async () => {
    const f = fake()
    const io: ProbeIo = {
      ...f.io,
      git: async (cwd, args) => {
        f.gitCalls.push([cwd, ...args])
        throw new Error('fatal: not a git repository')
      }
    }
    const prober = createWorktreeProber(io)
    await expect(prober.probe(WT, T0)).resolves.toBeNull()
    const ran = f.gitCalls.length
    await expect(prober.probe(WT, T0 + MIN)).resolves.toBeNull()
    expect(f.gitCalls.length).toBe(ran)
  })

  it('forgets the worktrees no longer linked, so the cache stays bounded', async () => {
    const f = fake()
    const prober = createWorktreeProber(f.io)
    await prober.probe(WT, T0)
    const ran = f.gitCalls.length
    prober.retain(new Set())
    await prober.probe(WT, T0 + MIN)
    expect(f.gitCalls.length).toBe(ran * 2)
  })
})
