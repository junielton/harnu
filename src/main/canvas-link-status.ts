/**
 * How linked work is going (canvas links S-4, spec
 * `docs/specs/2026-12-30-canvas-links-text/spec.md`).
 */
import type { PrRead, PrSnapshot } from './automations/github-reader'
import type { ColumnKey } from './roadmap-core'

export type LinkState =
  | 'backlog'
  | 'ready'
  | 'in-progress'
  | 'review'
  | 'done'
  | 'not-on-board'
  | 'draft'
  | 'open'
  | 'draft-failing'
  | 'open-failing'
  | 'merged'
  | 'closed'
  | 'unknown'

export const LINK_STATE_WORDS: Readonly<Partial<Record<LinkState, string>>> = {}

export interface LinkStateEntry {
  kind: 'card' | 'pr'
  ref: string
  state: LinkState
}

export interface LinkSource {
  root: string
  cardDir: string
  legacyCardDir?: string
  repo: string | null
}

export interface LinkStatusDeps {
  locate(boardPath: unknown): Promise<LinkSource | null>
  readPrs(root: string): Promise<PrRead>
  lastPrs(root: string): PrSnapshot | null
  ageMs(): number
  onRead(listener: (root: string, read: PrRead) => void): () => void
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  watchDir(dir: string, changed: () => void, failed: () => void): { close(): void }
}

export interface LinkStatus {
  watch(
    key: string,
    boardPath: unknown,
    links: unknown,
    send: (changed: LinkStateEntry[]) => void
  ): Promise<LinkStateEntry[]>
  drop(key: string): void
  dropSender(sender: number): void
  closeAll(): void
  open(): { panes: number; watchers: number; timers: number }
}

export function cardState(_column: ColumnKey | undefined): LinkState {
  return 'unknown'
}

export function prState(_pr: Record<string, unknown> | undefined): LinkState {
  return 'unknown'
}

export function createLinkStatus(_deps: LinkStatusDeps): LinkStatus {
  return {
    watch: async () => [],
    drop: () => {},
    dropSender: () => {},
    closeAll: () => {},
    open: () => ({ panes: 0, watchers: 0, timers: 0 })
  }
}
