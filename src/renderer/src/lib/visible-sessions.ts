/**
 * The sessions on screen and the sessions the operator can see (tabs shell S-2).
 *
 * Every session host (`lib/session-host.ts`: the main pane, each side pane) reports here what
 * it shows and whether something covers it. Two sets follow from that:
 *
 * - ON SCREEN: every session a host shows, covered or not. Main never parks one of these.
 * - VISIBLE: the ones nothing covers. While the window has the focus they are QUIET: seen,
 *   no notification, not spoken, not in Return here.
 *
 * Plain module with no xterm import, so stores can read it.
 */
import { reactive } from 'vue'

/** What one host shows. */
export interface HostView {
  hostId: string
  /** The session it shows (or asks for), or null. */
  sessionId: string | null
  /** True while another view sits over it (a takeover, a maximized or expanded pane). */
  covered: boolean
}

/** The live views of the registered hosts, kept by the session host. */
export const hostViews = reactive(new Map<string, HostView>())

/** The sessions on screen, covered or not, sorted and without repeats. */
export function sessionsOnScreen(views: Iterable<HostView>): string[] {
  const out = new Set<string>()
  for (const v of views) if (v.sessionId) out.add(v.sessionId)
  return [...out].sort()
}

/** The sessions a host shows with nothing over them. */
export function visibleSessions(views: Iterable<HostView>): Set<string> {
  const out = new Set<string>()
  for (const v of views) if (v.sessionId && !v.covered) out.add(v.sessionId)
  return out
}

/** The visible sessions while the window has the focus; none while it does not. */
export function quietSessions(views: Iterable<HostView>, windowFocused: boolean): Set<string> {
  return windowFocused ? visibleSessions(views) : new Set()
}
