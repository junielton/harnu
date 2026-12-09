/**
 * Automations P4 S-3: the Needs you rows as Your move cards (stub; the source comes next).
 */

import type { NeedsRow } from '../automations/needs-core'
import type { CardLane, YourMoveState } from './core'

export const AUTOMATIONS_SOURCE = 'automations'

export interface AutomationsCardCtx {
  lane: CardLane | null
  folderOff(folder: string): boolean
  mintId(): string
  now: number
}

export function syncAutomationCards(
  s: YourMoveState,
  _rows: readonly NeedsRow[],
  _ctx: AutomationsCardCtx
): YourMoveState {
  return s
}
