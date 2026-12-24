// @vitest-environment jsdom
/**
 * The "store this project's memory in…" dialog opened on a record edited by hand: an override that
 * says `central` and names no root must leave the dialog usable, so it can be fixed there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import MemoryLocationDialog from '../src/renderer/src/components/MemoryLocationDialog.vue'
import { useUiStore } from '@renderer/stores/ui'
import { i18n } from '@renderer/i18n'

const FOLDER = '/home/user/example-web'

let wrapper: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  const override = { mode: 'central' }
  ;(window as unknown as { api: unknown }).api = {
    memoryLocationGetForFolder: vi.fn(async () => ({
      ok: true,
      effective: override,
      override,
      globalDefault: { mode: 'in-project' },
      memoryDir: `${FOLDER}/.harnu/memory`,
      mode: 'central',
      checkout: FOLDER,
      exists: true
    }))
  }
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('MemoryLocationDialog with a central override that names no root', () => {
  it('shows an empty root to fill in', async () => {
    const ui = useUiStore()
    ui.openMemoryLocation(FOLDER)
    wrapper = mount(MemoryLocationDialog, { attachTo: document.body, global: { plugins: [i18n] } })
    await flushPromises()

    const input = document.body.querySelector<HTMLInputElement>(
      '[role="dialog"] input[type="text"]'
    )
    expect(input?.value).toBe('')
  })
})
