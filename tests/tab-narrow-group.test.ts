import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

/**
 * Tabs shell S-10: the tab that holds the mission pill is 240px wide and never shrinks, but a group can be 280px wide
 * (`MIN_GROUP_WIDTH`), which leaves its tab list about 200px. A tab is never wider than the strip's free room minus the
 * `+`, so the active tab's glyph and the start of its title are never scrolled off the left edge; its title truncates.
 *
 * The cap reads the tab area's width as a size container (`cqw`), never a percentage: a percentage max-width is ignored
 * when the list measures its natural width, so a long, truncated title left an empty gap before the `+`
 * (2026-12-04 tester notes). jsdom has no layout, so this reads the classes off the template.
 */
describe('a tab in a narrow group', () => {
  it('is never wider than its tab list', () => {
    const src = readFileSync('src/renderer/src/components/TabStrip.vue', 'utf8')
    const tab = src.match(/v-for="tab in views"[\s\S]*?class="([^"]*)"/)?.[1] ?? ''
    expect(tab.split(/\s+/)).toContain('max-w-[min(240px,calc(100cqw-52px))]')
    expect(tab.split(/\s+/)).not.toContain('max-w-[240px]')
  })

  it('caps a tab against a size container, never a percentage of the list', () => {
    const src = readFileSync('src/renderer/src/components/TabStrip.vue', 'utf8')
    const area = src.match(/class="([^"]*)"\s+data-strip-tabs-area/)?.[1] ?? ''
    expect(area.split(/\s+/)).toContain('[container-type:inline-size]')
    expect(area.split(/\s+/)).toContain('flex-1')
    expect(src).not.toContain('max-w-[min(240px,100%)]')
  })
})
