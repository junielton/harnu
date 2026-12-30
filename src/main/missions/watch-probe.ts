/**
 * Automations P2 S-2 — the probe of a mission's linked worktrees (spec
 * `docs/specs/2026-12-04-automations-p2-missions`, "Design › Where the inputs come from").
 *
 * The watch rules (`./watch.ts`) judge a step "parked" from what its `worktree` link holds: its head,
 * its commits past the default branch and whether the tree is clean. This module reads that, and only
 * that, with three read-only git calls (`status --porcelain` without optional locks, so it never
 * rewrites the index, `rev-parse HEAD`, and `rev-list --count <default>..HEAD`).
 *
 * The observer passes every minute, so a worktree is probed at most once every
 * {@link WATCH_PROBE_MIN_MS}, and sooner only when its `HEAD`, its reflog (a commit) or its index (a
 * staged change) changed: those are stat calls, never a process. A path that is gone is skipped, never
 * an error, and so is one git cannot read (until the window ends).
 *
 * The file system and git are injected ({@link ProbeIo}); the real ones are the default.
 */
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { readPlain } from '../plain-file'
import { runFile } from '../spawn-runner'
import type { WorktreeProbe } from './watch'

/** A worktree is probed at most once in this window unless its `HEAD` or index changed (5 minutes). */
export const WATCH_PROBE_MIN_MS = 5 * 60 * 1000

/** How long one git call may run before the probe gives up on that worktree. */
const GIT_TIMEOUT_MS = 10_000

/** What the probe reads. Injected so a test counts every git call. */
export interface ProbeIo {
  /** The stamp of a file or folder; `null` when nothing is there. */
  stat: (p: string) => Promise<{ mtimeMs: number; size: number } | null>
  /** A small text file; `null` when it cannot be read. */
  readFile: (p: string) => Promise<string | null>
  /** Run `git <args>` in `cwd` and return its stdout. Throws on a non-zero exit. */
  git: (cwd: string, args: readonly string[]) => Promise<string>
}

export interface WorktreeProber {
  /** The probe of the worktree at `ref`, from the cache when nothing moved; `null` = skip it. */
  probe: (ref: string, now: number) => Promise<WorktreeProbe | null>
  /** Forget every worktree not in `refs` (the ones no step links any more). */
  retain: (refs: ReadonlySet<string>) => void
}

const realIo: ProbeIo = {
  stat: async (p) => {
    try {
      const st = await fs.stat(p)
      return { mtimeMs: st.mtimeMs, size: st.size }
    } catch {
      return null
    }
  },
  readFile: async (p) => {
    try {
      return await readPlain(p)
    } catch {
      return null
    }
  },
  // Through the one spawn runner (BUG-266), on the git probe lane.
  git: async (cwd, args) =>
    (
      await runFile('git', args, {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        lane: 'git-probe'
      })
    ).stdout
}

/** The worktree's own git directory: `.git` itself, or the folder a `.git` file points at. */
async function gitDirOf(io: ProbeIo, ref: string): Promise<string | null> {
  const dotGit = path.join(ref, '.git')
  const text = await io.readFile(dotGit)
  if (text !== null) {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(text)
    if (m) return path.resolve(ref, m[1])
  }
  return (await io.stat(dotGit)) ? dotGit : null
}

/**
 * What changes when the worktree moves: the stamps of `HEAD` (a checkout), its reflog (a commit, a reset)
 * and the index (a staged change). Stat calls only.
 */
async function signatureOf(io: ProbeIo, ref: string): Promise<string> {
  const gitDir = await gitDirOf(io, ref)
  if (gitDir === null) return 'no-git'
  const parts = await Promise.all(
    [path.join(gitDir, 'HEAD'), path.join(gitDir, 'logs', 'HEAD'), path.join(gitDir, 'index')].map(
      async (f) => {
        const st = await io.stat(f)
        return st ? `${st.mtimeMs}:${st.size}` : '-'
      }
    )
  )
  return parts.join('|')
}

/** The default branch to count from: `origin/HEAD`, else the usual names. */
async function defaultRef(io: ProbeIo, ref: string): Promise<string[]> {
  const out: string[] = []
  try {
    const named = (await io.git(ref, ['rev-parse', '--abbrev-ref', 'origin/HEAD'])).trim()
    if (named !== '' && named !== 'origin/HEAD') out.push(named)
  } catch {
    /* no remote HEAD: try the usual names */
  }
  for (const r of ['origin/main', 'origin/master', 'main', 'master'])
    if (!out.includes(r)) out.push(r)
  return out
}

/** Run the git calls. `null` when git cannot read the worktree. */
async function runProbe(io: ProbeIo, ref: string): Promise<WorktreeProbe | null> {
  try {
    const status = await io.git(ref, ['--no-optional-locks', 'status', '--porcelain'])
    const head = (await io.git(ref, ['rev-parse', 'HEAD'])).trim()
    let commitsPastBase = 0
    for (const base of await defaultRef(io, ref)) {
      try {
        const n = Number((await io.git(ref, ['rev-list', '--count', `${base}..HEAD`])).trim())
        if (Number.isFinite(n)) {
          commitsPastBase = n
          break
        }
      } catch {
        /* this name does not exist here: try the next */
      }
    }
    return { ref, head, commitsPastBase, clean: status.trim() === '' }
  } catch {
    return null
  }
}

interface Cached {
  at: number
  sig: string
  probe: WorktreeProbe | null
}

export function createWorktreeProber(io: ProbeIo = realIo): WorktreeProber {
  const cache = new Map<string, Cached>()
  return {
    async probe(ref, now) {
      if (!path.isAbsolute(ref) || (await io.stat(ref)) === null) {
        cache.delete(ref)
        return null
      }
      const sig = await signatureOf(io, ref)
      const hit = cache.get(ref)
      if (hit && hit.sig === sig && now - hit.at <= WATCH_PROBE_MIN_MS) return hit.probe
      const probe = await runProbe(io, ref)
      cache.set(ref, { at: now, sig, probe })
      return probe
    },
    retain(refs) {
      for (const ref of [...cache.keys()]) if (!refs.has(ref)) cache.delete(ref)
    }
  }
}
