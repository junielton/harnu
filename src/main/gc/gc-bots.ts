// Which worktrees hold a bot (Automations P8): the one it lives in, whose `.harnu/bots/<name>` git
// ignores in most projects, so no archive ref holds its notes, and the ones its routines are set to run
// in. Cleanup never removes or shelves one on its own; the operator can, once told.
//
// Only the bots of the operator's own list count, never a folder on disk that looks like one: a bot
// could make those. A list that cannot be read is not an empty one, so it keeps every worktree back.

import { promises as fs } from 'node:fs'
import { sleep } from '../sleep'
import { isInside } from '../containers/containers-core'
import type { StoredAutomation } from '../automations/store'
import type { Bot } from '../automations/types'
import type { ReapItem } from '../reaper/reaper-core'
import { botCode, canonicalPathKey, type BotInside, type CanonicalPath } from './bundle-core'
import { resolveRealPaths } from './gc-shell'

export interface BotFacts {
  bots: ReadonlyArray<Pick<Bot, 'id' | 'name' | 'folder' | 'real'>>
  automations: ReadonlyArray<Pick<StoredAutomation, 'ownerBot' | 'folders' | 'realFolders'>>
  /** Why the store does not save: it was damaged, or a newer Harnu wrote it. */
  readOnly?: string
}

/** One folder a bot needs. `notes`: its own files are in it. */
export interface BotClaim {
  botId: string
  name: string
  folder: string
  notes: boolean
}

export interface BotClaims {
  claims: BotClaim[]
  /** The list could not be read, or not all of it: any worktree may hold a bot that is not in `claims`. */
  unread: boolean
}

/** Every folder the bots of the list need. A removed bot is not in it, though its routines still are. */
export function botClaims({ bots, automations }: BotFacts): BotClaim[] {
  const out: BotClaim[] = []
  const byId = new Map(bots.map((b) => [b.id, b]))
  const add = (b: BotFacts['bots'][number], folder: string | undefined, notes: boolean): void => {
    if (folder) out.push({ botId: b.id, name: b.name, folder, notes })
  }
  for (const b of bots) {
    // A bot's files are in its folder, or under it: `botHome`.
    add(b, b.folder, true)
    add(b, b.real, true)
  }
  for (const a of automations) {
    const b = a.ownerBot === undefined ? undefined : byId.get(a.ownerBot)
    if (!b) continue
    for (const f of [...a.folders, ...Object.values(a.realFolders ?? {})]) add(b, f, false)
  }
  return out
}

/** The bots that need `folder` or anything inside it, each once, by name. */
export function botsInside(
  folder: string,
  claims: readonly BotClaim[],
  canonical: CanonicalPath,
  platform: string
): BotInside[] {
  if (claims.length === 0) return []
  const keys = (p: string): string[] => [
    canonicalPathKey(canonical(p).path, platform),
    canonicalPathKey(p, platform)
  ]
  const roots = keys(folder).filter((k) => k !== '')
  const found = new Map<string, BotInside>()
  for (const c of claims) {
    if (!keys(c.folder).some((k) => k !== '' && roots.some((r) => isInside(k, r)))) continue
    found.set(c.botId, {
      id: c.botId,
      name: c.name,
      notes: c.notes || found.get(c.botId)?.notes === true
    })
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** The bots in each worktree, by item id; a worktree without one is not in it. */
export function botsByItem(
  items: readonly ReapItem[],
  claims: readonly BotClaim[],
  canonical: CanonicalPath,
  platform: string
): Map<string, BotInside[]> {
  const out = new Map<string, BotInside[]>()
  for (const item of items) {
    const bots = item.path ? botsInside(item.path, claims, canonical, platform) : []
    if (bots.length > 0) out.set(item.id, bots)
  }
  return out
}

// ---- the list, as the Scheduler holds it --------------------------------------------------------

/** Answers from memory at once: null while the store is not read yet, so a scan never waits on it. */
export type BotSource = () => Promise<BotFacts | null>

let source: BotSource | null = null
let loaded: () => Promise<void> = async () => undefined

/** The Scheduler gives its reader when it registers. Until then the list is unread, never empty. */
export function setBotSource(
  fn: BotSource | null,
  whenLoaded: () => Promise<void> = async () => undefined
): void {
  source = fn
  loaded = whenLoaded
}

/** A list that takes longer than this to open is not one that is only starting. */
const LOAD_WAIT_MS = 10_000

/** For what may wait while Harnu starts, unlike a scan: until the list is open, or for a while at most. */
export async function botListLoaded(): Promise<void> {
  await Promise.race([loaded(), sleep(LOAD_WAIT_MS)])
}

export async function readBotClaims(): Promise<BotClaims> {
  const facts = source ? await source().catch(() => null) : null
  if (!facts) return { claims: [], unread: true }
  return { claims: botClaims(facts), unread: facts.readOnly !== undefined }
}

/** What the list of bots says of one folder. */
export interface BotsNow {
  bots: BotInside[]
  unread: boolean
}

/** What the list says of one folder right now, on the disk's own paths. */
export async function botsAt(folder: string): Promise<BotsNow> {
  const { claims, unread } = await readBotClaims()
  if (claims.length === 0) return { bots: [], unread }
  const canonical = await resolveRealPaths([folder, ...claims.map((c) => c.folder)], (p) =>
    fs.realpath(p)
  )
  return { bots: botsInside(folder, claims, canonical, process.platform), unread }
}

/** Why nothing but the operator's own confirm may remove `folder` right now, or null. */
export async function botHold(folder: string): Promise<ReturnType<typeof botCode>> {
  const { bots, unread } = await botsAt(folder)
  return botCode({ bots, ...(unread ? { botsUnread: true } : {}) })
}
