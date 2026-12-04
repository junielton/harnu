/**
 * T2 (design.md §6 "Tab strip" → "Closing a running session's tab"). Closing a session tab only hides the session:
 * its process keeps running in the background (tabs shell spec "Close a session tab", AC-21). The first time the
 * operator closes the tab of a session that is still running, a one-time info toast says so and where to find it.
 * After that, nothing: the cue teaches the rule once and never nags.
 */
import { watch } from 'vue'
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

function unmarkSeen(): void {
  try {
    localStorage.removeItem(CLOSED_SESSION_HINT_KEY)
  } catch {
    /* private mode: nothing was stored */
  }
}

let shownThisRun = false

const HINT_TIMEOUT_MS = 10000

/**
 * Show the one-time "still running" hint after a session tab closed, when that session still owns a running
 * process. A session with nothing running (a cold transcript, a parked one) does not use up the hint.
 *
 * A browser page is a native view the app freezes while a toast overlaps it, so the hint never stands over one:
 * a close that leaves a page on screen waits for a later close, and a page that comes on screen while the hint is up
 * (`pageOnScreen` turns true) takes it down at once. A hint taken down that way was never read, so it is not used
 * up: the flag is cleared and a later close shows it again.
 */
export function maybeShowClosedSessionHint(
  sessionLive: boolean,
  pageOnScreen: () => boolean = () => false
): void {
  if (!sessionLive || shownThisRun || seen() || pageOnScreen()) return
  shownThisRun = true
  markSeen()
  const ui = useUiStore()
  const id = ui.pushToast({
    kind: 'info',
    title: i18n.global.t('tabs.closedRunningTitle'),
    description: i18n.global.t('tabs.closedRunningBody'),
    timeoutMs: HINT_TIMEOUT_MS,
    persist: false
  })
  const stop = watch(pageOnScreen, (page) => {
    if (!page) return
    // Closed with its X already: the operator read it, so it stays used up.
    if (!ui.toasts.some((t) => t.id === id)) {
      stop()
      return
    }
    ui.dismissToast(id)
    stop()
    shownThisRun = false
    unmarkSeen()
  })
  // The watcher lives only as long as the toast can be on screen.
  setTimeout(stop, HINT_TIMEOUT_MS)
}

/** Tests only: forget the in-memory "shown" flag. */
export function resetClosedSessionHintForTests(): void {
  shownThisRun = false
}
