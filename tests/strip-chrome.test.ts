import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { stripChrome } from '../src/renderer/src/lib/tab-groups'

/**
 * Tabs shell S-10 (AC-38): the window duties a group's strip takes on macOS.
 * - An expand to window that hides everything hides the sidebar without collapsing it: the expanded group's strip
 *   still needs the room for the window buttons, or they paint over its first tab. It also needs the show-sidebar
 *   button (BUG-334).
 * - A maximized group is drawn over the others, which stay laid out underneath: their drag areas would turn a click
 *   on the maximized strip's tabs into a window drag, so a covered strip drags nothing.
 */
const base = {
  corner: true,
  top: true,
  covered: false,
  sidebarCollapsed: false,
  sidebarHiddenByExpand: false,
  mac: true,
  inset: 78
}

describe('stripChrome', () => {
  it('leaves the room for the window buttons when an expanded view hides the sidebar', () => {
    const c = stripChrome({ ...base, sidebarHiddenByExpand: true })
    expect(c.room).toBe(78)
    // BUG-334: the sidebar is gone from the screen, so the strip offers it back, as for a collapsed one.
    expect(c.showSidebar).toBe(true)
  })

  it('shows the show-sidebar button on the corner strip only', () => {
    expect(stripChrome({ ...base, corner: false, sidebarHiddenByExpand: true }).showSidebar).toBe(
      false
    )
  })

  it('shows the room and the show-sidebar button on the corner strip of a collapsed sidebar', () => {
    expect(stripChrome({ ...base, sidebarCollapsed: true })).toEqual({
      room: 78,
      showSidebar: true,
      drag: true
    })
    expect(stripChrome({ ...base, corner: false, sidebarCollapsed: true })).toEqual({
      room: 0,
      showSidebar: false,
      drag: true
    })
  })

  it('gives a covered strip no drag area', () => {
    expect(stripChrome({ ...base, covered: true }).drag).toBe(false)
  })

  it('drags only on macOS and only from a top strip', () => {
    expect(stripChrome({ ...base, mac: false }).drag).toBe(false)
    expect(stripChrome({ ...base, top: false }).drag).toBe(false)
  })

  it('is what TabGroup uses', () => {
    expect(readFileSync('src/renderer/src/components/TabGroup.vue', 'utf8')).toMatch(
      /stripChrome\(/
    )
  })
})

describe('the drag area of a full top strip', () => {
  it('keeps a minimum width, so the tabs never take all of it', () => {
    const src = readFileSync('src/renderer/src/components/TabStrip.vue', 'utf8')
    const before = src.slice(0, src.indexOf('data-strip-drag'))
    const span = before.slice(before.lastIndexOf('<span'))
    // On macOS (where it drags) the empty part keeps 24px; elsewhere it may close up.
    expect(span).toMatch(/chrome\?\.drag \? '[^']*min-w-\[24px\]/)
  })
})
