/**
 * The reference fleet for the perf suite (T697, P8 of docs/dev/performance-contract.md).
 *
 * Built in a temp dir, never committed: a generated `$HOME` with `~/.claude/projects/<slug>/<id>.jsonl`
 * transcripts, a main checkout with linked worktrees and open mission files, and the id lists a
 * periodic job needs (the known sessions, the live ones). Everything is deterministic, so two runs
 * at the same scale build the same tree and a regression is a code change, not a different fixture.
 *
 * Reference scale (what the real fleet measured on 2026-11-11, see the input-lag investigation):
 * 1,000 slugs, 10,000 transcripts, 2,000 known sessions, 60 worktrees, 50 open missions, 15 live
 * sessions. `scaled(spec, 0.25)` is the small size of the super-linear check.
 *
 * T545 D8 (plan D-3): a case that measures the Copilot adapter asks for a Copilot session store as
 * well (`{ copilot: true }`): `$COPILOT_HOME/session-state/<id>/` folders with `workspace.yaml` and an
 * `events.jsonl` whose first line is `session.start`, 10,000 at reference scale (as many as Claude's
 * transcripts: a heavy user who moved all their work to Copilot) and 15 live. No real heavy Copilot
 * fleet has been measured, so this is the worst case, not a measurement. A case that does not ask
 * gets exactly the fixture it got before D8.
 *
 * T545 E10 (plan E10-2): a case that measures the Antigravity adapter asks for its conversations
 * (`{ antigravity: true }`): 10,000 Harnu bound, each with its `brain/<id>/` folder except every
 * 10th (bound, but `agy` never wrote it), and 15 launched rows still held. The same worst case as
 * Copilot's; no real heavy Antigravity fleet has been measured. The app itself keeps at most 4,096
 * bound conversations per client (`own-session-ledger.ts`), so this is above what it can hold.
 *
 * T545 F11: a case that measures the Codex adapter asks for its threads (`{ codex: true }`): 10,000 as
 * Codex 0.180.0 lists them, newest first, 15 of them live. Codex reads its own store and answers from
 * it, so nothing is written to disk: the fixture is what the answers are made of. The same worst case
 * again; no real heavy Codex fleet has been measured.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { V3Mission } from '../../../src/main/missions/v3-read'
import type { OwnedConversation } from '../../../src/main/providers/antigravity/session-store'
import { buildV3MissionFile, v3MissionPath } from '../../helpers/v3-mission-file'
import { realTmpdir } from '../../helpers/tmp'

/** The shape of a v3 mission file: what an old repo still holds, and what the record store reads in memory. */
type Mission = V3Mission

export interface ScaleSpec {
  slugs: number
  transcripts: number
  knownSessions: number
  worktrees: number
  missions: number
  liveSessions: number
  /** Copilot sessions in `$COPILOT_HOME/session-state` (built only with `{ copilot: true }`). */
  copilotSessions: number
  /** Copilot sessions Harnu launched and still holds (each has its `inuse.<pid>.lock`). */
  copilotLive: number
  /** Antigravity conversations Harnu bound (built only with `{ antigravity: true }`). */
  antigravitySessions: number
  /** Antigravity rows Harnu launched and still holds. */
  antigravityLive: number
  /** Threads in Codex's own store (built only with `{ codex: true }`). */
  codexSessions: number
  /** Codex sessions Harnu launched and still holds, each on a server of its own. */
  codexLive: number
}

export const REFERENCE_SCALE: ScaleSpec = {
  slugs: 1_000,
  transcripts: 10_000,
  knownSessions: 2_000,
  worktrees: 60,
  missions: 50,
  liveSessions: 15,
  copilotSessions: 10_000,
  copilotLive: 15,
  antigravitySessions: 10_000,
  antigravityLive: 15,
  codexSessions: 10_000,
  codexLive: 15
}

