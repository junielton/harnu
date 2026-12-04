/**
 * When the `session.close` chord fires (T-4.5). Pure, so both platforms can be tested.
 *
 * - A browser pane's header or address bar has the focus: the chord is that pane's close-tab (browser-tabs S-4).
 * - On Linux and Windows the chord is Ctrl+W, which a focused terminal keeps: the shell, `nano` and the Claude
 *   prompt delete the word before the cursor with it (there `tab.close`, Ctrl+Shift+W, closes the tab).
 * - On macOS Cmd+W means nothing to a terminal, so it closes whatever has the focus, a terminal included.
 */
export interface SessionCloseState {
  isMac: boolean
  browserChromeFocused: boolean
  terminalFocused: boolean
  /** A selected session, a focused pane tab or an active tab on screen. */
  hasTarget: boolean
}

export function sessionCloseEnabled(s: SessionCloseState): boolean {
  if (s.browserChromeFocused) return true
  return (s.isMac || !s.terminalFocused) && s.hasTarget
}
