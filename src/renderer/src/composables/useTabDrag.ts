/**
 * The tab drag (tabs shell S-11, spec "Tabs", AC-39, AC-40, design.md §6 "Tab drag"). One drag at a time, app-wide.
 *
 * A press on a tab arms it; {@link DRAG_START_PX} of travel starts the drag. Until then the press is the click it
 * always was. While the drag runs:
 * - every browser page is a still picture (`holdPageFreeze`, the splitter's stand-in), so the pointer stays with the
 *   app over a page; a drop lets the pages come back live only at their new place;
 * - each move measures the strips and bodies of the folder's layout and keeps the landing place under the pointer
 *   (`lib/tab-drop.ts`), which `TabDropOverlay.vue` draws;
 * - a release drops the tab there. Esc, the window losing the focus or hiding, a release outside the window, a release
 *   the app never saw, the dragged tab going away and the layout going away or being covered end it without a change.
 *   An end the layout caused puts the layout back without choosing a session or folder: the operator went elsewhere.
 *
 * Every end takes the listeners off, thaws the pages once and draws nothing.
 */
import { readonly, ref, watch } from 'vue'
import { canSplit, type GroupEdge } from '../lib/tab-layout'
import { dropTargetAt, type DropGeometry, type DropTarget, type Rect } from '../lib/tab-drop'
import { dropTabOf, restoreLayoutOf } from '../lib/tab-sync'
import { holdPageFreeze } from '../lib/page-freeze'
import { useTabsStore } from '../stores/tabs'
import type { TabLayout } from '../lib/tab-layout'
import { floatGapPx } from '../lib/float-gap'

/** How far the pointer travels, in px, before a press on a tab becomes a drag. */
export const DRAG_START_PX = 6

export interface TabDragState {
  folder: string
  tabId: string
  fromGroupId: string
  target: DropTarget | null
}

const state = ref<TabDragState | null>(null)

/** The drag running now, or `null`. Read-only: only this module changes it. */
export const tabDrag = readonly(state)

interface Press {
  folder: string
  groupId: string
  tabId: string
  x: number
  y: number
  /** The layout before the press showed the tab: a drag that ends without a drop puts it back (AC-40). */
  before: TabLayout | null
  /** The pressed tab and its pointer: the drag captures it, so a release outside the window still reaches the app. */
  el: Element | null
  pointerId: number | null
}

/** The layout when the drag started, after the press showed the tab. */
let started: TabLayout | null = null
let before: TabLayout | null = null

let press: Press | null = null
let detach: (() => void) | null = null
/** Lets the pages go back live; held while a drag runs. */
let releasePages: ((settle?: boolean) => void) | null = null
/** Stops watching the dragged tab: a drag ends when its tab leaves the layout (closed by a key or an agent). */
let unwatchTab: (() => void) | null = null

function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
}

/** The layout root of `folder` on screen. */
function layoutRoot(folder: string): Element | null {
  return (
    [...document.querySelectorAll('[data-tab-layout]')].find(
      (el) => el.getAttribute('data-folder') === folder
    ) ?? null
  )
}

/**
 * The groups a tab can land in: every group of the layout, or only the maximized (or expanded) one while one fills the
 * area. A group drawn over the others offers no edge: a split there would give it back its own, smaller slot (and an
 * expand its sidebar), so the area it shows says nothing about the room a split would have.
 */
function measure(folder: string): { geometry: DropGeometry; sizes: Map<string, Rect> } {
  const root = layoutRoot(folder)
  const sizes = new Map<string, Rect>()
  const geometry: DropGeometry = { groups: [] }
  if (!root) return { geometry, sizes }
  let sections = [...root.querySelectorAll<HTMLElement>('[data-group-id]')]
  const max = sections.filter((s) => s.hasAttribute('data-maximized'))
  if (max.length > 0) sections = max
  for (const section of sections) {
    const groupId = section.dataset.groupId!
    const strip = section.querySelector('[data-dsqa-part="tab-strip"]')
    const list = section.querySelector('[data-tab-list]')
    const body = section.querySelector('[data-tab-body]')
    if (!strip || !list || !body) continue
    if (max.length === 0) sizes.set(groupId, rectOf(section))
    geometry.groups.push({
      groupId,
      strip: rectOf(strip),
      list: rectOf(list),
      body: rectOf(body),
      tabs: [...list.querySelectorAll<HTMLElement>('[data-tab-id]')].map((t) => ({
        tabId: t.dataset.tabId!,
        rect: rectOf(t)
      }))
    })
  }
  return { geometry, sizes }
}

function targetAt(s: TabDragState, x: number, y: number): DropTarget | null {
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return null
  const { geometry, sizes } = measure(s.folder)
  const sizeOk = (groupId: string, edge: GroupEdge): boolean => {
    const r = sizes.get(groupId)
    if (!r) return false
    const size = { width: r.right - r.left, height: r.bottom - r.top }
    return canSplit(size, edge === 'left' || edge === 'right' ? 'row' : 'column', floatGapPx())
  }
  return dropTargetAt(geometry, { x, y }, { tabId: s.tabId, fromGroupId: s.fromGroupId, sizeOk })
}

