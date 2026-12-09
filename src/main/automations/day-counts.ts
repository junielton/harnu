/**
 * Automations P4 S-2: the day counts behind the main screen's 14-day bars, its right slot and
 * "{n} useful runs this week" (`docs/specs/2026-12-08-automations-p4-screen/spec.md`, Useful runs).
 *
 * Run files keep only the last 200 records per automation (`RUN_RETENTION`, `scheduler-store.ts`),
 * which a frequent automation fills in hours, so 14 days cannot be rebuilt from them. This module
 * keeps, per automation and project, 14 local days of `{ useful, nothing, failed, skipped, unknown }`
 * and `lastUsefulAt`, in `<userData>/automation-days.json`. It is rebuilt from run files only when
 * that file is missing; a present but unreadable one is moved aside as `.corrupt` and rebuilt the
 * same way. Written at most once a minute, and at quit. Electron-free on purpose, like `store.ts`.
 */

import { promises as fs, renameSync, writeFileSync, chmodSync, unlinkSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { atomicWriteFile } from '../mcp/atomic-write'
import { runKind, type RunKind, type RunStatus } from '../scheduler-core'

/** The days the bars show, today included. */
export const DAYS_KEPT = 14
/** "This week": today and the 6 days before. */
export const WEEK_DAYS = 7
/** The file is written at most this often while runs come in. */
export const WRITE_EVERY_MS = 60_000

export type DayCount = Record<RunKind, number>

/** One project of one automation. `days` is keyed by the local day, `YYYY-MM-DD`. */
export interface ProjectDays {
  days: Record<string, DayCount>
  /** When the last useful run ended, epoch-ms. */
  lastUsefulAt?: number
}

/** `<userData>/automation-days.json`. Keyed by automation id, then by project folder. */
export interface DayCountsFile {
  version: 1
  automations: Record<string, Record<string, ProjectDays>>
}

/** What a run needs to be counted. A run line from a run file is one. */
export interface CountedRun {
  workerId: string
  /** The project; a run line from before projects had one belongs to the first folder. */
  folder?: string
  startedAt: number
  endedAt: number
  status: RunStatus
  asked?: boolean
  useful?: boolean
}

/** One automation as the main screen draws it. */
export interface DaySummary {
  /** The 14 days, oldest first, today last, summed across projects. */
  days: Array<DayCount & { date: string }>
  lastUsefulAt?: number
  usefulThisWeek: number
  /** Per project folder that has counts. */
  projects: Record<string, { usefulThisWeek: number }>
}

const KINDS: readonly RunKind[] = ['useful', 'nothing', 'failed', 'skipped', 'unknown']

const zero = (): DayCount => ({ useful: 0, nothing: 0, failed: 0, skipped: 0, unknown: 0 })

const pad = (n: number): string => String(n).padStart(2, '0')

/** The local day `at` falls on, `YYYY-MM-DD`. */
export function localDayKey(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** The last `n` local days up to the one `now` falls on, oldest first. */
export function lastDays(now: number, n: number = DAYS_KEPT): string[] {
  const d = new Date(now)
  const out: string[] = []
  for (let i = n - 1; i >= 0; i--) {
    // Calendar arithmetic, not 24-hour steps: a day across a clock change is still one day.
    out.push(localDayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i, 12).getTime()))
  }
  return out
}

/** Milliseconds from `now` to the next local midnight: more than 0, at most a day. */
export function msUntilLocalMidnight(now: number): number {
  const d = new Date(now)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - now
}

/** Count one run on the local day it started. Returns a new file; the old one is not changed. */
export function recordRun(
  file: DayCountsFile,
  run: CountedRun,
  firstFolder: string
): DayCountsFile {
  const kind = runKind(run)
  const folder = run.folder ?? firstFolder
  const day = localDayKey(run.startedAt)
  const automation = file.automations[run.workerId] ?? {}
  const project = automation[folder] ?? { days: {} }
  const count = { ...(project.days[day] ?? zero()) }
  count[kind] += 1
  const lastUsefulAt =
    kind === 'useful' ? Math.max(project.lastUsefulAt ?? 0, run.endedAt) : project.lastUsefulAt
  const next: ProjectDays = {
    days: { ...project.days, [day]: count },
    ...(lastUsefulAt !== undefined ? { lastUsefulAt } : {})
  }
  return {
    ...file,
    automations: { ...file.automations, [run.workerId]: { ...automation, [folder]: next } }
  }
}

