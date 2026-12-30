// @vitest-environment jsdom
/** Settings → Memory: the default capture switch and what it says before and after the click. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import MemoryLocationPane from '../src/renderer/src/components/MemoryLocationPane.vue'
import { useMemoryStore } from '../src/renderer/src/stores/memory'
import type { CaptureDefaultResult } from '../src/preload'

const words = en.memoryLocation.capture
let wrapper: VueWrapper
let value: boolean
let get: ReturnType<typeof vi.fn<(untilEnd?: boolean) => Promise<CaptureDefaultResult>>>
let set: ReturnType<typeof vi.fn<(on: boolean) => Promise<CaptureDefaultResult>>>
const folderGet = vi.fn(async () => ({ ok: true, enabled: value }))

beforeEach(() => {
  value = true
  folderGet.mockClear()
  get = vi.fn(async () => ({ ok: true, enabled: value }) as CaptureDefaultResult)
  set = vi.fn(async (on: boolean) => {
    value = on
    return { ok: true, enabled: on } as CaptureDefaultResult
  })
  const api: Record<string, unknown> = {
    memoryLocationGetGlobal: async () => ({ mode: 'in-project' }),
    memoryCaptureDefaultGet: (untilEnd?: boolean) => get(untilEnd),
    memoryCaptureDefaultSet: (on: boolean) => set(on),
    memorySessionDigestsGet: folderGet
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t, p: string) => t[p] ?? vi.fn(async () => undefined)
  })
  setActivePinia(createPinia())
})

afterEach(() => {
  wrapper.unmount()
  i18n.global.locale.value = 'en'
  document.body.innerHTML = ''
})

async function open(): Promise<void> {
  wrapper = mount(MemoryLocationPane, { attachTo: document.body, global: { plugins: [i18n] } })
  await flushPromises()
}

const toggle = (): HTMLButtonElement => document.querySelector('[role="switch"]')!
const checked = (): boolean => toggle().getAttribute('aria-checked') === 'true'
/** What the person can read: the hidden half of the note's cell is not it. */
function note(): string {
  const cell = document.querySelector<HTMLElement>('[data-capture-note]')!
  return [...cell.children]
    .filter((c) => !(c as HTMLElement).classList.contains('invisible'))
    .map((c) => c.textContent!.replace(/\s+/g, ' ').trim())
    .join(' ')
}
const hint = (locale = en): string =>
  `${locale.memoryLocation.capture.hint.replace('{item}', locale.folderMenu.sessionDigestsOn)} ${locale.memoryLocation.capture.stays}`
const press = async (el: HTMLElement): Promise<void> => {
  el.click()
  await flushPromises()
}

describe('the default capture switch', () => {
  it('is on, and says what turning it off erases before the click', async () => {
    await open()
    expect(checked()).toBe(true)
    expect(toggle().getAttribute('aria-label')).toBe(words.label)
    expect(document.body.textContent).toContain(words.eyebrow)
    expect(note()).toBe(hint())
    i18n.global.locale.value = 'pt-BR'
    await flushPromises()
    expect(note()).toBe(hint(ptBR))
  })

  it('cannot be pressed again while it erases, and says so', async () => {
    let done!: () => void
    set = vi.fn(
      (on: boolean) =>
        new Promise<CaptureDefaultResult>((resolve) => {
          done = () => resolve({ ok: true, enabled: on })
        })
    )
    await open()
    await press(toggle())
    expect(set).toHaveBeenCalledWith(false)
    expect(checked()).toBe(false)
    expect(toggle().disabled).toBe(true)
    expect(document.querySelector('[role="status"]')!.textContent).toContain(words.working)
    await press(toggle())
    expect(set).toHaveBeenCalledTimes(1)
    done()
    await flushPromises()
    expect(toggle().disabled).toBe(false)
    expect(document.querySelector('[role="status"]')!.textContent!.trim()).toBe('')
  })

  it('shows the erase still running when the pane is opened over it', async () => {
    let done!: () => void
    get = vi.fn((untilEnd?: boolean) =>
      untilEnd
        ? new Promise<CaptureDefaultResult>((resolve) => {
            done = () => resolve({ ok: false, code: 'erase-failed' })
          })
        : Promise.resolve({ ok: true, enabled: false, erasing: true } as CaptureDefaultResult)
    )
    await open()
    expect(checked()).toBe(false)
    expect(toggle().disabled).toBe(true)
    done()
    await flushPromises()
    expect(toggle().disabled).toBe(false)
    expect(note()).toContain(words.eraseFailed)
  })

  it('says what is left when the erase failed, with the button that tries again', async () => {
    set = vi.fn(async () => ({ ok: false, code: 'erase-failed' }) as CaptureDefaultResult)
    await open()
    await press(toggle())
    expect(checked()).toBe(false)
    expect(note()).toContain(words.eraseFailed)
    const again = [...document.querySelectorAll('button')].find(
      (b) => b.textContent!.trim() === words.eraseAgain
    )!
    set = vi.fn(async () => ({ ok: true, enabled: false }) as CaptureDefaultResult)
    await press(again)
    expect(set).toHaveBeenCalledWith(false)
    expect(note()).toBe(hint())
  })

  it('says on opening that an erase from before could not be done', async () => {
    get = vi.fn(
      async () => ({ ok: true, enabled: false, eraseFailed: true }) as CaptureDefaultResult
    )
    await open()
    expect(checked()).toBe(false)
    expect(toggle().disabled).toBe(false)
    expect(note()).toContain(words.eraseFailed)
    expect(document.body.textContent).toContain(words.eraseAgain)
  })

  it('leaves focus on the switch once the change is over', async () => {
    // A browser takes the focus from a control it disables; jsdom does not, so it is taken here.
    set = vi.fn(async (on: boolean) => {
      ;(document.activeElement as HTMLElement).blur()
      return { ok: true, enabled: on } as CaptureDefaultResult
    })
    await open()
    toggle().focus()
    await press(toggle())
    expect(document.activeElement).toBe(toggle())
  })

  it('shows what is true after a change that could not be saved', async () => {
    set = vi.fn(async () => ({ ok: false, code: 'save-failed' }) as CaptureDefaultResult)
    await open()
    await press(toggle())
    expect(checked()).toBe(true)
    expect(note()).toBe(words.failed)
  })

  it('names the file that cannot be read, and cannot be pressed', async () => {
    get = vi.fn(
      async () =>
        ({ ok: false, code: 'switch-unreadable', file: '/work/x.json' }) as CaptureDefaultResult
    )
    await open()
    expect(toggle().disabled).toBe(true)
    expect(note()).toContain('/work/x.json')
    // Nothing is captured then, so it is not drawn as on.
    expect(checked()).toBe(false)
  })

  it('reads the folders switches again, which followed the default', async () => {
    await useMemoryStore().loadSessionDigests('/work/example-web')
    await open()
    await press(toggle())
    expect(useMemoryStore().peekSessionDigests('/work/example-web')).toBe(false)
  })
})
