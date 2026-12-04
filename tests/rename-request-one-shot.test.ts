// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useUiStore } from '../src/renderer/src/stores/ui'

/**
 * Tabs shell S-10: `session.rename` and the sidebar row's Rename ask the strip that holds the focused session's tab to
 * edit its title. The ask is one-shot: when no strip takes it (the focused session is a terminal, whose tab cannot be
 * renamed, or no strip is on screen) it must not stay pending, or a strip mounted later (a split, a folder switch)
 * would put a title into edit mode by itself and take the keyboard from the terminal.
 */

beforeEach(() => setActivePinia(createPinia()))

describe('the rename request', () => {
  it('is cleared once the strips had their turn, even when none took it', async () => {
    const ui = useUiStore()
    ui.triggerRenameFocus()
    expect(ui.requestRenameFocus).toBe(true)
    await nextTick()
    await nextTick()
    expect(ui.requestRenameFocus).toBe(false)
  })
})
