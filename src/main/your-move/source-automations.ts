/**
 * Automations P4 S-3: each Needs you row of the Automations takeover is also a Your move card
 * (`docs/specs/2026-12-08-automations-p4-screen/spec.md` §Needs you, "Your move").
 *
 * - **One card per occurrence** of a sign-in, failures, folder-gone, transient (past 24 hours),
 *   usage-limit (reset more than 5 hours away) or many-events (P5 S-5, a `decide` card with both
 *   answers) row. Its `sourceKey` is the
 *   row id plus the row's `since`, so a cause that clears and comes back is a new card. While a row
 *   stands its card stays the same card, even when the row narrows (one of five automations signs in
 *   again by itself) and its `since` moves.
 * - **The folder is a label**: the first affected project, alphabetically, whose folder has Your
 *   move on. No card is filed when every affected folder has it off, and the card has no session.
 *   So hygiene, expiry, a folder leaving the sidebar and `remove_folder`'s `OPEN_CARDS` all leave
 *   it alone (`hygiene.ts`, `core.ts`, `mcp/tool-handlers.ts`).
 * - **Closed by its source**: `source-resolved` when the row leaves. A card the operator closed is
 *   not filed again while the same occurrence stands (its row started before the close); the row
 *   itself stays on the screen, which never depends on the queue.
 * - Phase 2's watchdogs row is not filed here: phase 2's own `watchdogs` card stands for it.
 *
 * Pure, plus a small hub: the Automations shell publishes its rows, the Your move shell listens.
 */

import type { NeedsAction, NeedsRow } from '../automations/needs-core'
import {
  closeCards,
  upsertStructured,
  type CardKind,
  type CardLane,
  type NeedsPointer,
  type StructuredDraft,
  type YourMoveCard,
  type YourMoveState
} from './core'

export const AUTOMATIONS_SOURCE = 'automations'

export interface AutomationsCardCtx {
  /** The lane a new card goes to; null when Your move is Off, and nothing is filed. */
  lane: CardLane | null
  /** Is Your move switched off for this folder? */
  folderOff(folder: string): boolean
  mintId(): string
  now: number
}

const KIND: Readonly<Record<string, CardKind>> = {
  signin: 'do',
  failures: 'check',
  'folder-gone': 'provide',
  // Mission step stp-12: pauses Harnu can resume, like `failures`; the card's action is Try again.
  transient: 'check',
  'usage-limit': 'check',
  // Delta 1: the operator removes the old entries; the card's action is Remove (its confirm first).
  unmigrated: 'do',
  // P5 S-5 (R-11): Run all, or Only the newest 5; either one clears it.
  'many-events': 'decide',
  // Automations P6: one card per worker cause (PRD §5.4).
  'worker-question': 'decide',
  'worker-approval': 'go_no_go',
  'worker-limit': 'go_no_go',
  'worker-stopped': 'check',
  'worker-confirm': 'go_no_go',
  'worker-transient': 'check'
}

const SOLVES: ReadonlySet<NeedsAction> = new Set([
  'copyCommand',
  'tryAgain',
  'chooseFolder',
  'removeUnmigrated',
  'runAll',
  'onlyNewest',
  'answer',
  'reviewPrompt',
  'extend',
  'confirmNo',
  'confirmYes'
])

/** The row id a card stands for: its `needs` pointer, or the key before the `@since`. */
export function rowIdOfCard(c: YourMoveCard): string | undefined {
  if (c.source !== AUTOMATIONS_SOURCE) return undefined
  return c.needs?.rowId ?? c.sourceKey?.slice(0, c.sourceKey.lastIndexOf('@'))
}

/** The rows a card is filed for. */
const carded = (rows: readonly NeedsRow[]): NeedsRow[] => rows.filter((r) => r.kind in KIND)

