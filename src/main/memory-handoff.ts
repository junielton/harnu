/**
 * The shell of the typed handoff (memory U2). Stub: the tests come first.
 */

import type { PrEntry } from './pr-stack-core'

export interface HandoffDeps {
  now: () => number
  locale: () => string
  /** The repo's last-known PRs, whatever their state, without asking GitHub. */
  prs: (folder: string) => Promise<{ prs: PrEntry[]; at: number } | null>
  log: (message: string) => void
}

export interface HandoffWriteOptions {
  /** A debounced write: skipped when the page would not change. */
  trailing?: boolean
  /** Work to wait for before deriving (the digest of the same edge). */
  after?: Promise<unknown>
}

export type HandoffWriter = (
  folder: string,
  sessionId: string,
  opts?: HandoffWriteOptions
) => Promise<void>

export function createHandoffWriter(_deps: HandoffDeps): HandoffWriter {
  return async () => undefined
}

export function pendingHandoffWrite(_memoryDir: string): Promise<void> | undefined {
  return undefined
}

export function readBranchSnapshot(_memoryDir: string, _branchKey: string): string | undefined {
  return undefined
}
