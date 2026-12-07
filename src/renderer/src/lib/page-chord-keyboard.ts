import { useKeyboardReturn } from '../composables/useKeyboardReturn'

/**
 * Tabs shell S-11 delta 2, item 2: a shortcut pressed in a browser page runs in the app (main forwards the chord), but
 * the page keeps the keyboard: a field the command focuses draws its caret while every key still goes to the page. One
 * rule for every command, bound or rebound: when the focus moves to something that takes typing (the jump palette, the
 * command palette, a rename) or into a layer (Settings, the Mission dropdown, any dialog or menu: delta 3, item 1)
 * while the command runs or just after, the app takes the keyboard from the page. Esc that closes what took it gives
 * the keyboard back to the page, through the shared `useKeyboardReturn`. A command that focuses nothing (reload, zoom,
 * back) leaves the page its keyboard.
 */

/** How long after the chord a field that takes the focus counts as what the chord opened (a dialog mounts late). */
const CLAIM_MS = 1_000
/** When the focus is looked at again, besides the `focusin` events: some fields are focused before any event fires. */
const LOOK_AT_MS = [0, 50, 200, CLAIM_MS] as const

/** The input types that take no typing. */
const NO_TYPING = new Set([
  'button',
  'checkbox',
  'radio',
  'submit',
  'reset',
  'image',
  'file',
  'color',
  'range',
  'hidden'
])

/** Whether `el` takes typing: a text field, a text area, a select, an editable element. */
export function takesTyping(el: unknown): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable) return true
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  return el instanceof HTMLInputElement && !NO_TYPING.has(el.type)
}

/** The layer a field belongs to: Esc that closes it, or takes the focus out of it, gives the keyboard back. */
const LAYER =
  '[role="dialog"], [role="listbox"], [role="combobox"], [role="menu"], [data-keyboard-layer]'

/** The outermost layer around `el` (a dialog, not the list inside it), or `null`. */
function layerOf(el: Element): HTMLElement | null {
  let found: HTMLElement | null = null
  for (let n: Element | null = el; n; n = n.parentElement)
    if (n instanceof HTMLElement && n.matches(LAYER)) found = n
  return found
}

/** The watch of the last page chord; a new chord ends it. */
let endWatch: (() => void) | null = null

/** End the open watch, if any, and clear its timers (a test's teardown, so none fires after the DOM is gone). */
export function endPageChordWatch(): void {
  endWatch?.()
}

/** Run a command whose shortcut was pressed in browser page `paneId` (main forwarded the chord). */
export function runPageChord(paneId: string, run: () => void): void {
  endWatch?.()
  const keyboard = useKeyboardReturn()
  const before = document.activeElement
  const startedAt = Date.now()
  const timers: ReturnType<typeof setTimeout>[] = []
  let layer: HTMLElement | null = null
  let ended = false

  const end = (): void => {
    if (ended) return
    ended = true
    for (const t of timers) clearTimeout(t)
    document.removeEventListener('focusin', onFocusIn, true)
    window.removeEventListener('keydown', onKey, true)
    if (endWatch === end) endWatch = null
  }

  const claim = (field: HTMLElement): void => {
    layer = layerOf(field) ?? field
    for (const t of timers) clearTimeout(t)
    document.removeEventListener('focusin', onFocusIn, true)
    keyboard.take(false, { paneId })
    void window.api?.browserFocusApp?.()
    window.addEventListener('keydown', onKey, true)
  }

  const look = (target: unknown): void => {
    if (layer || ended) return
    if (Date.now() - startedAt > CLAIM_MS) return end()
    if (target === before || !(target instanceof HTMLElement)) return
    if (takesTyping(target) || layerOf(target)) claim(target)
  }

  function onFocusIn(e: FocusEvent): void {
    look(e.target)
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return
    const l = layer
    if (!l) return
    // An Esc from inside the layer, even one the layer's own listener already closed it for (it may run first).
    if (!(e.target instanceof Node) || !l.contains(e.target)) {
      // The layer went some other way (a choice, a click): this watch is over.
      if (!l.isConnected) end()
      return
    }
    // Look once the layer's own Esc has run.
    setTimeout(() => {
      if (ended) return
      const active = document.activeElement
      if (l.isConnected && active && l.contains(active)) return
      end()
      keyboard.giveBack({ restore: false, inside: false, toPage: true })
    }, 0)
  }

  endWatch = end
  document.addEventListener('focusin', onFocusIn, true)
  try {
    run()
  } finally {
    look(document.activeElement)
    for (const ms of LOOK_AT_MS)
      timers.push(
        setTimeout(() => (ms === CLAIM_MS && !layer ? end() : look(document.activeElement)), ms)
      )
  }
}
