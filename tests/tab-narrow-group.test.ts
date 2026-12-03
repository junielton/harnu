import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

/**
 * Tabs shell S-10: the tab that holds the mission pill is 240px wide and never shrinks, but a group can be 280px wide
 * (`MIN_GROUP_WIDTH`), which leaves its tab list about 200px. A tab is never wider than its list, so the active tab's
 * glyph and the start of its title are never scrolled off the left edge; its title truncates instead.
 * jsdom has no layout, so this reads the class off the template.
 */
describe('a tab in a narrow group', () => {
  it('is never wider than its tab list', () => {
    const src = readFileSync('src/renderer/src/components/TabStrip.vue', 'utf8')
    const tab = src.match(/v-for="tab in views"[\s\S]*?class="([^"]*)"/)?.[1] ?? ''
    expect(tab.split(/\s+/)).toContain('max-w-[min(240px,100%)]')
    expect(tab.split(/\s+/)).not.toContain('max-w-[240px]')
  })
})
