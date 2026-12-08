import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { promises as fs, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  scanFoldersUncached,
  __resetHeaderCacheForTests,
  __resetLiveSessionsForTests
} from '../src/main/claude-reader'
import { deriveTranscriptTruth, type TranscriptEntry } from '../src/main/transcript-truth'
import { reduceTaskState, type HookEvent, type TaskState } from '../src/main/hook-state'
import { TaskStateRegistry } from '../src/main/detect/task-state-registry'
import { mkRealTmpAsync } from './helpers/tmp'

/**
 * T542 golden corpus: a characterization test over a scrubbed, real Claude Code capture.
 *
 * The corpus (`src/main/providers/claude/contract/corpus/`, see its README) holds one
 * interactive session with a permission request, an idle notification and a background
 * subagent (a sidechain transcript under `subagents/`), the same session resumed with a
 * second permission request, a fork of it, and the hook bodies all three fired. This file
 * snapshots three pure derivations over it:
 *
 *  - `scanFoldersUncached` — the fleet reader, both the tiered scan production runs and the
 *    full scrape;
 *  - `deriveTranscriptTruth` — over every transcript, as the transcript grows line by line;
 *  - `reduceTaskState` — over the hook trace, normalized the way `hook-bridge.ts` does.
 *
 * Behaviour must not change here: a refactor (T545 Track C) keeps these snapshots green. A
 * snapshot that moves is a behaviour change, to be explained in the PR that moves it.
 * Deterministic by construction: file mtimes are pinned to each file's last timestamp, the
 * temp root is replaced by `<root>`, and the one value the OS will not let a test set (a
 * file's birth time) is masked.
 */

const CORPUS = join(__dirname, '../src/main/providers/claude/contract/corpus')
const SNAPSHOTS = join(CORPUS, 'snapshots')

/** Every file under `dir`, relative and sorted. */
function listFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else out.push(relative(dir, p))
    }
  }
  walk(dir)
  return out
}

function readJsonl(path: string): TranscriptEntry[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as TranscriptEntry)
}

/** The newest `timestamp` in a transcript: the mtime Claude Code would have left on it. */
function lastTimestampMs(entries: TranscriptEntry[]): number {
  let max = 0
  for (const e of entries) {
    const t = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN
    if (Number.isFinite(t) && t > max) max = t
  }
  return max
}

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n'
}

const transcripts = listFiles(join(CORPUS, 'projects')).filter((f) => f.endsWith('.jsonl'))

describe('golden corpus: scanFoldersUncached', () => {
  let root: string

  beforeAll(async () => {
    root = await mkRealTmpAsync('harnu-golden-')
    const files = listFiles(join(CORPUS, 'projects'))
    for (const f of files) {
      await fs.mkdir(join(root, f, '..'), { recursive: true })
      await fs.copyFile(join(CORPUS, 'projects', f), join(root, f))
    }
    // Pin every mtime so ordering, `modified` and the subagent `status` never read the clock.
    for (const f of files) {
      const src = f.endsWith('.meta.json') ? f.replace(/\.meta\.json$/, '.jsonl') : f
      const ms = lastTimestampMs(readJsonl(join(CORPUS, 'projects', src)))
      await fs.utimes(join(root, f), ms / 1000, ms / 1000)
    }
  })
  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })
  beforeEach(() => {
    __resetHeaderCacheForTests()
    __resetLiveSessionsForTests()
  })

  /** Replace what belongs to this machine: the temp root and the unsettable birth time. */
  function normalize(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value), (key, v) => {
      if (key === 'created' && typeof v === 'string') return '<birthtime>'
      if (typeof v === 'string' && v.includes(root)) return v.split(root).join('<root>')
      return v
    })
  }

  it('the tiered scan (production default) matches the snapshot', async () => {
    const folders = await scanFoldersUncached({ rootDir: root })
    await expect(pretty(normalize(folders))).toMatchFileSnapshot(
      join(SNAPSHOTS, 'scan-folders-tiered.json')
    )
  })

  it('the full scrape matches the snapshot', async () => {
    const folders = await scanFoldersUncached({ rootDir: root, fullScrape: true })
    await expect(pretty(normalize(folders))).toMatchFileSnapshot(
      join(SNAPSHOTS, 'scan-folders-full.json')
    )
  })
})

describe('golden corpus: deriveTranscriptTruth', () => {
  it.each(transcripts)('%s matches the snapshot', async (file) => {
    const entries = readJsonl(join(CORPUS, 'projects', file))
    // The truth of every prefix, recorded only where it changes: what the watcher would
    // report as the transcript grows, line by line.
    const steps: Array<{ line: number; type: unknown; truth: unknown }> = []
    let previous = ''
    for (let i = 1; i <= entries.length; i++) {
      const truth = deriveTranscriptTruth(entries.slice(0, i))
      const key = JSON.stringify(truth)
      if (key === previous) continue
      previous = key
      steps.push({ line: i, type: entries[i - 1].type, truth })
    }
    const name = file
      .split('/')
      .pop()!
      .replace(/\.jsonl$/, '')
    await expect(pretty({ lines: entries.length, steps })).toMatchFileSnapshot(
      join(SNAPSHOTS, `transcript-truth.${name}.json`)
    )
  })
})

describe('golden corpus: reduceTaskState', () => {
  /** A hook body as `hook-bridge.ts` turns it into the reducer's input. */
  function toHookEvent(body: Record<string, unknown>): HookEvent {
    const event = String(body.hook_event_name ?? '')
    // The bridge reads the matcher from the URL tag its installer baked in: the
    // notification type for a Notification, `_` (none) for everything else.
    const tag = event === 'Notification' ? String(body.notification_type ?? '_') : '_'
    let matcher: string | undefined = tag !== '_' ? tag : undefined
    if (!matcher) {
      if (event === 'SessionEnd' && typeof body.reason === 'string') matcher = body.reason
      else if (event === 'SessionStart' && typeof body.source === 'string') matcher = body.source
    }
    const agentId =
      typeof body.agent_id === 'string' && body.agent_id !== '' ? body.agent_id : undefined
    return {
      hookEventName: event,
      matcher,
      sessionId: String(body.session_id ?? ''),
      ...(agentId !== undefined ? { agentId } : {})
    }
  }

  it('the hook trace folds to the snapshot', async () => {
    const bodies = readJsonl(join(CORPUS, 'hooks.ndjson'))
    const registry = new TaskStateRegistry()
    const bare = new Map<string, TaskState>()
    const trace = bodies.map((body) => {
      const ev = toHookEvent(body)
      // `reduce`: the pure reducer alone, from `idle`. `registry`: the production fold,
      // which adds who raised a block (`blockRaisedByAgent`).
      const reduce = reduceTaskState(bare.get(ev.sessionId) ?? 'idle', ev)
      bare.set(ev.sessionId, reduce)
      const folded = registry.fold(ev.sessionId, ev)
      return { ...ev, reduce, registry: folded }
    })
    await expect(pretty(trace)).toMatchFileSnapshot(join(SNAPSHOTS, 'task-state.json'))
  })
})