/** Drop every day older than the 14 that end on `now`'s day, and what is left empty. */
export function pruneDays(file: DayCountsFile, now: number): DayCountsFile {
  const oldest = lastDays(now)[0]
  const automations: DayCountsFile['automations'] = {}
  for (const [id, projects] of Object.entries(file.automations)) {
    const kept: Record<string, ProjectDays> = {}
    for (const [folder, p] of Object.entries(projects)) {
      const days = Object.fromEntries(Object.entries(p.days).filter(([day]) => day >= oldest))
      if (Object.keys(days).length > 0 || p.lastUsefulAt !== undefined) {
        kept[folder] = { ...p, days }
      }
    }
    if (Object.keys(kept).length > 0) automations[id] = kept
  }
  return { version: 1, automations }
}

/** The counts the run files still hold. Lines from before the update count as `unknown`. */
export function rebuildDayCounts(
  sources: ReadonlyArray<{ id: string; firstFolder: string; runs: readonly CountedRun[] }>,
  now: number
): DayCountsFile {
  let file: DayCountsFile = { version: 1, automations: {} }
  for (const { id, firstFolder, runs } of sources) {
    for (const r of runs) file = recordRun(file, { ...r, workerId: id }, firstFolder)
  }
  return pruneDays(file, now)
}

/** The 14 days of one automation, summed across its projects, today last. */
export function summarizeDays(file: DayCountsFile, id: string, now: number): DaySummary {
  const keys = lastDays(now)
  const week = new Set(keys.slice(-WEEK_DAYS))
  const days = keys.map((date) => ({ date, ...zero() }))
  const projects: DaySummary['projects'] = {}
  let lastUsefulAt: number | undefined
  let usefulThisWeek = 0
  for (const [folder, p] of Object.entries(file.automations[id] ?? {})) {
    let projectWeek = 0
    keys.forEach((key, i) => {
      const c = p.days[key]
      if (!c) return
      for (const kind of KINDS) days[i][kind] += c[kind]
      if (week.has(key)) projectWeek += c.useful
    })
    projects[folder] = { usefulThisWeek: projectWeek }
    usefulThisWeek += projectWeek
    if (p.lastUsefulAt !== undefined) lastUsefulAt = Math.max(lastUsefulAt ?? 0, p.lastUsefulAt)
  }
  return { days, ...(lastUsefulAt !== undefined ? { lastUsefulAt } : {}), usefulThisWeek, projects }
}

/** Every count of `id`'s `from` project goes to `to`, summed with what `to` has. */
function moveProject(file: DayCountsFile, id: string, from: string, to: string): DayCountsFile {
  const automation = file.automations[id]
  const source = automation?.[from]
  if (!automation || !source || from === to) return file
  const target = automation[to] ?? { days: {} }
  const days = { ...target.days }
  for (const [day, c] of Object.entries(source.days)) {
    const sum = { ...(days[day] ?? zero()) }
    for (const kind of KINDS) sum[kind] += c[kind]
    days[day] = sum
  }
  const lastUsefulAt = Math.max(source.lastUsefulAt ?? 0, target.lastUsefulAt ?? 0)
  const rest = { ...automation }
  delete rest[from]
  rest[to] = { days, ...(lastUsefulAt > 0 ? { lastUsefulAt } : {}) }
  return { ...file, automations: { ...file.automations, [id]: rest } }
}

/** A file this Harnu understands, or `undefined`. */
export function parseDayCounts(text: string): DayCountsFile | undefined {
  try {
    const doc = JSON.parse(text) as Partial<DayCountsFile> | null
    if (!doc || doc.version !== 1 || typeof doc.automations !== 'object' || !doc.automations) {
      return undefined
    }
    const automations: DayCountsFile['automations'] = {}
    for (const [id, projects] of Object.entries(doc.automations)) {
      if (!projects || typeof projects !== 'object') return undefined
      automations[id] = {}
      for (const [folder, p] of Object.entries(projects as Record<string, ProjectDays>)) {
        if (!p || typeof p.days !== 'object' || !p.days) return undefined
        const days: Record<string, DayCount> = {}
        for (const [day, c] of Object.entries(p.days)) {
          const count = zero()
          for (const kind of KINDS) {
            const n = (c as Partial<DayCount> | null)?.[kind]
            count[kind] = typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0
          }
          days[day] = count
        }
        automations[id][folder] = {
          days,
          ...(typeof p.lastUsefulAt === 'number' ? { lastUsefulAt: p.lastUsefulAt } : {})
        }
      }
    }
    return { version: 1, automations }
  } catch {
    return undefined
  }
}

const serialize = (file: DayCountsFile): string => JSON.stringify(file)

