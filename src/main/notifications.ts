import {
  ipcMain,
  Notification,
  type BrowserWindow,
  type NotificationConstructorOptions
} from 'electron'

/**
 * Main-process notifier (os-notifications spec §5). The renderer store makes the
 * *decision* (which transition, with what label — `session-notify.ts`) and sends
 * `notify:show`; main only *renders* the native `Notification` and, on click,
 * focuses the window and tells the renderer to select that session.
 *
 * `shouldShowNotification` / `buildNotificationOptions` are pure (no electron
 * state) so they're unit-tested; `registerNotifications` is the thin shell. The
 * app icon is injected by `index.ts` (which owns the `?asset` import) so this
 * module never pulls an electron-vite asset and stays node-loadable for tests.
 */

export interface NotifyPayload {
  title: string
  body?: string
  /** Absent for a notice about the app itself: a click only focuses the window. */
  sessionId?: string
  /**
   * Where a click should take the operator (T44 S4). Default (absent) selects
   * `sessionId`; `'inbox'` opens the Approval Inbox instead — for a parked MCP
   * confirm, which has no owning session to select.
   */
  activate?: 'inbox'
}

/**
 * Guard against an empty toast or an unsupported platform. Total over `unknown`
 * — `notify:show` is a fire-and-forget channel any renderer code can reach, so a
 * malformed payload (missing / non-string title) must no-op, never throw.
 * `supported` is passed in (not read from electron) so this stays pure/testable.
 */
export function shouldShowNotification(payload: unknown, supported: boolean): boolean {
  if (!supported) return false
  if (!payload || typeof payload !== 'object') return false
  const title = (payload as { title?: unknown }).title
  return typeof title === 'string' && title.trim().length > 0
}

/** Shape the native-notification options. Pure — no electron, no side effects. */
export function buildNotificationOptions(
  payload: { title: string; body?: string },
  iconPath: string
): NotificationConstructorOptions {
  return { title: payload.title, body: payload.body ?? '', icon: iconPath }
}

export type PtyHostNoticeType = 'restarted' | 'down' | 'silent'

/** Something the operator has to be told about the PTY host. `count`: sessions that ended. */
export interface PtyHostNotice {
  seq: number
  type: PtyHostNoticeType
  count: number
}

/** What `pty:hostEvent` carries. `recovered`: no `down`/`silent` notice up to `seq` still holds. */
export type PtyHostEvent = PtyHostNotice | { type: 'recovered'; seq: number }

/**
 * The host notices are state, not events: one raised before the window listens, or across a
 * reload, is still there when the renderer asks. The latest of each kind is held until a window
 * says it showed it; `down` and `silent` are also dropped when their condition ends. Main words
 * nothing: it has no localized text.
 */
export interface PtyHostNotices {
  notice(type: PtyHostNoticeType, count: number): void
  resolved(type: 'down' | 'silent'): void
  state(): { notices: PtyHostNotice[]; recovered: number }
  shown(seq: number): void
}

export function createPtyHostNotices(send: (event: PtyHostEvent) => void): PtyHostNotices {
  let seq = 0
  let recovered = 0
  const unshown = new Map<PtyHostNoticeType, PtyHostNotice>()
  /** The last one raised of a condition that has not ended. */
  const open = new Map<PtyHostNoticeType, number>()
  return {
    notice(type: PtyHostNoticeType, count: number): void {
      const notice: PtyHostNotice = { seq: ++seq, type, count }
      unshown.set(type, notice)
      if (type !== 'restarted') open.set(type, notice.seq)
      send(notice)
    },
    resolved(type: 'down' | 'silent'): void {
      const ended = open.get(type)
      if (ended === undefined) return
      open.delete(type)
      unshown.delete(type)
      recovered = Math.max(recovered, ended)
      send({ type: 'recovered', seq: ended })
    },
    state: (): { notices: PtyHostNotice[]; recovered: number } => ({
      notices: [...unshown.values()].sort((a, b) => a.seq - b.seq),
      recovered
    }),
    shown(shownSeq: number): void {
      for (const [type, notice] of unshown) if (notice.seq === shownSeq) unshown.delete(type)
    }
  }
}

let noticeWindow: () => BrowserWindow | null = () => null

/** The app's host notices, sent to the window `registerNotifications` was given. */
export const ptyHostNotices = createPtyHostNotices((event) => {
  const win = noticeWindow()
  if (win && !win.isDestroyed()) win.webContents.send('pty:hostEvent', event)
})

/**
 * Log a native notification that failed to show. Since Electron 42 macOS
 * notifications go through `UNNotification`, which refuses an app without a
 * usable code signature, and Electron reports that as a `failed` event, never a
 * throw. Without a listener the toast would just not appear, so every
 * `Notification` Harnu creates goes through here. `tag` names the caller.
 */
export function logNotificationFailures(n: Pick<Notification, 'on'>, tag: string): void {
  n.on('failed', (_event, error) => {
    console.error(`[${tag}] notification failed to show:`, error)
  })
}

/**
 * Wire the `notify:show` channel. Fire-and-forget from the renderer; on click we
 * restore + focus the window and emit `notify:activate` so the store can select
 * the session.
 */
export function registerNotifications(
  getWindow: () => BrowserWindow | null,
  iconPath: string
): void {
  noticeWindow = getWindow
  ipcMain.handle('pty:hostState', () => ptyHostNotices.state())
  ipcMain.on('pty:hostNoticeShown', (_e, seq: number) => ptyHostNotices.shown(seq))
  ipcMain.on('notify:show', (_e, payload: NotifyPayload) => {
    try {
      if (!shouldShowNotification(payload, Notification.isSupported())) return

      const n = new Notification(buildNotificationOptions(payload, iconPath))
      logNotificationFailures(n, 'notify')
      n.on('click', () => {
        const win = getWindow()
        if (!win || win.isDestroyed()) return
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
        // T44 S4: an inbox-activate confirm has no session to select — open the
        // Approval Inbox instead. Physically distinct channel from session-select.
        if (payload.activate === 'inbox') {
          win.webContents.send('notify:activate-inbox')
        } else if (payload.sessionId) {
          win.webContents.send('notify:activate', { sessionId: payload.sessionId })
        }
      })
      n.show()
    } catch (err) {
      // Never let a malformed payload or a platform notification fault escape
      // the IPC listener as an unhandled main-process exception.
      console.error('[notify] show failed', err)
    }
  })
}
