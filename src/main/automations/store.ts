/**
 * Automations phase 3, S-3: `<userData>/automations.json`.
 *
 * Writes are queued and atomic, and a write lands on disk before it becomes the in-memory state, so
 * a failed write leaves both as they were. Only a missing file is a first boot. A file this Harnu
 * does not understand (an unknown `version`, broken JSON, a read error) opens **read-only**: every
 * save is refused with the reason and the file is never touched. Electron-free on purpose.
 */

import { promises as fs } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { parseProposal } from '../bots/bots-core'
import { generalHome } from '../bots/files'
import { atomicWriteFile } from '../mcp/atomic-write'
import { normalizePause } from '../scheduler-failure-core'
import type { NetworkLossNotice } from '../scheduler-store'
import type {
  Automation,
  AutomationsFile,
  Bot,
  BotProposal,
  FolderState,
  OwnProbe,
  QueuedRun,
  RemovedBot,
  SeenKey,
  UnmigratedEntry
} from './types'

/** What the file holds beyond the PRD type: the retired field a migrated worker may still carry. */
export type StoredAutomation = Automation & { extraReadCommands?: string[] }

export type AutomationsState = Omit<AutomationsFile, 'automations'> & {
  automations: StoredAutomation[]
  /** Entries of `botProposals` that do not read: written back as they were, and shown nowhere. */
  unreadProposals?: unknown[]
}

export class AutomationsReadOnlyError extends Error {
  readonly code = 'AUTOMATIONS_READ_ONLY'

  constructor(message: string) {
    super(message)
    this.name = 'AutomationsReadOnlyError'
  }
}

export interface AutomationsStore {
  /** Why every save is refused, or `undefined` when the store is writable. */
  readonly readOnly: string | undefined
  /** The committed state. Never mutate it: build a new one and commit it with {@link transact}. */
  state(): AutomationsState
  /**
   * Decide and commit in one serialized step: `decide` sees every earlier write. Returning the same
   * state writes nothing. Rejects with {@link AutomationsReadOnlyError} on a read-only store.
   */
  transact<T>(decide: (s: AutomationsState) => { next: AutomationsState; result: T }): Promise<T>
}

const empty = (): AutomationsState => ({ version: 1, automations: [] })

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const isSeenKey = (v: unknown): v is SeenKey =>
  isObject(v) && typeof v.key === 'string' && Number.isFinite(v.at)

const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string')

const isOwnProbe = (v: unknown): v is OwnProbe =>
  isObject(v) &&
  ((v.kind === 'write' && typeof v.file === 'string' && Number.isFinite(v.mtimeMs)) ||
    (v.kind === 'settle' && typeof v.by === 'string'))

/** T90: a held entry's probes, kept whole; one that is not well formed loses its hold. */
function readOwnHold(raw: unknown): { probes: OwnProbe[] } | undefined {
  if (!isObject(raw) || !Array.isArray(raw.probes) || raw.probes.length === 0) return undefined
  if (!raw.probes.every(isOwnProbe)) return undefined
  return { probes: raw.probes.map((p) => ({ ...p })) }
}

/** The well-formed queued runs, one per subject, the first kept (P5 S-4, R-8). */
function readQueue(raw: unknown): QueuedRun[] {
  if (!Array.isArray(raw)) return []
  const out: QueuedRun[] = []
  for (const q of raw) {
    if (
      !isObject(q) ||
      typeof q.subject !== 'string' ||
      typeof q.key !== 'string' ||
      typeof q.line !== 'string' ||
      !isStrings(q.also) ||
      !Number.isFinite(q.at) ||
      !Number.isFinite(q.closesAt) ||
      out.some((x) => x.subject === q.subject)
    ) {
      continue
    }
    out.push({
      subject: q.subject,
      key: q.key,
      line: q.line,
      also: q.also,
      at: q.at as number,
      closesAt: q.closesAt as number,
      ...(q.held === true ? { held: true as const } : {}),
      ...withOwnHold(readOwnHold(q.ownHold))
    })
  }
  return out
}

