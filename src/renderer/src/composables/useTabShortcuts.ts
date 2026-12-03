/**
 * The tab keys (tabs shell S-11, spec "Keyboard", AC-41): next and previous tab, close, reopen, and the unbound split
 * right, split down and new-tab menu. Every one of them acts on the active group of the folder on screen.
 *
 * Next, previous, close and reopen are shielded (`keybindings-core.ts`): the shield takes them before a terminal sees
 * them, and a focused browser page forwards them to the app, so they work from every focus. The keys the spec leaves
 * to others stay theirs: `Cmd+W` in a terminal, `Cmd+T` and `Ctrl+Tab` in a page.
 */
import type { ShortcutBinding } from './useShortcuts'
import type { ShortcutActionId } from '../../../main/keybindings-core'

export interface TabKeyActions {
  next: () => void
  prev: () => void
  /**
   * Whether next and previous have another tab to go to. When they have not, the shield leaves the key to the
   * terminal (vim, less), since taking it would do nothing.
   */
  canStep?: () => boolean
  close: () => void
  reopen: () => void
  splitRight: () => void
  splitDown: () => void
  newMenu: () => void
}

/** The bindings App.vue registers, with `kb(id)` the chord each id is bound to now. */
export function tabShortcutBindings(
  kb: (id: ShortcutActionId) => string | undefined,
  run: TabKeyActions
): ShortcutBinding[] {
  const row = (
    id: ShortcutActionId,
    handler: () => void,
    enabled?: () => boolean
  ): ShortcutBinding => ({
    id,
    scope: 'global',
    keys: kb(id),
    handler,
    ...(enabled ? { enabled } : {})
  })
  return [
    row('tab.next', run.next, run.canStep),
    row('tab.prev', run.prev, run.canStep),
    row('tab.close', run.close),
    row('tab.reopen', run.reopen),
    row('tab.splitRight', run.splitRight),
    row('tab.splitDown', run.splitDown),
    row('tab.newMenu', run.newMenu)
  ]
}
