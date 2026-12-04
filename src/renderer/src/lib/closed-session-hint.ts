/**
 * T2 (design.md §6 "Tab strip" → "Closing a running session's tab"). Closing a session tab only hides the session:
 * its process keeps running in the background (tabs shell spec "Close a session tab", AC-21). The first time the
 * operator closes the tab of a session that is still running, a one-time info toast says so and where to find it.
 * After that, nothing: the cue teaches the rule once and never nags.
 */
import { i18n } from '../i18n'
import { useUiStore } from '../stores/ui'

/** `localStorage` flag: the hint was shown once on this machine. */
export const CLOSED_SESSION_HINT_KEY = 'om2tab.tabs.closedSessionHintSeen'

function seen(): boolean {
  try {
    return localStorage.getItem(CLOSED_SESSION_HINT_KEY) === '1'
  } catch {
    return false
  }
}

function markSeen(): void {
  try {
    localStorage.setItem(CLOSED_SESSION_HINT_KEY, '1')
  } catch {
    /* private mode / quota: the hint may show again next launch, which is harmless */
  }
}

let shownThisRun = false

/**
 * Show the one-time "still running" hint after a session tab closed, when that session still owns a running
 * process. A session with nothing running (a cold transcript, a parked one) does not use up the hint.
 */
export function maybeShowClosedSessionHint(sessionLive: boolean): void {
  if (!sessionLive || shownThisRun || seen()) return
  shownThisRun = true
  markSeen()
  useUiStore().pushToast({
    kind: 'info',
    title: i18n.global.t('tabs.closedRunningTitle'),
    description: i18n.global.t('tabs.closedRunningBody'),
    timeoutMs: 10000,
    persist: false
  })
}

/** Tests only: forget the in-memory "shown" flag. */
export function resetClosedSessionHintForTests(): void {
  shownThisRun = false
}