const withOwnHold = (
  h: { probes: OwnProbe[] } | undefined
): { ownHold?: { probes: OwnProbe[] } } => (h ? { ownHold: h } : {})

function readFolderState(raw: unknown): FolderState {
  const o = isObject(raw) ? raw : {}
  const paused = normalizePause(o.paused)
  const state: FolderState = {
    ...(o as Partial<FolderState>),
    failureStreak: typeof o.failureStreak === 'number' ? o.failureStreak : 0,
    // Phase 3 declared string keys and never wrote one; only `{ key, at }` reads (P5 S-4, R-3).
    seenKeys: Array.isArray(o.seenKeys) ? o.seenKeys.filter(isSeenKey) : []
  }
  if (paused) state.paused = paused
  else delete state.paused
  // The engine counts from these two: a hand-edited value that is not one is dropped.
  if (!Number.isFinite(state.lastRunAt)) delete state.lastRunAt
  const pending: unknown = state.pending
  if (!isObject(pending) || typeof pending.key !== 'string' || !Number.isFinite(pending.at)) {
    delete state.pending
  }
  const queue = readQueue(o.queue)
  if (queue.length > 0) state.queue = queue
  else delete state.queue
  // P5 S-5 (R-11): a mark that is not one is dropped; an answer that is not Run all is no answer.
  const many: unknown = o.manyEvents
  if (isObject(many) && Number.isFinite(many.since)) {
    state.manyEvents = {
      since: many.since as number,
      ...(many.answer === 'all' ? { answer: 'all' as const } : {})
    }
  } else delete state.manyEvents
  const missing: unknown = state.missingSkills
  if (
    !Array.isArray(missing) ||
    missing.length === 0 ||
    !missing.every((m) => typeof m === 'string' && m.length > 0)
  ) {
    delete state.missingSkills
  }
  return state
}

/** One stored entry in the current shape, or the reason it is not an automation. */
function readAutomation(raw: unknown): StoredAutomation | string {
  if (!isObject(raw)) return 'not an object'
  if (typeof raw.id !== 'string' || raw.id.length === 0) return 'no id'
  if (!Array.isArray(raw.folders) || !raw.folders.every((f) => typeof f === 'string')) {
    return 'no list of folders'
  }
  if (!Array.isArray(raw.triggers) || !raw.triggers.every(isObject)) return 'no list of triggers'
  if (!isObject(raw.do) || (raw.do.kind !== 'prompt' && raw.do.kind !== 'worker')) {
    return 'nothing to do'
  }
  const a = raw as unknown as StoredAutomation
  const perFolder: Record<string, FolderState> = {}
  if (isObject(raw.perFolder)) {
    for (const [folder, value] of Object.entries(raw.perFolder)) {
      perFolder[folder] = readFolderState(value)
    }
  }
  const out: StoredAutomation = {
    ...a,
    name: typeof a.name === 'string' ? a.name : '',
    enabled: a.enabled === true,
    subject: a.subject ?? 'upkeep',
    origin: a.origin ?? { by: 'operator' },
    conditions: Array.isArray(a.conditions) ? a.conditions : [],
    mode: a.mode === 'act' ? 'act' : 'observe',
    model: typeof a.model === 'string' ? a.model : 'haiku',
    effort: a.effort ?? 'low',
    timeoutSeconds: typeof a.timeoutSeconds === 'number' ? a.timeoutSeconds : 300,
    carryLastResult: a.carryLastResult === true,
    // BUG-166: only the literal `true` is an opt-in.
    allowNetwork: a.allowNetwork === true,
    ifMissed: a.ifMissed === 'run-once' ? 'run-once' : 'skip',
    runOnBoot: a.runOnBoot === true,
    notifyOn: ['failure', 'found', 'every'].includes(a.notifyOn) ? a.notifyOn : 'silent',
    perFolder
  }
  if (!(typeof out.pinnedAt === 'number' && Number.isFinite(out.pinnedAt))) delete out.pinnedAt
  if (!Number.isFinite(out.createdAt)) delete out.createdAt
  return out
}