export interface DayCountsStore {
  /** Why this boot rebuilt the counts from run files, if it did. */
  readonly rebuilt: 'missing' | 'corrupt' | undefined
  state(): DayCountsFile
  summary(id: string): DaySummary
  /** Count one finished or skipped run. The file follows within a minute. */
  record(run: CountedRun, firstFolder: string): void
  /** Deleting an automation removes its counts. */
  removeAutomation(id: string): void
  /** Choose folder: each named automation's `from` counts go to `to`, summed with `to`'s. */
  moveFolder(from: string, to: string, ids: readonly string[]): void
  /** Remove it here: the project's counts go. */
  dropFolder(id: string, folder: string): void
  /** Write now, if anything changed. Writes are queued, one at a time. */
  flush(): Promise<void>
  /** Write now, synchronously: for quit, which does not wait for a promise. */
  flushSync(): void
  /** Stop the minute timer. Nothing is written. */
  close(): void
}

export interface DayCountsOptions {
  now?: () => number
  writeEveryMs?: number
}

type RebuildSource = () => Promise<
  ReadonlyArray<{ id: string; firstFolder: string; runs: readonly CountedRun[] }>
>

/** Read `path`, or rebuild from `rebuildFrom` when it is missing or unreadable. */
export async function openDayCounts(
  path: string,
  rebuildFrom: RebuildSource,
  opts: DayCountsOptions = {}
): Promise<DayCountsStore> {
  const now = opts.now ?? Date.now
  const writeEveryMs = opts.writeEveryMs ?? WRITE_EVERY_MS
  let rebuilt: DayCountsStore['rebuilt']
  let file: DayCountsFile | undefined
  try {
    file = parseDayCounts(await fs.readFile(path, 'utf8'))
    if (!file) rebuilt = 'corrupt'
  } catch (e) {
    rebuilt = (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'corrupt'
  }
  if (rebuilt === 'corrupt') {
    await fs.rename(path, `${path}.corrupt`).catch(() => {})
  }
  let dirty = false
  if (!file) {
    file = rebuildDayCounts(await rebuildFrom(), now())
    // Nothing to keep is nothing to write: the next boot rebuilds nothing just as fast.
    dirty = Object.keys(file.automations).length > 0
  }

  let state: DayCountsFile = pruneDays(file, now())
  let timer: ReturnType<typeof setTimeout> | null = null
  let queue: Promise<void> = Promise.resolve()

  const write = (): Promise<void> => {
    const job = async (): Promise<void> => {
      if (!dirty) return
      dirty = false
      state = pruneDays(state, now())
      await fs.mkdir(dirname(path), { recursive: true })
      try {
        await atomicWriteFile(path, serialize(state), 0o600)
      } catch (err) {
        dirty = true
        throw err
      }
    }
    const step = queue.then(job, job)
    queue = step.catch((err) => console.warn('[automations] could not write the day counts', err))
    return step
  }

  const change = (next: DayCountsFile): void => {
    if (next === state) return
    state = next
    dirty = true
    timer ??= setTimeout(() => {
      timer = null
      void write().catch(() => {})
    }, writeEveryMs)
  }

  const store: DayCountsStore = {
    rebuilt,
    state: () => state,
    summary: (id) => summarizeDays(state, id, now()),
    record: (run, firstFolder) => change(recordRun(state, run, firstFolder)),
    removeAutomation: (id) => {
      if (!(id in state.automations)) return
      const automations = { ...state.automations }
      delete automations[id]
      change({ ...state, automations })
    },
    moveFolder: (from, to, ids) => {
      let next = state
      for (const id of ids) next = moveProject(next, id, from, to)
      change(next)
    },
    dropFolder: (id, folder) => {
      const automation = state.automations[id]
      if (!automation?.[folder]) return
      const rest = { ...automation }
      delete rest[folder]
      const automations = { ...state.automations }
      if (Object.keys(rest).length > 0) automations[id] = rest
      else delete automations[id]
      change({ ...state, automations })
    },
    flush: () => {
      if (timer) clearTimeout(timer)
      timer = null
      return write()
    },
    flushSync: () => {
      if (timer) clearTimeout(timer)
      timer = null
      if (!dirty) return
      state = pruneDays(state, now())
      const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`)
      try {
        writeFileSync(tmp, serialize(state), { mode: 0o600 })
        chmodSync(tmp, 0o600)
        renameSync(tmp, path)
        dirty = false
      } catch (err) {
        try {
          unlinkSync(tmp)
        } catch {
          // Nothing was left behind.
        }
        console.warn('[automations] could not write the day counts at quit', err)
      }
    },
    close: () => {
      if (timer) clearTimeout(timer)
      timer = null
    }
  }
  // A rebuilt file is written at once, so the next boot reads it instead of rebuilding again.
  if (dirty) await store.flush().catch(() => {})
  return store
}
