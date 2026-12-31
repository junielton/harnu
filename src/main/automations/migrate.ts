/**
 * Automations phase 3, S-3: `schedulers.json` into automations, and the `Worker` projection the
 * engine and the `scheduler:*` channels run on until S-4. Pure: it reads text, never a file.
 */

import type { Worker } from '../scheduler-core'
import { DEFAULT_SESSION_PROVIDER } from '../../shared/session-id'
import { parseWorkers, pendingNoticeOf, workersLosingNetwork } from '../scheduler-store'
import { isOldWatchdog } from '../your-move/source-watchdogs'
import type { AutomationsState, StoredAutomation } from './store'
import type { FolderState, Origin, UnmigratedEntry } from './types'

/**
 * A `Worker` written onto an automation. With `prev`, everything the Worker shape cannot say
 * (other triggers and folders, conditions, subject, origin, `ifMissed`) is kept.
 */
export function fromWorker(
  w: Worker,
  prev?: StoredAutomation,
  origin: Origin = { by: 'operator' }
): StoredAutomation {
  const oldFolder = prev?.folders[0]
  const perFolder = { ...(prev?.perFolder ?? {}) }
  const state: FolderState = {
    seenKeys: [],
    ...(oldFolder !== undefined ? perFolder[oldFolder] : {}),
    failureStreak: w.failureStreak
  }
  if (w.paused) state.paused = w.paused
  else delete state.paused
  // Moved onto a project already listed: that project keeps its own record.
  const own = oldFolder !== w.folder ? perFolder[w.folder] : undefined
  if (oldFolder !== undefined && oldFolder !== w.folder) delete perFolder[oldFolder]
  if (w.folder) perFolder[w.folder] = own ?? state

  const interval = { kind: 'interval' as const, everyMinutes: w.everyMinutes }
  const triggers = prev ? [...prev.triggers] : [interval]
  const i = triggers.findIndex((t) => t.kind === 'interval')
  // A worker has no days: the interval keeps the ones it holds.
  if (i >= 0) triggers[i] = { ...triggers[i], ...interval }

  const out: StoredAutomation = {
    ...(prev ?? {
      subject: isOldWatchdog(w.prompt) ? ('alerts' as const) : ('upkeep' as const),
      origin,
      conditions: [],
      // D-5: a migrated interval keeps running on wake; a new one skips.
      ifMissed: origin.by === 'migrated' ? ('run-once' as const) : ('skip' as const)
    }),
    id: w.id,
    name: w.name,
    enabled: w.enabled,
    triggers,
    do: { kind: 'prompt', prompt: w.prompt },
    folders: w.folder
      ? [w.folder, ...(prev?.folders.slice(1).filter((f) => f !== w.folder) ?? [])]
      : [],
    mode: w.mode === 'act' ? 'act' : 'observe',
    model: w.model,
    effort: w.effort,
    timeoutSeconds: w.timeoutSeconds,
    carryLastResult: w.carryLastResult,
    allowNetwork: w.allowNetwork === true,
    runOnBoot: w.runOnBoot,
    // `found` has no Worker spelling: it reads as silent, so silent must not overwrite it.
    notifyOn:
      prev?.notifyOn === 'found' && (w.notifyOn ?? 'silent') === 'silent'
        ? 'found'
        : (w.notifyOn ?? 'silent'),
    perFolder
  }
  if (w.systemPrompt !== undefined) out.systemPrompt = w.systemPrompt
  else delete out.systemPrompt
  if (w.extraReadCommands !== undefined) out.extraReadCommands = w.extraReadCommands
  else delete out.extraReadCommands
  if (w.pinnedAt !== undefined) out.pinnedAt = w.pinnedAt
  else delete out.pinnedAt
  // T545 D6: the default client is no field at all, as on a worker.
  if (w.provider !== undefined && w.provider !== DEFAULT_SESSION_PROVIDER) out.provider = w.provider
  else delete out.provider
  return out
}

/** The automation as today's engine sees it, or `undefined` when it has no interval prompt. */
export function toWorker(a: StoredAutomation): Worker | undefined {
  const interval = a.triggers.find((t) => t.kind === 'interval')
  if (interval?.kind !== 'interval' || a.do.kind !== 'prompt') return undefined
  const folder = a.folders[0] ?? ''
  const state = a.perFolder[folder]
  return {
    id: a.id,
    name: a.name,
    enabled: a.enabled,
    prompt: a.do.prompt,
    folder,
    everyMinutes: interval.everyMinutes,
    runOnBoot: a.runOnBoot,
    model: a.model,
    effort: a.effort,
    mode: a.mode,
    ...(a.provider !== undefined ? { provider: a.provider } : {}),
    timeoutSeconds: a.timeoutSeconds,
    carryLastResult: a.carryLastResult,
    notifyOn: a.notifyOn === 'found' ? 'silent' : a.notifyOn,
    allowNetwork: a.allowNetwork === true,
    ...(a.extraReadCommands ? { extraReadCommands: a.extraReadCommands } : {}),
    ...(a.systemPrompt !== undefined ? { systemPrompt: a.systemPrompt } : {}),
    failureStreak: state?.failureStreak ?? 0,
    ...(state?.paused ? { paused: state.paused } : {}),
    ...(a.pinnedAt !== undefined ? { pinnedAt: a.pinnedAt } : {})
  }
}

const STEWARD_RETIRED = 'steward-retired'

export interface LeftSteward {
  workerId: string
  missionId: string
  folder: string
}

/** The stewards a migration set aside, as boot needs them to remove what they left behind. */
export function stewardsOf(state: AutomationsState): LeftSteward[] {
  return (state.unmigrated ?? []).flatMap((entry) => {
    if (entry.reason !== STEWARD_RETIRED) return []
    const [w] = parseWorkers(JSON.stringify({ workers: [entry.raw] }))
    return w?.missionId ? [{ workerId: w.id, missionId: w.missionId, folder: w.folder }] : []
  })
}

/** The whole file's migration. A broken entry never stops the others. */
export function migrateSchedulers(text: string): AutomationsState {
  let entries: unknown[]
  try {
    const doc = JSON.parse(text) as { workers?: unknown }
    if (!Array.isArray(doc.workers)) throw new Error('no list of workers')
    entries = doc.workers
  } catch (e) {
    return { version: 1, automations: [], unmigrated: [{ raw: text, reason: String(e) }] }
  }
  const automations: StoredAutomation[] = []
  const unmigrated: UnmigratedEntry[] = []
  for (const raw of entries) {
    const [worker] = parseWorkers(JSON.stringify({ workers: [raw] }))
    if ((raw as { mode?: unknown } | null)?.mode === 'steward' || worker?.category === 'steward') {
      unmigrated.push({ raw, reason: STEWARD_RETIRED })
    } else if (worker) automations.push(fromWorker(worker, undefined, { by: 'migrated' }))
    else unmigrated.push({ raw, reason: 'not a worker: it needs an id and a folder' })
  }
  // BUG-166: the heal is in the copy (`allowNetwork` is explicit), and so is the notice it owes.
  const migrated = new Set(automations.map((a) => a.id))
  const owed = [
    ...pendingNoticeOf(text),
    ...workersLosingNetwork(text).filter((n) => migrated.has(n.id))
  ].filter((n, i, all) => all.findIndex((x) => x.id === n.id) === i)
  return {
    version: 1,
    automations,
    ...(unmigrated.length > 0 ? { unmigrated } : {}),
    ...(owed.length > 0 ? { pendingNetworkNotice: owed } : {})
  }
}