function readNotices(raw: unknown): NetworkLossNotice[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((n): NetworkLossNotice[] =>
    isObject(n) && typeof n.id === 'string' && typeof n.folder === 'string' && n.folder.length > 0
      ? [{ id: n.id, name: typeof n.name === 'string' ? n.name : '', folder: n.folder }]
      : []
  )
}

const isBot = (v: unknown): v is Bot =>
  isObject(v) &&
  typeof v.id === 'string' &&
  v.id.length > 0 &&
  typeof v.name === 'string' &&
  (v.home === 'general' || v.home === 'repo') &&
  typeof v.folder === 'string' &&
  isAbsolute(v.folder) &&
  typeof v.slug === 'string' &&
  // It names a folder.
  /^[a-z0-9-]+$/.test(v.slug) &&
  // The file viewer opens everything in it.
  (v.home === 'repo' || v.folder === generalHome(v.slug)) &&
  isStrings(v.connectors)

const isRemovedBot = (v: unknown): v is RemovedBot =>
  isObject(v) &&
  typeof v.id === 'string' &&
  v.id.length > 0 &&
  typeof v.home === 'string' &&
  isAbsolute(v.home)

const isBotProposal = (v: unknown): v is BotProposal =>
  isObject(v) &&
  [v.id, v.botId, v.file, v.targetHash].every((x) => typeof x === 'string') &&
  Number.isFinite(v.readAt) &&
  (['open', 'moved', 'unfit'].includes(v.state as string) ||
    (['accepted', 'refused'].includes(v.state as string) && Number.isFinite(v.answeredAt))) &&
  isObject(v.change) &&
  // The rules its file had to keep.
  parseProposal(JSON.stringify({ ...v.change, title: v.title, reason: v.reason })) !== null

const every = (list: unknown, is: (v: unknown) => boolean): boolean =>
  list === undefined || (Array.isArray(list) && list.every(is))

/** Whether every bot of the file reads, removed ones too. One that does not would be left out of the others' gates. */
const botsRead = (doc: Record<string, unknown>): boolean =>
  every(doc.bots, isBot) && every(doc.removedBots, isRemovedBot)

/** The entries that read, and the ones that do not (kept as they were, never dropped). */
function readContents(doc: Record<string, unknown>): AutomationsState {
  const automations: StoredAutomation[] = []
  const unmigrated: UnmigratedEntry[] = Array.isArray(doc.unmigrated)
    ? (doc.unmigrated as UnmigratedEntry[])
    : []
  const unreadable: UnmigratedEntry[] = []
  for (const raw of Array.isArray(doc.automations) ? doc.automations : []) {
    const read = readAutomation(raw)
    if (typeof read === 'string') unreadable.push({ raw, reason: read })
    else automations.push(read)
  }
  const kept = [...unmigrated, ...unreadable]
  const notices = readNotices(doc.pendingNetworkNotice)
  const bots = Array.isArray(doc.bots) ? doc.bots.filter(isBot) : []
  const removedBots = Array.isArray(doc.removedBots) ? doc.removedBots.filter(isRemovedBot) : []
  const stored: unknown[] = Array.isArray(doc.botProposals) ? doc.botProposals : []
  const proposals = stored.filter(isBotProposal)
  const unreadProposals = stored.filter((p) => !isBotProposal(p))
  return {
    version: doc.version === 2 ? 2 : 1,
    automations,
    ...(bots.length > 0 ? { bots } : {}),
    ...(removedBots.length > 0 ? { removedBots } : {}),
    ...(proposals.length > 0 ? { botProposals: proposals } : {}),
    ...(unreadProposals.length > 0 ? { unreadProposals } : {}),
    ...(kept.length > 0 ? { unmigrated: kept } : {}),
    ...(notices.length > 0 ? { pendingNetworkNotice: notices } : {})
  }
}