function begin(p: Press): void {
  before = p.before
  started = layoutNow(p.folder)
  if (p.el && p.pointerId !== null) {
    try {
      p.el.setPointerCapture(p.pointerId)
      p.el.addEventListener('lostpointercapture', onLost)
      lostFrom = p.el
    } catch {
      // The pointer is gone already: the next move without a button ends the drag.
    }
  }
  state.value = { folder: p.folder, tabId: p.tabId, fromGroupId: p.groupId, target: null }
  document.documentElement.classList.add('tab-dragging')
  releasePages = holdPageFreeze('tab-drag')
  // A removed element never hears its lostpointercapture (the document does), so the tab itself is watched.
  unwatchTab = watch(
    () => !!layoutNow(p.folder)?.tabs[p.tabId],
    (there) => {
      if (!there) end(false, false)
    }
  )
}

/**
 * End the press or the drag; `drop` drops a running drag on its landing place first. `follow` false puts the layout
 * back without choosing a session or folder for it (the layout went away or was covered).
 */
function end(drop: boolean, follow = true): void {
  const running = state.value
  detach?.()
  detach = null
  unwatchTab?.()
  unwatchTab = null
  lostFrom?.removeEventListener('lostpointercapture', onLost)
  lostFrom = null
  press = null
  if (!running) return
  state.value = null
  document.documentElement.classList.remove('tab-dragging')
  const release = releasePages
  releasePages = null
  const was = before
  const at = started
  before = null
  started = null
  if (drop && running.target) {
    dropTabOf(running.folder, running.tabId, running.target)
    // The drop moved tabs: each page stays a picture until its new place reaches main.
    release?.(true)
    return
  }
  release?.()
  // No drop: the tab the press showed goes back to what was shown, unless something else changed the layout since.
  if (was && at && layoutNow(running.folder) === at) restoreLayoutOf(running.folder, was, follow)
}

function layoutNow(folder: string): TabLayout | null {
  const tabs = useTabsStore()
  return tabs.layouts[folder] ? tabs.layoutOf(folder) : null
}

function onMove(ev: MouseEvent): void {
  if (!press) return
  // The button went up where the app could not see it (outside the window, behind another window): no drop.
  if ((ev.buttons & 1) === 0) {
    end(false)
    return
  }
  if (!state.value) {
    if (Math.hypot(ev.clientX - press.x, ev.clientY - press.y) < DRAG_START_PX) return
    begin(press)
  }
  const s = state.value!
  state.value = { ...s, target: targetAt(s, ev.clientX, ev.clientY) }
}

function onUp(ev: MouseEvent): void {
  if (ev.button !== 0) return
  if (state.value) {
    const s = state.value
    state.value = { ...s, target: targetAt(s, ev.clientX, ev.clientY) }
  }
  end(true)
}

function onKey(ev: KeyboardEvent): void {
  if (ev.key !== 'Escape' || !state.value) return
  ev.preventDefault()
  ev.stopPropagation()
  end(false)
}

function onLeave(): void {
  if (state.value) state.value = { ...state.value, target: null }
}

function onHidden(): void {
  if (document.visibilityState === 'hidden') end(false)
}

const cancel = (): void => end(false)

let lostFrom: Element | null = null

/** The capture went away before a release (the tab left the page, the system took the pointer): no drop. */
function onLost(): void {
  // A release ends the drag before its capture goes, so this only runs for a capture lost some other way.
  end(false)
}

/**
 * A press on tab `tabId` of group `groupId`: from here the pointer is tracked until the release. Only the left button
 * starts a drag. Call it before the press shows the tab, so a drag that ends without a drop can put the layout back.
 */
export function startTabPress(
  ev: MouseEvent,
  folder: string,
  groupId: string,
  tabId: string
): void {
  if (ev.button !== 0) return
  end(false)
  press = {
    folder,
    groupId,
    tabId,
    x: ev.clientX,
    y: ev.clientY,
    before: layoutNow(folder),
    el: ev.currentTarget instanceof Element ? ev.currentTarget : null,
    pointerId: 'pointerId' in ev ? (ev as PointerEvent).pointerId : null
  }
  window.addEventListener('mousemove', onMove, true)
  window.addEventListener('pointerup', onUp, true)
  window.addEventListener('pointercancel', cancel, true)
  window.addEventListener('mouseup', onUp, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('blur', cancel)
  document.addEventListener('mouseleave', onLeave)
  document.addEventListener('visibilitychange', onHidden)
  const offCancel = window.api?.onBrowserDragCancel?.(cancel)
  detach = () => {
    offCancel?.()
    window.removeEventListener('mousemove', onMove, true)
    window.removeEventListener('mouseup', onUp, true)
    window.removeEventListener('pointerup', onUp, true)
    window.removeEventListener('pointercancel', cancel, true)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('blur', cancel)
    document.removeEventListener('mouseleave', onLeave)
    document.removeEventListener('visibilitychange', onHidden)
  }
}

/**
 * End any press or drag in `folder` (or any folder) without a change: its layout is going away or is covered. The
 * selection is left alone, so a folder change that unmounts the layout keeps the new folder on screen.
 */
export function cancelTabDrag(folder?: string): void {
  if (folder !== undefined && press?.folder !== folder && state.value?.folder !== folder) return
  end(false, false)
}