/** The card's label: the first affected folder, alphabetically, that has Your move on. */
function labelFor(row: NeedsRow, ctx: AutomationsCardCtx): string | null {
  const named = [...row.subjects.flatMap((s) => s.folders), ...(row.cardFolders ?? [])]
  const folders = [...new Set(named)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return folders.find((f) => !ctx.folderOff(f)) ?? null
}

function pointer(row: NeedsRow): NeedsPointer {
  const solving = row.actions.filter((a) => SOLVES.has(a)) as Array<NeedsPointer['action']>
  // The last is the one that solves it; a row with several answers carries the others too.
  const action = solving[solving.length - 1]
  const also = solving.slice(0, -1)
  return {
    rowId: row.id,
    action,
    ...(also.length > 0 ? { also } : {}),
    ...(action === 'copyCommand' && row.command ? { command: row.command } : {}),
    ...(action === 'chooseFolder' && row.folder ? { folder: row.folder } : {}),
    ...((action === 'answer' || action === 'reviewPrompt') && row.worker?.sessionId
      ? { sessionId: row.worker.sessionId }
      : {})
  }
}

function draftOf(
  row: NeedsRow,
  folder: string,
  sourceKey: string,
  lane: CardLane
): StructuredDraft & { needs: NeedsPointer } {
  return {
    sessionId: '',
    folder,
    kind: KIND[row.kind],
    ask: row.ask,
    askKey: { key: row.text.key, params: { ...row.text.params } },
    source: AUTOMATIONS_SOURCE,
    sourceKey,
    lane,
    needs: pointer(row)
  }
}

/** Closed by the operator (or anything but its source) after this occurrence began. */
const dismissedSince = (s: YourMoveState, rowId: string, since: number): boolean =>
  s.cards.some(
    (c) =>
      c.closedAt !== undefined &&
      c.closedBy !== 'source-resolved' &&
      rowIdOfCard(c) === rowId &&
      c.closedAt >= since
  )

/** Make the open `automations` cards match the rows as they are now. */
export function syncAutomationCards(
  s: YourMoveState,
  rows: readonly NeedsRow[],
  ctx: AutomationsCardCtx
): YourMoveState {
  const wanted = new Map(carded(rows).map((r) => [r.id, r]))
  const openFor = new Map<string, YourMoveCard>()
  const resolved = new Set<string>()
  for (const c of s.cards) {
    if (c.closedAt !== undefined || c.source !== AUTOMATIONS_SOURCE) continue
    const rowId = rowIdOfCard(c)
    if (rowId === undefined || !wanted.has(rowId) || openFor.has(rowId)) resolved.add(c.id)
    else openFor.set(rowId, c)
  }
  let next = resolved.size > 0 ? closeCards(s, resolved, 'source-resolved', ctx.now) : s
  for (const row of wanted.values()) {
    const open = openFor.get(row.id)
    const label = labelFor(row, ctx)
    if (open) {
      // Refreshed in place, under the key it was filed with; its folder stays while none is on.
      const draft = draftOf(row, label ?? open.folder, open.sourceKey as string, open.lane)
      next = upsertStructured(next, draft, ctx.mintId, ctx.now)
      continue
    }
    if (ctx.lane === null || label === null || dismissedSince(next, row.id, row.since)) continue
    next = upsertStructured(
      next,
      draftOf(row, label, `${row.id}@${row.since}`, ctx.lane),
      ctx.mintId,
      ctx.now
    )
  }
  return next
}

// ── the hub ──────────────────────────────────────────────────────────────────

type Listener = (rows: readonly NeedsRow[]) => void

const listeners = new Set<Listener>()
let latest: readonly NeedsRow[] | null = null

/** The Automations shell: the rows changed. */
export function publishNeedsRows(rows: readonly NeedsRow[]): void {
  latest = rows
  for (const l of listeners) l(rows)
}

/** The Your move shell: told of every change, and at once of the last rows if there are some. */
export function subscribeNeedsRows(listener: Listener): () => void {
  listeners.add(listener)
  if (latest) listener(latest)
  return () => listeners.delete(listener)
}

/** The last rows published, or null before the first. */
export function latestNeedsRows(): readonly NeedsRow[] | null {
  return latest
}
