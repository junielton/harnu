/**
 * Automations P4 S-3: the Needs you rows (stub; the rows come with the next commit).
 */

import type { SignInService } from '../scheduler-failure-core'
import type { Automation } from './types'

export type NeedsKind = 'signin' | 'failures' | 'folder-gone' | 'watchdogs'
export type NeedsTone = 'red' | 'amber'
export type NeedsAction =
  'open' | 'copyCommand' | 'tryAgain' | 'chooseFolder' | 'removeHere' | 'keep' | 'review'

export interface NeedsSubject {
  automationId: string
  name: string
  folders: string[]
}

export interface NeedsRow {
  id: string
  kind: NeedsKind
  tone: NeedsTone
  since: number
  subjects: NeedsSubject[]
  actions: NeedsAction[]
  text: { key: string; params: Record<string, string> }
  ask: string
  service?: SignInService
  command?: string
  folder?: string
  lastOf?: string[]
}

export interface WatchdogNeed {
  n: number
  since: number
}

export interface NeedsInput<A extends Automation = Automation> {
  automations: readonly A[]
  watchdogs?: WatchdogNeed | null
}

export interface NeedsActRequest {
  rowId: string
  action: NeedsAction
  folder?: string
}

export type NeedsPlan<A extends Automation = Automation> =
  | { tryAgain: string[] }
  | { write: A[] }
  | { copy: string }
  | { keepWatchdogs: true }
  | { error: 'ROW_NOT_FOUND' | 'NOT_AN_ACTION' | 'BAD_FOLDER' }

export function needsRows<A extends Automation>(_input: NeedsInput<A>): NeedsRow[] {
  return []
}

export function planNeedsAct<A extends Automation>(
  _input: NeedsInput<A>,
  _req: NeedsActRequest
): NeedsPlan<A> {
  return { error: 'ROW_NOT_FOUND' }
}