const UNTOUCHED = 'The file was not changed.'

export function parseAutomationsFile(text: string): { state: AutomationsState; readOnly?: string } {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    return { state: empty(), readOnly: `automations.json is not valid JSON. ${UNTOUCHED}` }
  }
  if (!isObject(doc)) {
    return { state: empty(), readOnly: `automations.json has an unexpected shape. ${UNTOUCHED}` }
  }
  if (doc.version !== 1 && doc.version !== 2) {
    return {
      state: readContents(doc),
      readOnly:
        `automations.json is version ${String(doc.version)}, which this Harnu does not know. ` +
        `Automations are read-only until you update Harnu. ${UNTOUCHED}`
    }
  }
  if (!Array.isArray(doc.automations)) {
    return { state: empty(), readOnly: `automations.json has no list of automations. ${UNTOUCHED}` }
  }
  if (!botsRead(doc)) {
    return {
      state: readContents(doc),
      readOnly: `automations.json has a bot that could not be read. ${UNTOUCHED}`
    }
  }
  return { state: readContents(doc) }
}

/** Version 2 from the first bot on, and never back: an older Harnu would drop the bots on a save. */
const versioned = (prev: AutomationsState, next: AutomationsState): AutomationsState => {
  const version = prev.version === 2 || (next.bots ?? []).length > 0 ? 2 : next.version
  return version === next.version ? next : { ...next, version }
}

function serialize({ unreadProposals, ...s }: AutomationsState): string {
  const file = unreadProposals
    ? { ...s, botProposals: [...(s.botProposals ?? []), ...unreadProposals] }
    : s
  return JSON.stringify(file, null, 2) + '\n'
}

async function write(filePath: string, body: string): Promise<void> {
  await fs.mkdir(dirname(filePath), { recursive: true })
  await atomicWriteFile(filePath, body, 0o600)
}

/**
 * Open the store. `seed` runs only when there is no file at all (the one-time migration): what it
 * returns is written before the store opens, and `null` writes nothing.
 */
export async function openAutomationsStore(
  filePath: string,
  seed?: () => Promise<AutomationsState | null>
): Promise<AutomationsStore> {
  let state = empty()
  let readOnly: string | undefined
  let text: string | null = null
  try {
    text = await fs.readFile(filePath, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      readOnly = `automations.json could not be read: ${messageOf(e)}. ${UNTOUCHED}`
    }
  }
  if (text !== null) {
    ;({ state, readOnly } = parseAutomationsFile(text))
  } else if (!readOnly && seed) {
    try {
      const seeded = await seed()
      if (seeded) {
        const body = serialize(seeded)
        // Shown even if the write below fails: an empty list would read as "your workers are gone".
        state = parseAutomationsFile(body).state
        await write(filePath, body)
      }
    } catch (e) {
      readOnly =
        `The workers could not be moved into automations.json: ${messageOf(e)}. ` +
        'Harnu tries again at the next start.'
    }
  }

  let queue: Promise<unknown> = Promise.resolve()
  return {
    readOnly,
    state: () => state,
    transact: (decide) => {
      const job = async (): Promise<ReturnType<typeof decide>['result']> => {
        if (readOnly) throw new AutomationsReadOnlyError(readOnly)
        const { next: decided, result } = decide(state)
        const next = versioned(state, decided)
        if (next !== state) {
          const body = serialize(next)
          if (body !== serialize(state)) {
            await write(filePath, body)
            // Memory is exactly what the file says, so a second boot reads what this one holds.
            state = parseAutomationsFile(body).state
          }
        }
        return result
      }
      const run = queue.then(job, job)
      queue = run.catch(() => undefined)
      return run
    }
  }
}
