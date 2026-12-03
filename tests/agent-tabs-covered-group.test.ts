// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { A, bootTabArea, frames, teardownTabArea } from './helpers/agent-tab-area'

/**
 * Tabs shell S-7, AC-28 — a covered group clears no mark: the tab it shows under the Folder View (or a takeover, a
 * maximized neighbour) is not seen. The mark goes once the tabs are on screen.
 */

afterEach(teardownTabArea)

describe('a covered group sees nothing (tabs shell S-7, AC-28)', () => {
  it('a group under the Folder View clears no mark, and the mark goes once the tabs are shown', async () => {
    const env = await bootTabArea()
    env.sessions.selectFolder(A)
    await env.tabs.load(A)
    await frames()
    expect(env.hold.folderViewOnScreen(A)).toBe(true)
    const file = env.agentOpensFile()
    await frames()
    // Mounted under the Folder View, the file is its group's shown tab, but nobody sees it.
    expect(env.tabs.layoutOf(A).tabs[file]).toBeTruthy()
    expect(env.hold.folderViewOnScreen(A)).toBe(true)
    expect(env.unseen.value.has(file)).toBe(true)

    // The operator clicks the folder: the tabs are on screen, the file is painted, its mark goes.
    env.sessions.selectFolder(A)
    await frames()
    expect(env.hold.folderViewOnScreen(A)).toBe(false)
    expect(env.unseen.value.has(file)).toBe(false)
  })
})
