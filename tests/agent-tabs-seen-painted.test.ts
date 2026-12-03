// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { A, bootTabArea, frames, teardownTabArea } from './helpers/agent-tab-area'

/**
 * Tabs shell S-7, AC-28 — an agent's tab keeps its "new" mark until it was really painted on screen. A tab that is
 * its group's shown one only for a moment that is never painted keeps it: the Folder View gives way to a session the
 * operator clicked, whose tab goes on top in the same tick, so the agent's file waiting behind the Folder View is
 * never drawn.
 */

afterEach(teardownTabArea)

describe('a tab is seen only once it was painted (tabs shell S-7, AC-28)', () => {
  it('a click on a session keeps the mark of the file it never showed', async () => {
    const env = await bootTabArea()
    env.sessions.selectFolder(A)
    await env.tabs.load(A)
    await frames()
    const file = env.agentOpensFile()
    await frames()
    expect(env.unseen.value.has(file)).toBe(true)

    // The session's row: the Folder View gives way and the session's tab goes on top in the same tick.
    env.sessions.select('s-a')
    await Promise.resolve() // the click's own task ends: Vue renders what the click changed
    await frames()
    const layout = env.tabs.layoutOf(A)
    const shown = Object.values(layout.groups).map((g) => g.activeTabId)
    expect(shown).not.toContain(file)
    expect(env.unseen.value.has(file)).toBe(true)
  })
})
