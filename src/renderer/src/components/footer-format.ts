/**
 * Pure chip-selection for the footer status bar.
 *
 * Decides WHICH telemetry chips render for the active session, in what order,
 * with their pre-formatted display value — so `StatusFooter.vue` stays dumb and
 * the additive null/empty rules (a chip is omitted when its datum is absent, so
 * the bar never flashes a blank chip) can't regress. Framework-free (type-only
 * imports + the pure `usage-format` helpers) → unit-testable in the node vitest
 * env (`tests/footer-format.test.ts`).
 */
import type { SessionTelemetry } from '../../../preload'
import type { Session } from '../stores/sessions'
import type { CapabilityGates } from '../../../shared/capability-gates'
import { formatCostUsd, formatLines } from './usage-format'
import { fmtTok } from './usage-dashboard-format'

export type FooterChipKey = 'model' | 'context' | 'tokens' | 'branch' | 'effort' | 'cost' | 'lines'

export interface FooterChip {
  key: FooterChipKey
  /** Pre-formatted display string (icon is chosen by `key` in the SFC). */
  value: string
}

/**
 * T545 D2: whether the footer waits for a status line from this row's client. A client with none
 * never sends one, so the footer shows no "no data yet" reason for it and asks main for no
 * transcript fallback. No gates (the default client before load) waits, as before.
 */
export function footerExpectsTelemetry(gates?: CapabilityGates): boolean {
  return gates === undefined || gates.statusLine.on
}

/**
 * Ordered chips for the active session: model · context · tokens · branch · effort ·
 * cost · lines. A chip is dropped when its field is null/empty (context is null
 * early in a session and post-`/compact`; branch is empty on non-git folders;
 * lines are dropped when both counts are 0; tokens until the turn has used some).
 */
export function footerSessionChips(
  tele: SessionTelemetry | null,
  session: Pick<Session, 'gitBranch'> | null,
  gates?: CapabilityGates
): FooterChip[] {
  const chips: FooterChip[] = []
  if (!tele) return chips
  // T545 D2: cost and context come from the client's usage reports; without them, no chip.
  const usage = gates?.usagePanels.on ?? true
  if (tele.modelName) chips.push({ key: 'model', value: tele.modelName })
  if (usage && tele.contextPercent != null)
    chips.push({ key: 'context', value: `${tele.contextPercent}%` })
  if (usage && tele.turnTokens) chips.push({ key: 'tokens', value: fmtTok(tele.turnTokens) })
  if (session?.gitBranch) chips.push({ key: 'branch', value: session.gitBranch })
  if (tele.effortLevel) chips.push({ key: 'effort', value: tele.effortLevel })
  if (usage && tele.costUsd != null) chips.push({ key: 'cost', value: formatCostUsd(tele.costUsd) })
  if ((tele.linesAdded ?? 0) !== 0 || (tele.linesRemoved ?? 0) !== 0)
    chips.push({ key: 'lines', value: formatLines(tele.linesAdded, tele.linesRemoved) })
  return chips
}

/**
 * The order in which the footer's left side lets its items go when it runs out of room (tabs shell S-9): the least
 * useful first, the model last. An item is shown whole or not at all, never cut.
 */
export const FOOTER_DROP_ORDER = [
  'lines',
  'branch',
  'effort',
  'cost',
  'tokens',
  'reason',
  'context',
  'provider',
  'orchestrator',
  'model'
] as const

/**
 * The keys to hide so the rest fits in `room` px. `items` are in screen order with their widths; `gap` sits between
 * two shown items. Items go in `order`; an item not named there is never hidden.
 */
export function fitFooterChips(
  items: { key: string; width: number }[],
  room: number,
  gap: number,
  order: readonly string[] = FOOTER_DROP_ORDER
): Set<string> {
  const hidden = new Set<string>()
  const used = (): number => {
    const shown = items.filter((i) => !hidden.has(i.key))
    return shown.reduce((sum, i) => sum + i.width, 0) + gap * Math.max(0, shown.length - 1)
  }
  for (const key of order) {
    if (used() <= room) break
    if (items.some((i) => i.key === key)) hidden.add(key)
  }
  return hidden
}
