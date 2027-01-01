// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { i18n } from '@renderer/i18n'
import CanvasRunPicker from '../src/renderer/src/components/CanvasRunPicker.vue'

/** Canvas S-5, delta 1: a model name longer than a session or the popover may write. */

const HUGE = 'm'.repeat(1_000_000)
const mounted: VueWrapper[] = []

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

async function open(model: string): Promise<VueWrapper> {
  const anchor = document.body.appendChild(document.createElement('button'))
  const picker = mount(CanvasRunPicker, {
    props: { anchor, model },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  mounted.push(picker)
  await flushPromises()
  return picker
}

const first = (): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>('[data-canvas-run-field="model"] button')!

describe('a model name past the limit in the popover', () => {
  it('is shown cut to 64, pressed, and taken away by pressing it', async () => {
    const picker = await open(HUGE)
    expect(first().textContent!.trim()).toBe(`${'m'.repeat(63)}…`)
    expect(first().getAttribute('aria-pressed')).toBe('true')
    first().click()
    expect(picker.emitted('pick')).toEqual([['model', undefined]])
  })

  it('leaves a name of 64 as it is written', async () => {
    await open('m'.repeat(64))
    expect(first().textContent!.trim()).toBe('m'.repeat(64))
  })
})
