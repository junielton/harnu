// @vitest-environment jsdom
/**
 * Mission dropdown · S-1 · AC-1, AC-2, AC-3 — the shell: a teleported, non-modal `role="dialog"` layer
 * anchored under the mission pill in the focused session's tab (tabs shell S-10: the Topbar is gone; with no
 * pill, under the tab itself), with one scroller and a pinned footer slot, opened by the existing
 * `ui.popovers.missionProgress` flag (design.md §6 "Mission dropdown" → "Anchoring, size, scroll" and
 * "Keyboard and focus").
 *
 * jsdom has no layout engine, so the contract is read off the element: the inline `top` / `left` / `width` /
 * `max-height` the pure placement function returns, the `.scrollable` class and where the footer sits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '../src/renderer/src/i18n'
import MissionDropdown from '../src/renderer/src/components/MissionDropdown.vue'
import {
  DROPDOWN_DEFAULT_TOP,
  DROPDOWN_EDGE,
  DROPDOWN_GAP,
  dropdownWidth,
  DROPDOWN_SHORT_WINDOW,
  STRIP_HEIGHT,
  placeMissionDropdown
} from '../src/renderer/src/lib/mission-dropdown-position'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'

let wrapper: VueWrapper | null = null
let extra: HTMLElement[] = []

/** What the slots hold in these tests: two buttons in the body and one in the footer. */
const bodySlot = (): ReturnType<typeof h> =>
  h('div', [
    h('button', { 'data-test': 'body-first' }, 'first'),
    h('button', { 'data-test': 'body-last' }, 'last')
  ])
const footerSlot = (): ReturnType<typeof h> =>
  h('button', { 'data-test': 'footer-button' }, 'Close mission…')