/** The spec at `factor` of the reference scale; every dimension keeps at least 1 (live sessions at least 3). */
export function scaled(spec: ScaleSpec, factor: number): ScaleSpec {
  const f = (n: number, min = 1): number => Math.max(min, Math.round(n * factor))
  return {
    slugs: f(spec.slugs),
    transcripts: f(spec.transcripts),
    knownSessions: f(spec.knownSessions),
    worktrees: f(spec.worktrees),
    missions: f(spec.missions),
    liveSessions: f(spec.liveSessions, 3),
    copilotSessions: f(spec.copilotSessions),
    copilotLive: f(spec.copilotLive, 3),
    antigravitySessions: f(spec.antigravitySessions),
    antigravityLive: f(spec.antigravityLive, 3),
    codexSessions: f(spec.codexSessions),
    codexLive: f(spec.codexLive, 3)
  }
}

export interface FixtureWorktree {
  path: string
  branch: string
}

export interface ScaleFixture {
  spec: ScaleSpec
  /** The generated `$HOME`. Point `process.env.HOME` here to run code that reads `os.homedir()`. */
  home: string
  projectsRoot: string
  slugs: string[]
  /** Every session the app knows about; roughly 15% of them have no transcript on disk any more. */
  knownSessionIds: string[]
  /** The sessions with a running process. A few of them are brand new and have no transcript yet. */
  liveSessionIds: string[]
  /** The repo's main checkout (holds `.harnu/missions`). */
  repoRoot: string
  worktrees: FixtureWorktree[]
  missionFiles: string[]
  /** `$COPILOT_HOME`; its `session-state` is empty unless the fixture was built with `{ copilot: true }`. */
  copilotHome: string
  /** `$COPILOT_HOME/session-state`. */
  copilotStateRoot: string
  copilotSessionIds: string[]
  /** The Copilot sessions Harnu holds: each folder has a lock of a running Copilot. */
  copilotLiveIds: string[]
  /** `agy`'s `brain/`; it does not exist unless the fixture was built with `{ antigravity: true }`. */
  antigravityBrainRoot: string
  /** The conversations Harnu bound, oldest first. */
  antigravityOwned: OwnedConversation[]
  /** The newest of them: the launched rows Harnu still holds. */
  antigravityLiveIds: string[]
  /** What Codex lists, newest first. Empty unless the fixture was built with `{ codex: true }`. */
  codexThreads: CodexListedThread[]
  /** The newest of them: the sessions Harnu still holds. */
  codexLiveIds: string[]
  cleanup(): Promise<void>
}

export interface FixtureOptions {
  /** Build the Copilot session store too (T545 D8). */
  copilot?: boolean
  /** Build the Antigravity conversations too (T545 E10). */
  antigravity?: boolean
  /** Make the Codex threads too (T545 F11). */
  codex?: boolean
  /**
   * Build here instead of a fresh temp dir: an empty or missing directory, for a fleet a live run
   * keeps (`scripts/perf/materialize-fleet.mjs`, which checks the path first).
   */
  root?: string
}

const hex = (n: number, width: number): string => n.toString(16).padStart(width, '0')

/** A valid uuid-shaped id, deterministic in `n`. */
export const sessionIdOf = (n: number): string =>
  `${hex(n, 8)}-0000-4000-8000-${hex(n * 7919 + 1, 12)}`

const slugOf = (i: number): string => `-home-dev-Workspace-org-proj${hex(i, 4)}-www`

/** Writes `count` empty-ish transcripts in bounded parallel batches. */
async function writeAll(files: string[], body: string): Promise<void> {
  const BATCH = 64
  for (let i = 0; i < files.length; i += BATCH) {
    await Promise.all(files.slice(i, i + BATCH).map((f) => writeFile(f, body)))
  }
}

/** A Copilot session id, deterministic in `n` and never equal to a Claude one. */
export const copilotIdOf = (n: number): string =>
  `${hex(n, 8)}-c0d1-4000-8000-${hex(n * 104729 + 7, 12)}`

/** An Antigravity conversation id, deterministic in `n` and never equal to a Copilot one. */
export const antigravityIdOf = (n: number): string =>
  `${hex(n, 8)}-a000-4000-8000-${hex(n * 104729 + 7, 12)}`

