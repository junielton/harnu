/**
 * Old delivery watchdogs (Automations phase 2, S-5): the one offer to review and remove them.
 *
 * Harnu's mission observer now raises stalled and parked steps itself, so a Scheduler worker that
 * runs `/harnu:delivery-watchdog` (or the older `/capy:` name) costs a `claude` process per tick
 * for nothing. They are still the operator's: nothing here pauses, edits or removes one on its own.
 *
 * - **Found** by their prompt, whatever their mode or author.
 * - **Offered once**: when at least one exists, Your move is Live and the offer was never filed,
 *   one `go_no_go` card is filed. Its Review opens the dialog over the Scheduler takeover.
 * - **Answered** by Keep them (removes nothing) or Remove (deletes exactly the ticked watchdogs
 *   through the Scheduler's own delete path). Either closes the card, and the answer is written
 *   to its own file, so neither a restart nor the queue's pruning files the card again.
 *
 * Every dependency is injected: this file reads no file and starts no process itself.
 */

import {
  closeCards,
  upsertStructured,
  type CardLane,
  type YourMoveCard,
  type YourMoveState
} from './core'

/** The one card's key: there is one offer per install, not one per worker or folder. */
export const WATCHDOG_SOURCE_KEY = 'old-delivery-watchdogs'

/** How far back the dialog counts a watchdog's runs. */
export const RUNS_WINDOW_MS = 7 * 86_400_000

/** The skill an old watchdog runs, under the current and the pre-rename prefix. */
const WATCHDOG_PROMPT = /^\s*\/(?:harnu|capy):delivery-watchdog(?![\w-])/

/** What was decided about the offer; persisted beside the Your move store. */
export interface WatchdogOffer {
  version: 1
  /** When the card was filed. Set once; a set value means it is never filed again. */
  filedAt?: number
  answer?: 'keep' | 'removed'
  answeredAt?: number
}

/** What this module reads of a Scheduler worker. */
export interface WatchdogWorker {
  id: string
  name: string
  folder: string
  /** Every project of the automation; `folder` alone when absent. */
  folders?: string[]
  prompt: string
  everyMinutes: number
  enabled: boolean
}

/** One row of the review dialog. */
export interface WatchdogRow {
  id: string
  name: string
  /** The first of `folders`. */
  folder: string
  folders: string[]
  everyMinutes: number
  enabled: boolean
  runsLast7Days: number
  /** Whether any of its repos still has an open mission; null when one could not be read. */
  openMission: boolean | null
}

export interface WatchdogStore {
  state(): YourMoveState
  transact<T>(decide: (s: YourMoveState) => { next: YourMoveState; result: T }): Promise<T>
}

export interface WatchdogReviewDeps {
  /** Every Scheduler worker, as stored. */
  workers(): Promise<WatchdogWorker[]>
  /** The Scheduler's own delete (worker, live tick and run history). */
  remove(id: string): Promise<void>
  /** The Your move store; null while it is not open. */
  store(): WatchdogStore | null
  readOffer(): Promise<WatchdogOffer>
  writeOffer(offer: WatchdogOffer): Promise<void>
  /** Whether Your move is Live: only then does a card reach the queue. */
  live(): boolean
  runsSince(workerId: string, since: number): Promise<number>
  openMission(folder: string): Promise<boolean | null>
  now(): number
  mintId(): string
}

export interface WatchdogReview {
  /** File the card if it is owed, refresh its count, or close it when no watchdog is left. */
  check(): Promise<void>
  /** The dialog's rows. */
  rows(): Promise<WatchdogRow[]>
  /** Keep them: removes nothing, closes the card, never files it again. */
  keep(): Promise<void>
  /** Remove: deletes the ticked ids that are old watchdogs, then answers like Keep them. */
  remove(ticked: readonly string[]): Promise<{ removed: string[] }>
}

/** Does this prompt run the delivery watchdog? Only a prompt that starts with the skill does. */
export function isOldWatchdog(prompt: string): boolean {
  return WATCHDOG_PROMPT.test(prompt)
}

