/**
 * Old delivery watchdogs (Automations phase 2, S-5): the offer to review and remove them.
 *
 * Red stub: the shape the tests drive, with no behaviour yet.
 */

import type { YourMoveState } from './core'

export const WATCHDOG_SOURCE_KEY = 'old-delivery-watchdogs'

export interface WatchdogOffer {
  version: 1
  filedAt?: number
  answer?: 'keep' | 'removed'
  answeredAt?: number
}

export interface WatchdogWorker {
  id: string
  name: string
  folder: string
  prompt: string
  everyMinutes: number
  enabled: boolean
}

export interface WatchdogRow {
  id: string
  name: string
  folder: string
  everyMinutes: number
  enabled: boolean
  runsLast7Days: number
  openMission: boolean | null
}

export interface WatchdogStore {
  state(): YourMoveState
  transact<T>(decide: (s: YourMoveState) => { next: YourMoveState; result: T }): Promise<T>
}

export interface WatchdogReviewDeps {
  workers(): Promise<WatchdogWorker[]>
  remove(id: string): Promise<void>
  store(): WatchdogStore | null
  readOffer(): Promise<WatchdogOffer>
  writeOffer(offer: WatchdogOffer): Promise<void>
  live(): boolean
  runsSince(workerId: string, since: number): Promise<number>
  openMission(folder: string): Promise<boolean | null>
  now(): number
  mintId(): string
}

export function isOldWatchdog(_prompt: string): boolean {
  return false
}

export function createWatchdogReview(_deps: WatchdogReviewDeps): {
  check(): Promise<void>
  rows(): Promise<WatchdogRow[]>
  keep(): Promise<void>
  remove(ticked: readonly string[]): Promise<{ removed: string[] }>
} {
  return {
    check: async () => undefined,
    rows: async () => [],
    keep: async () => undefined,
    remove: async () => ({ removed: [] })
  }
}