/** A Codex thread id, deterministic in `n` and UUIDv7-shaped, as Codex makes them. */
export const codexIdOf = (n: number): string =>
  `${hex(n, 8)}-c0de-7000-8000-${hex(n * 104729 + 7, 12)}`

/** One thread as `thread/list` of Codex 0.180.0 answers it (`evals/t545-codex/results/0.180.0/transcripts/`). */
export type CodexListedThread = ReturnType<typeof codexThread>

/** Every 50th thread's preview is a long first prompt: Codex sends it whole. */
const LONG_PREVIEW = 'Read the plan and do what it says.\n'.repeat(230)

function codexThread(n: number, cwd: string) {
  const id = codexIdOf(n)
  const at = Date.UTC(2026, 11, 1, 9) / 1000 - n * 60
  return {
    id,
    environments: null,
    extra: null,
    sessionId: id,
    forkedFromId: null,
    attachedToThreadId: null,
    parentThreadId: null,
    preview: n % 50 === 0 ? LONG_PREVIEW : `Run the tests of slice ${n} and fix what fails`,
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: 'paginated',
    modelProvider: 'openai',
    model: 'gpt-6-sol',
    reasoningEffort: null,
    createdAt: at - 30,
    updatedAt: at,
    recencyAt: at,
    status: { type: 'notLoaded' },
    path: `/home/dev/.codex/sessions/2026/12/01/rollout-2026-12-01T09-00-00-${id}.jsonl`,
    cwd,
    cliVersion: '0.180.0',
    originator: 'harnu',
    source: 'vscode',
    canAcceptDirectInput: null,
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: { sha: hex(n, 40), branch: `card/T${100 + (n % 60)}-slice`, originUrl: null },
    // Every 10th has no name: its row is titled by its first prompt.
    name: n % 10 === 0 ? null : `Session ${n}`,
    daybreakEnabled: null,
    daybreakProgramPropagationEnrolled: null,
    turns: []
  }
}

/**
 * Antigravity's `brain/`: one folder per conversation with a small file in it. Every 10th bound
 * conversation has no folder, the case the listing reports as not resumable. Harnu keeps the
 * conversations it bound, so they are returned as that list, not read back from disk.
 */
async function buildAntigravity(
  root: string,
  spec: ScaleSpec,
  folders: string[]
): Promise<{ owned: OwnedConversation[]; live: string[] }> {
  await mkdir(root, { recursive: true })
  const owned = Array.from({ length: spec.antigravitySessions }, (_, n) => ({
    nativeId: antigravityIdOf(n),
    cwd: folders[n % folders.length],
    boundAt: Date.UTC(2026, 11, 1, 9) + n * 1000
  }))
  const overview = 'x'.repeat(63) + '\n'
  const BATCH = 64
  for (let i = 0; i < owned.length; i += BATCH) {
    await Promise.all(
      owned.slice(i, i + BATCH).map(async (c, k) => {
        if ((i + k) % 10 === 0) return
        const dir = join(root, c.nativeId)
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, 'overview.txt'), overview)
      })
    )
  }
  return { owned, live: owned.slice(-spec.antigravityLive).map((c) => c.nativeId) }
}

/**
 * Copilot's session store, in the shapes of Copilot CLI 1.0.124 (A4 study, the committed
 * `tests/fixtures/copilot/print-json-1.0.124-*.jsonl`). Every 10th session has no `workspace.yaml`
 * (the listing falls back to the log's first line), every 50th a lock left by a Copilot that is
 * gone, and the live ones a lock of their own. Folders are spread over the fixture's worktrees.
 */
