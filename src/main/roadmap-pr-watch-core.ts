/**
 * T5 — pure core of "move a dispatched card to Review when its PR opens".
 *
 * Two sources feed one writer (`moveCardToReview` in `roadmap-ipc.ts`): the PR
 * poll (any agent, any PR opened by hand) and the Claude Code `PostToolUse`
 * hook on `gh pr create` (the fast path). This file holds the decisions both
 * make, with no IO, so they are unit-testable without Electron or `gh`.
 */

import type { ThrottleState } from './github-budget-core'

/** The PR facts the poll reads; a structural subset of `PrEntry`. */
export interface WatchPr {
  number: number
  branch: string
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  isDraft: boolean
}

/** The card facts both sources read; a structural subset of `RoadmapCard`. */
export interface WatchCard {
  slug: string
  id?: string
  status: string
  executedIn?: string
  session?: string
  /** The dispatch substrate; unset resolves to `session` (`resolveCardSubstrate`). */
  substrate?: string
}

/** Poll cadence at `normal` budget (spec A-6). */
export const POLL_NORMAL_MS = 2 * 60_000
/** Poll cadence at `low` budget. */
export const POLL_LOW_MS = 10 * 60_000
/** How soon a skipped pass (reads paused, budget exhausted) looks again, without calling `gh`. */
export const POLL_RECHECK_MS = 60_000

/**
 * The cards the poll asks GitHub about: In Progress, dispatched to a `worktree`
 * (a branch Harnu cut for that card alone), with an `executedIn` branch (A-13).
 * A `session` or `teammate` card runs on whatever branch its folder was on, so an
 * open PR there may predate the dispatch or belong to another card; the hook,
 * which is bound to the card's own session, is what moves those.
 */
export function candidateCards<C extends WatchCard>(cards: readonly C[]): C[] {
  return cards.filter(
    (c) => c.status === 'in-progress' && !!c.executedIn && c.substrate === 'worktree'
  )
}

/**
 * The open PRs whose head is the card's `executedIn` branch, lowest number
 * first (spec A-8). A draft counts (D-2 / A-2): it hands the work off and frees
 * the WIP slot as much as a ready one does. Closed and merged PRs never move a
 * card. Empty when none qualifies.
 */
export function openPrsForCard(card: WatchCard, prs: readonly WatchPr[]): number[] {
  if (!card.executedIn) return []
  return prs
    .filter((p) => p.state === 'OPEN' && p.branch === card.executedIn)
    .map((p) => p.number)
    .sort((a, b) => a - b)
}

/** The evidence refs for a list of PR numbers (`pr:#N`), in order. */
export function prEvidence(numbers: readonly number[]): string[] {
  return numbers.map((n) => `pr:#${n}`)
}

/**
 * When the next poll pass may call `gh`, given the GitHub budget: 2 minutes at
 * `normal`, 10 at `low`, and `null` (do not call; look again later) while reads
 * are paused or the budget is exhausted.
 */
export function pollDelayMs(state: ThrottleState, readsPaused: boolean): number | null {
  if (readsPaused || state === 'exhausted') return null
  return state === 'low' ? POLL_LOW_MS : POLL_NORMAL_MS
}

/**
 * `gh pr create` as the command of one shell segment: after a start of line or
 * a `&&`, `;`, `||` or `|`, optionally behind `rtk ` (the token proxy) or an
 * env assignment. Never matches `gh pr view` or `echo "gh pr create"`.
 */
const PR_CREATE_RE =
  /(?:^|&&|\|\||[;|\n])\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:rtk\s+)?gh\s+pr\s+create\b/

/** A GitHub PR URL; the first one in a `gh pr create` output is the PR it opened. */
const PR_URL_RE = /https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/pull\/\d+/

/** True when a Bash command runs `gh pr create`. */
export function isPrCreateCommand(command: unknown): boolean {
  return typeof command === 'string' && PR_CREATE_RE.test(command)
}

/**
 * The PR URL a `PostToolUse` payload for `gh pr create` reports, or `null`
 * when the command is something else or the output holds no PR URL (the create
 * failed). `tool_response` is an object (`stdout`, `stderr`) or a string,
 * depending on the Claude Code version, so it is searched as text.
 */
export function prUrlFromHook(toolInput: unknown, toolResponse: unknown): string | null {
  const command =
    toolInput && typeof toolInput === 'object'
      ? (toolInput as Record<string, unknown>).command
      : undefined
  if (!isPrCreateCommand(command)) return null
  let text: string
  if (typeof toolResponse === 'string') text = toolResponse
  else {
    try {
      text = JSON.stringify(toolResponse ?? '')
    } catch {
      return null
    }
  }
  const m = text.match(PR_URL_RE)
  return m ? m[0] : null
}

/**
 * The card a session is bound to: `session:` equals the hook's session id, or
 * still holds the `synthetic-…` id the dispatch wrote and that id re-keyed to
 * it (`resolveAlias`). In Progress cards win over others; `null` when none.
 */
export function cardForSession<C extends WatchCard>(
  cards: readonly C[],
  sessionId: string,
  resolveAlias: (key: string) => string
): C | null {
  if (!sessionId) return null
  const bound = cards.filter(
    (c) => !!c.session && (c.session === sessionId || resolveAlias(c.session) === sessionId)
  )
  return bound.find((c) => c.status === 'in-progress') ?? bound[0] ?? null
}

/** The one Activity line an automatic move writes (English, like every main-process notice). */
export function moveNoticeTitle(card: WatchCard, prNumber: number): string {
  return `Moved ${card.id ?? card.slug} to Review — PR #${prNumber} opened`
}