function mountDropdown(props: Record<string, unknown> = {}): VueWrapper {
  wrapper = mount(MissionDropdown, {
    props,
    slots: { default: bodySlot, footer: footerSlot },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  return wrapper
}

const dialog = (): HTMLElement | null =>
  document.body.querySelector<HTMLElement>('[data-test="mission-dropdown"]')
const body = (): HTMLElement | null =>
  document.body.querySelector<HTMLElement>('[data-test="mission-dropdown-body"]')
const footer = (): HTMLElement | null =>
  document.body.querySelector<HTMLElement>('[data-test="mission-dropdown-footer"]')

const SESSION = 'sess-1'

/**
 * The focused session's tab with its mission pill, so the dropdown has something to hang off and return
 * focus to (tabs shell S-10: the pill lives in the tab).
 */
function addPill(): HTMLButtonElement {
  useSessionsStore().selectedId = SESSION
  const tab = document.createElement('div')
  tab.setAttribute('data-tab', '')
  tab.setAttribute('data-session-id', SESSION)
  const pill = document.createElement('button')
  pill.setAttribute('data-mission-pill', '')
  tab.appendChild(pill)
  document.body.appendChild(tab)
  extra.push(tab)
  return pill
}

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
  window.dispatchEvent(new Event('resize'))
}

async function open(ui = useUiStore()): Promise<void> {
  ui.setPopoverAnchor('missionProgress', true)
  ui.openPopover('missionProgress')
  await nextTick()
  await nextTick()
}

beforeEach(() => {
  setActivePinia(createPinia())
  setViewport(1280, 800)
  // jsdom reports no client rects, which the focus trap reads as "hidden".
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    { x: 0, y: 0, width: 10, height: 10 }
  ] as unknown as DOMRectList)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  for (const el of extra) el.remove()
  extra = []
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('placeMissionDropdown (the pure placement)', () => {
  it('sits 6px under its anchor, and under the 30px top strip with none', () => {
    expect(STRIP_HEIGHT).toBe(30)
    expect(DROPDOWN_GAP).toBe(6)
    expect(DROPDOWN_DEFAULT_TOP).toBe(36)
    expect(
      placeMissionDropdown({
        anchor: { left: 300, right: 380, bottom: 24 },
        viewport: { width: 1280, height: 800 }
      }).top
    ).toBe(30)
    expect(placeMissionDropdown({ anchor: null, viewport: { width: 1280, height: 800 } }).top).toBe(
      36
    )
  })

  it('puts its left edge on the anchor’s left edge', () => {
    const p = placeMissionDropdown({
      anchor: { left: 300, right: 380, bottom: 24 },
      viewport: { width: 1280, height: 800 }
    })
    expect(p.left).toBe(300)
    expect(p.width).toBe(dropdownWidth(1280))
  })

  it('flips to the anchor’s right edge when the anchor is near the right of the window', () => {
    const p = placeMissionDropdown({
      anchor: { left: 1100, right: 1180, bottom: 24 },
      viewport: { width: 1280, height: 800 }
    })
    expect(p.left + p.width).toBe(1180)
  })

  it('clamps 8px from each viewport edge', () => {
    expect(DROPDOWN_EDGE).toBe(8)
    const left = placeMissionDropdown({
      anchor: { left: -40, right: 20, bottom: 24 },
      viewport: { width: 1280, height: 800 }
    })
    expect(left.left).toBe(8)
    const right = placeMissionDropdown({
      anchor: { left: 1270, right: 1280, bottom: 24 },
      viewport: { width: 1280, height: 800 }
    })
    expect(right.left + right.width).toBeLessThanOrEqual(1280 - 8)
  })

  it('is 45% of the window between 420 and 760px, never wider than window - 16, and as tall as the window - 62', () => {
    const at = (width: number, height = 800): { width: number; maxHeight: number } =>
      placeMissionDropdown({ anchor: null, viewport: { width, height } })
    expect(at(1280).width).toBe(576)
    expect(at(1000).width).toBe(450)
    expect(at(900).width).toBe(420)
    expect(at(1700).width).toBe(760)
    expect(at(2400).width).toBe(760)
    const narrow = placeMissionDropdown({
      anchor: { left: 40, right: 100, bottom: 24 },
      viewport: { width: 360, height: 640 }
    })
    expect(narrow.width).toBe(344)
    expect(narrow.left).toBe(8)
    expect(at(200, 300).width).toBe(184)
    // No 640px cap: 46px from the top and a 16px gap.
    expect(at(1280, 800).maxHeight).toBe(738)
    expect(at(1280, 1400).maxHeight).toBe(1338)
  })

  it('hanging from a lower group’s tab, it still stops 16px above the window’s bottom', () => {
    const p = placeMissionDropdown({
      anchor: { left: 300, right: 380, bottom: 400 },
      viewport: { width: 1280, height: 800 }
    })
    expect(p.top).toBe(406)
    expect(p.maxHeight).toBe(800 - 406 - 16)
  })

  it('falls back to the left margin when there is no anchor', () => {
    expect(
      placeMissionDropdown({ anchor: null, viewport: { width: 1280, height: 800 } }).left
    ).toBe(8)
  })
})

describe('MissionDropdown shell', () => {
  it('draws nothing while the flag is closed', async () => {
    mountDropdown()
    await nextTick()
    expect(dialog()).toBeNull()
  })

  it('anchors, sizes and scrolls', async () => {
    const pill = addPill()
    pill.getBoundingClientRect = (): DOMRect =>
      ({ left: 300, right: 380, top: 6, bottom: 24, width: 80, height: 18 }) as DOMRect
    const w = mountDropdown()
    await open()

    // A role="dialog" layer teleported to <body>: not inside the mounted wrapper (a strip's drag region).
    const el = dialog()
    expect(el).not.toBeNull()
    expect(el!.getAttribute('role')).toBe('dialog')
    expect(el!.getAttribute('aria-modal')).not.toBe('true')
    expect(w.element.contains(el)).toBe(false)
    expect(el!.parentElement).toBe(document.body)
    expect(el!.className).toContain('[-webkit-app-region:no-drag]')

    // position: fixed on --z-dialog, 6px under the pill, left edge on the pill's.
    expect(el!.className).toMatch(/\bfixed\b/)
    expect(el!.className).toContain('z-(--z-dialog)')
    expect(el!.style.top).toBe('30px')
    expect(el!.style.left).toBe('300px')

    // The width and the height are the spec's two expressions (they follow the window).
    expect(el!.className).toContain('w-[min(clamp(420px,45vw,760px),calc(100vw-16px))]')
    expect(el!.className).toContain('max-h-[calc(100vh-62px)]')
    expect(el!.style.maxHeight).toBe('738px')
    expect(el!.className).toMatch(/\bflex-col\b/)

    // The body is the one scroller, with the app's scrollbar; the footer is pinned under it.
    const b = body()!
    expect(b.className).toMatch(/\boverflow-y-auto\b/)
    expect(b.className).toMatch(/\bscrollable\b/)
    expect(b.className.split(' ')).toContain('@container')
    const f = footer()!
    expect(f).not.toBeNull()
    expect(b.contains(f)).toBe(false)
    expect(el!.contains(f)).toBe(true)
    expect(f.className).toMatch(/\bshrink-0\b/)
    // With no tree, nothing but the body scrolls.
    expect(el!.querySelectorAll('[class*="overflow-y-auto"]').length).toBe(1)
  })

  it('flips to the pill’s right edge near the right of the window, and clamps in a narrow one', async () => {
    const pill = addPill()
    pill.getBoundingClientRect = (): DOMRect =>
      ({ left: 1100, right: 1180, top: 12, bottom: 30, width: 80, height: 18 }) as DOMRect
    mountDropdown()
    await open()
    expect(dialog()!.style.left).toBe(`${1180 - 576}px`)

    wrapper!.unmount()
    wrapper = null
    useUiStore().closePopover('missionProgress')
    setViewport(360, 640)
    pill.getBoundingClientRect = (): DOMRect =>
      ({ left: 200, right: 300, top: 12, bottom: 30, width: 100, height: 18 }) as DOMRect
    mountDropdown()
    await open()
    expect(dialog()!.style.left).toBe('8px')
  })

  it('takes an anchor from its prop over the pill in the page', async () => {
    mountDropdown({ anchorRect: { left: 64, right: 120 } })
    await open()
    expect(dialog()!.style.left).toBe('64px')
  })

  it('under 420px of window height the footer scrolls with the body', async () => {
    mountDropdown({ anchorRect: { left: 64, right: 120 } })
    await open()
    expect(DROPDOWN_SHORT_WINDOW).toBe(420)
    expect(body()!.contains(footer())).toBe(false)

    setViewport(1280, 419)
    await nextTick()
    expect(body()!.contains(footer())).toBe(true)

    setViewport(1280, 420)
    await nextTick()
    expect(body()!.contains(footer())).toBe(false)
  })

  it('opens from the popover flag and closes three ways', async () => {
    const ui = useUiStore()
    const pill = addPill()
    mountDropdown()

    // 1 · Esc, and Esc returns focus to the pill.
    pill.focus()
    await open(ui)
    expect(dialog()).not.toBeNull()
    expect(ui.popovers.missionProgress).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(ui.popovers.missionProgress).toBe(false)
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(pill)

    // 2 · A click outside it.
    await open(ui)
    expect(dialog()).not.toBeNull()
    const outside = document.createElement('div')
    document.body.appendChild(outside)
    extra.push(outside)
    outside.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(ui.popovers.missionProgress).toBe(false)
    expect(dialog()).toBeNull()

    // A click inside it does not close it, and neither does one that lands on a dialog (a confirm on top).
    await open(ui)
    dialog()!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(ui.popovers.missionProgress).toBe(true)
    const other = document.createElement('div')
    other.setAttribute('role', 'dialog')
    const inner = document.createElement('button')
    other.appendChild(inner)
    document.body.appendChild(other)
    extra.push(other)
    inner.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(ui.popovers.missionProgress).toBe(true)
    expect(dialog()).not.toBeNull()

    // 3 · The pill again: the pill and the chord flip the same flag, and the layer follows it.
    ui.togglePopover('missionProgress')
    await nextTick()
    expect(ui.popovers.missionProgress).toBe(false)
    expect(dialog()).toBeNull()

    // The App's Esc binding and `anyPopoverOpen` see it like every other popover.
    await open(ui)
    expect(ui.anyPopoverOpen).toBe(true)

    // A door that ends the mission calls the `close` the component exposes.
    ;(wrapper!.vm as unknown as { close: () => void }).close()
    await nextTick()
    expect(ui.popovers.missionProgress).toBe(false)
    expect(ui.anyPopoverOpen).toBe(false)
  })

  it('a click on the pill itself is left to the pill (it toggles the flag), so it never closes and reopens', async () => {
    const ui = useUiStore()
    const pill = addPill()
    mountDropdown()
    await open(ui)
    pill.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(ui.popovers.missionProgress).toBe(true)
  })

  it('Esc gives the keyboard back where the chord opened it from (a file, a page): the pill would move the group', async () => {
    const ui = useUiStore()
    addPill()
    const elsewhere = document.createElement('button')
    document.body.appendChild(elsewhere)
    extra.push(elsewhere)
    mountDropdown()
    elsewhere.focus()
    await open(ui)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    await nextTick()
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(elsewhere)
  })

  it('Esc puts focus on the pill when nothing had the keyboard before', async () => {
    const ui = useUiStore()
    const pill = addPill()
    mountDropdown()
    ;(document.activeElement as HTMLElement | null)?.blur()
    await open(ui)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    await nextTick()
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(pill)
  })

  it('focus is trapped and returned', async () => {
    const ui = useUiStore()
    const pill = addPill()
    mountDropdown()
    pill.focus()
    await open(ui)
    await nextTick()

    // Non-modal: the page behind stays visible and is not dimmed.
    const el = dialog()!
    expect(el.getAttribute('aria-modal')).not.toBe('true')
    expect(document.body.querySelector('[data-test="mission-dropdown-scrim"]')).toBeNull()

    // Initial focus is on the dropdown itself when nothing is owed.
    expect(el.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(el)

    const first = document.body.querySelector<HTMLElement>('[data-test="body-first"]')!
    const footerButton = document.body.querySelector<HTMLElement>('[data-test="footer-button"]')!
    const tab = (shift: boolean): KeyboardEvent => {
      const e = new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey: shift,
        bubbles: true,
        cancelable: true
      })
      document.activeElement!.dispatchEvent(e)
      return e
    }

    // Tab from the last control wraps to the first; Shift+Tab from the first wraps to the last.
    footerButton.focus()
    expect(tab(false).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(first)
    expect(tab(true).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(footerButton)

    // Esc closes it and focus goes back to the pill.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(pill)
  })
})