async function buildCopilotStore(
  stateRoot: string,
  spec: ScaleSpec,
  folders: string[]
): Promise<{ ids: string[]; live: string[] }> {
  await mkdir(stateRoot, { recursive: true })
  const ids = Array.from({ length: spec.copilotSessions }, (_, n) => copilotIdOf(n))
  const live = ids.slice(-spec.copilotLive)
  const liveSet = new Set(live)
  const BATCH = 64
  for (let i = 0; i < ids.length; i += BATCH) {
    await Promise.all(
      ids.slice(i, i + BATCH).map(async (id, k) => {
        const n = i + k
        const dir = join(stateRoot, id)
        const cwd = folders[n % folders.length]
        await mkdir(dir, { recursive: true })
        const start = {
          type: 'session.start',
          data: {
            sessionId: id,
            version: 1,
            producer: 'copilot-agent',
            copilotVersion: '1.0.124',
            startTime: '2026-12-01T09:00:00.000Z',
            selectedModel: 'auto',
            context: { cwd },
            alreadyInUse: false
          },
          id: `${hex(n, 8)}-e000-4000-8000-${hex(n, 12)}`,
          timestamp: '2026-12-01T09:00:00.050Z',
          parentId: null
        }
        const turn = { type: 'user.message', data: { content: 'Run the tests' }, id: `u-${n}` }
        await writeFile(
          join(dir, 'events.jsonl'),
          JSON.stringify(start) + '\n' + JSON.stringify(turn) + '\n'
        )
        if (n % 10 !== 0) {
          await writeFile(
            join(dir, 'workspace.yaml'),
            `id: ${id}\ncwd: ${cwd}\nname: Session ${n}\nbranch: card/T${100 + (n % 60)}-slice\n` +
              `created_at: 2026-12-01T09:00:00.000Z\nupdated_at: ${new Date(Date.UTC(2026, 11, 1, 9) + (n % 60) * 60_000).toISOString()}\n`
          )
        }
        if (liveSet.has(id)) await writeFile(join(dir, `inuse.${40000 + n}.lock`), '')
        else if (n % 50 === 0) await writeFile(join(dir, `inuse.${90000 + n}.lock`), '')
      })
    )
  }
  return { ids, live }
}

