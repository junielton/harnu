// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { A, bootTabArea, frames, teardownTabArea } from './helpers/agent-tab-area'

/**
 * Tabs shell S-7, AC-27 — the keys the operator types keep their place when an agent's tab goes. Closing the agent's
 * last tab folds the two groups back into one; the operator's group is drawn again in its new place, and an element
 * moved in the page loses the keyboard. The terminal the operator was typing in must still hold it afterwards.
 */

afterEach(teardownTabArea)

describe('an agent closing its tab never takes the keyboard (tabs shell S-7, AC-27)', () => {
  it('the terminal being typed in keeps the keyboard when the groups fold back into one', async () => {
    const env = await bootTabArea()
    env.sessions.select('s-a')
    await frames()
    const input = document.querySelector<HTMLTextAreaElement>('.xterm textarea')
    expect(input).not.toBeNull()
    input!.focus()
    expect(document.activeElement).toBe(input)

    const file = env.agentOpensFile()
    await frames()
    expect(Object.keys(env.tabs.layoutOf(A).groups)).toHaveLength(2)
    expect(document.activeElement).toBe(input)

    env.closePane(file)
    await frames()
    expect(Object.keys(env.tabs.layoutOf(A).groups)).toHaveLength(1)
    expect(document.activeElement).toBe(input)
  })

  it('a terminal tab being typed in keeps the keyboard when the groups fold back into one', async () => {
    const env = await bootTabArea()
    env.sessions.selectFolder(A)
    await env.tabs.load(A)
    const term = env.openTerminal()
    await frames()
    const input = document.querySelector<HTMLTextAreaElement>('.xterm textarea')
    expect(input).not.toBeNull()
    input!.focus()
    expect(document.activeElement).toBe(input)

    const file = env.agentOpensFile()
    await frames()
    expect(Object.keys(env.tabs.layoutOf(A).groups)).toHaveLength(2)
    expect(document.activeElement).toBe(input)

    env.closePane(file)
    await frames()
    expect(Object.keys(env.tabs.layoutOf(A).groups)).toHaveLength(1)
    expect(env.tabs.layoutOf(A).tabs[term]).toBeDefined()
    expect(document.activeElement).toBe(input)
  })
})