export function oldWatchdogs<W extends Pick<WatchdogWorker, 'prompt'>>(workers: readonly W[]): W[] {
  return workers.filter((w) => isOldWatchdog(w.prompt))
}

/** The English text of the card; the queue renders `askKey` through `$t`. */
export function watchdogAsk(n: number): string {
  return n === 1
    ? '1 old delivery watchdog is no longer needed'
    : `${n} old delivery watchdogs are no longer needed`
}

const isOpenOffer = (s: YourMoveState): YourMoveCard | undefined =>
  s.cards.find(
    (c) =>
      c.closedAt === undefined && c.source === 'watchdogs' && c.sourceKey === WATCHDOG_SOURCE_KEY
  )

const closeOffer = (
  s: YourMoveState,
  reason: 'answered' | 'source-resolved',
  now: number
): YourMoveState => {
  const open = isOpenOffer(s)
  return open ? closeCards(s, new Set([open.id]), reason, now) : s
}

export function createWatchdogReview(deps: WatchdogReviewDeps): WatchdogReview {
  // One step at a time: a check racing an answer must never file the card after it was answered.
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn)
    chain = run.catch(() => undefined)
    return run
  }

  const answer = async (value: 'keep' | 'removed'): Promise<void> => {
    const offer = await deps.readOffer()
    const now = deps.now()
    await deps.writeOffer({ ...offer, version: 1, answer: value, answeredAt: now })
    const store = deps.store()
    if (store) await store.transact((s) => ({ next: closeOffer(s, 'answered', now), result: null }))
  }

  const anyOpenMission = async (folders: string[]): Promise<boolean | null> => {
    const answers = await Promise.all(folders.map((f) => deps.openMission(f).catch(() => null)))
    return answers.includes(true) ? true : answers.includes(null) ? null : false
  }

  return {
    check: () =>
      serial(async () => {
        const found = oldWatchdogs(await deps.workers())
        const store = deps.store()
        if (!store) return
        const now = deps.now()
        const open = isOpenOffer(store.state())
        if (found.length === 0) {
          if (open) {
            await store.transact((s) => ({
              next: closeOffer(s, 'source-resolved', now),
              result: null
            }))
          }
          return
        }
        const offer = await deps.readOffer()
        if (offer.answer !== undefined) return
        // Filed once: a card that was filed and then closed some other way is not filed again.
        if (!open && (offer.filedAt !== undefined || !deps.live())) return
        const lane: CardLane = open?.lane ?? 'live'
        const n = String(found.length)
        await store.transact((s) => ({
          next: upsertStructured(
            s,
            {
              // The offer belongs to no session: hygiene leaves this source alone.
              sessionId: '',
              folder: found[0].folder,
              kind: 'go_no_go',
              ask: watchdogAsk(found.length),
              askKey: { key: 'automations.update.row', params: { n } },
              source: 'watchdogs',
              sourceKey: WATCHDOG_SOURCE_KEY,
              lane
            },
            deps.mintId,
            now
          ),
          result: null
        }))
        if (!open) await deps.writeOffer({ ...offer, version: 1, filedAt: now })
      }),

    rows: async () => {
      const since = deps.now() - RUNS_WINDOW_MS
      const found = oldWatchdogs(await deps.workers())
      return Promise.all(
        found.map(async (w): Promise<WatchdogRow> => ({
          id: w.id,
          name: w.name,
          folder: w.folder,
          folders: w.folders ?? [w.folder],
          everyMinutes: w.everyMinutes,
          enabled: w.enabled,
          runsLast7Days: await deps.runsSince(w.id, since).catch(() => 0),
          openMission: await anyOpenMission(w.folders ?? [w.folder])
        }))
      )
    },

    keep: () => serial(() => answer('keep')),

    remove: (ticked) =>
      serial(async () => {
        const wanted = new Set(ticked)
        if (wanted.size === 0) return { removed: [] }
        const targets = oldWatchdogs(await deps.workers()).filter((w) => wanted.has(w.id))
        const removed: string[] = []
        for (const w of targets) {
          await deps.remove(w.id)
          removed.push(w.id)
        }
        await answer('removed')
        return { removed }
      })
  }
}