export async function buildScaleFixture(
  spec: ScaleSpec,
  opts: FixtureOptions = {}
): Promise<ScaleFixture> {
  const root = opts.root ?? (await mkdtemp(join(realTmpdir(), 'harnu-perf-')))
  if (opts.root) await mkdir(root, { recursive: true })
  const home = join(root, 'home')
  const projectsRoot = join(home, '.claude', 'projects')
  const slugs = Array.from({ length: spec.slugs }, (_, i) => slugOf(i))
  await Promise.all(slugs.map((s) => mkdir(join(projectsRoot, s), { recursive: true })))

  // Transcripts: slug 0 is the home directory's own and holds 30% (the real one held 77%, mostly
  // headless `claude -p` runs); the rest spread evenly. Ids are 0..transcripts-1.
  const heavy = Math.floor(spec.transcripts * 0.3)
  const transcriptFiles: string[] = []
  const line = JSON.stringify({ type: 'user', cwd: '/home/dev/Workspace/org/proj/www' }) + '\n'
  for (let n = 0; n < spec.transcripts; n++) {
    const slug = n < heavy ? slugs[0] : slugs[1 + ((n - heavy) % Math.max(1, spec.slugs - 1))]
    transcriptFiles.push(join(projectsRoot, slug, `${sessionIdOf(n)}.jsonl`))
  }
  await writeAll(transcriptFiles, line)

  // Known sessions: spread over the transcripts, plus ~15% that no longer have one.
  const withTranscript = Math.round(spec.knownSessions * 0.85)
  const stride = Math.max(1, Math.floor(spec.transcripts / withTranscript))
  const knownSessionIds: string[] = []
  for (let k = 0; k < withTranscript; k++)
    knownSessionIds.push(sessionIdOf((k * stride) % spec.transcripts))
  for (let k = 0; k < spec.knownSessions - withTranscript; k++) {
    knownSessionIds.push(sessionIdOf(spec.transcripts + 1000 + k))
  }
  // Live: the newest known ones with a transcript, plus 3 that were just started (no transcript yet).
  const fresh = 3
  const liveSessionIds = [
    ...knownSessionIds.slice(withTranscript - (spec.liveSessions - fresh), withTranscript),
    ...Array.from({ length: fresh }, (_, k) => sessionIdOf(spec.transcripts + 5000 + k))
  ]

  // Repo with linked worktrees and open missions.
  const repoRoot = join(root, 'repos', 'main')
  await mkdir(join(repoRoot, '.git'), { recursive: true })
  const worktrees: FixtureWorktree[] = []
  for (let w = 0; w < spec.worktrees; w++) {
    const wtGit = join(repoRoot, '.git', 'worktrees', `wt-${w}`)
    await mkdir(wtGit, { recursive: true })
    await writeFile(join(wtGit, 'commondir'), '../..\n')
    const wt = join(root, 'repos', `wt-${w}`)
    await mkdir(join(wt, 'src', 'deep', 'nest'), { recursive: true })
    await writeFile(join(wt, '.git'), `gitdir: ${wtGit}\n`)
    worktrees.push({ path: wt, branch: `card/T${100 + w}-slice` })
  }

  const missionFiles: string[] = []
  await mkdir(join(repoRoot, '.harnu', 'missions'), { recursive: true })
  for (let m = 0; m < spec.missions; m++) {
    const id = `mnt-${hex(0x10000000 + m, 8)}`
    const slug = `delivery-${m}`
    const owner = liveSessionIds[m % liveSessionIds.length]
    const mission = missionOf(id, slug, repoRoot, owner, [
      liveSessionIds[(m + 1) % liveSessionIds.length]
    ])
    const file = v3MissionPath(repoRoot, id, slug)
    await writeFile(file, buildV3MissionFile(mission))
    missionFiles.push(file)
  }

  const copilotHome = join(root, 'copilot')
  const copilotStateRoot = join(copilotHome, 'session-state')
  const copilot = opts.copilot
    ? await buildCopilotStore(
        copilotStateRoot,
        spec,
        worktrees.map((w) => w.path)
      )
    : { ids: [], live: [] }

  const antigravityBrainRoot = join(home, '.gemini', 'antigravity-cli', 'brain')
  const antigravity = opts.antigravity
    ? await buildAntigravity(
        antigravityBrainRoot,
        spec,
        worktrees.map((w) => w.path)
      )
    : { owned: [], live: [] }

  const codexThreads = opts.codex
    ? Array.from({ length: spec.codexSessions }, (_, n) =>
        codexThread(n, worktrees[n % worktrees.length].path)
      )
    : []

  return {
    spec,
    home,
    projectsRoot,
    copilotHome,
    copilotStateRoot,
    copilotSessionIds: copilot.ids,
    copilotLiveIds: copilot.live,
    antigravityBrainRoot,
    antigravityOwned: antigravity.owned,
    antigravityLiveIds: antigravity.live,
    codexThreads,
    codexLiveIds: codexThreads.slice(0, spec.codexLive).map((t) => t.id),
    slugs,
    knownSessionIds,
    liveSessionIds,
    repoRoot,
    worktrees,
    missionFiles,
    cleanup: () => rm(root, { recursive: true, force: true })
  }
}

function missionOf(
  id: string,
  slug: string,
  folder: string,
  ownerSessionId: string,
  childSessionIds: string[]
): Mission {
  const at = '2026-11-01T09:00:00.000Z'
  return {
    id,
    slug,
    folder,
    owner: { sessionId: ownerSessionId, folder },
    status: 'active',
    declaredEnd: { kind: 'code', target: 'the slice is merged', evidence: 'green gates' },
    steps: [
      ...Array.from({ length: 4 }, (_, s): Mission['steps'][number] => ({
        id: `stp-${s + 1}`,
        ordinal: s + 1,
        kind: 'custom',
        title: `Step ${s + 1}`,
        verification: 'verifier',
        proof: 'unproven',
        links: s === 1 ? childSessionIds.map((ref) => ({ kind: 'session' as const, ref })) : [],
        blockers: []
      })),
      {
        id: 'stp-5',
        ordinal: 5,
        kind: 'fixed-end',
        title: 'Delivered and verified',
        verification: 'verifier',
        proof: 'unproven',
        links: [],
        blockers: []
      }
    ],
    blockers: [],
    openQuestions: [],
    createdAt: at,
    updatedAt: at,
    provenance: { author: 'agent', at }
  }
}
