// @vitest-environment jsdom
/**
 * BUG-372. A browser pane watches the whole page for DOM changes, because a change can move the pane without
 * resizing it. A code editor mutates its own scroller on every keystroke, and nothing in there can move a
 * neighbour: reacting to it cost a forced layout per key and per open pane, while the window was already busy.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount, flushPromises } from '@vue/test-utils'
import { i18n } from '../src/renderer/src/i18n'
import BrowserPane from '../src/renderer/src/components/BrowserPane.vue'

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

async function mountPane() {
  const g = globalThis as unknown as { window: { api: unknown }; ResizeObserver: unknown }
  g.window.api = new Proxy(
    {},
    {
      get: (_t, name: string) => () =>
        name.startsWith('on') ? () => undefined : Promise.resolve(null)
    }
  )
  g.ResizeObserver = class {
    observe(): void {
      /* the fake pane never resizes */
    }
    unobserve(): void {
      /* nothing observed */
    }
    disconnect(): void {
      /* nothing to release */
    }
  }
  // An editor beside the pane, as in a split group.
  const editor = document.createElement('div')
  editor.className = 'cm-editor'
  editor.innerHTML = '<div class="cm-scroller"><div class="cm-content"></div></div>'
  document.body.appendChild(editor)
  const pinia = createPinia()
  setActivePinia(pinia)
  const w = mount(BrowserPane, {
    props: {
      pane: {
        id: 'bp-typing',
        type: 'browser',
        payload: { name: '', url: '', openedBy: 'operator', partition: 'operator' }
      } as never,
      worktreePath: '/work/example-web'
    },
    global: { plugins: [pinia, i18n] },
    attachTo: document.body
  })
  await flushPromises()
  const host = w.get('[data-testid="browser-host"]').element
  const rectRead = vi.fn(() => new DOMRect(0, 0, 400, 300))
  host.getBoundingClientRect = rectRead
  // Let the checks the mount asked for run out, then count only what a mutation causes.
  await vi.advanceTimersByTimeAsync(2000)
  rectRead.mockClear()
  return { w, editor, rectRead }
}

describe('a browser pane beside an editor', () => {
  it('does not measure itself when only the editor content changes', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame']
    })
    const { w, editor, rectRead } = await mountPane()

    const content = editor.querySelector('.cm-content')!
    content.appendChild(document.createElement('div'))
    content.firstElementChild!.setAttribute('style', 'left: 10px')
    await vi.advanceTimersByTimeAsync(500)

    expect(rectRead).not.toHaveBeenCalled()
    w.unmount()
  })

  it('still measures itself when anything else on the page changes, the editor frame included', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame']
    })
    const { w, editor, rectRead } = await mountPane()

    editor.setAttribute('class', 'cm-editor cm-focused')
    await vi.advanceTimersByTimeAsync(500)
    expect(rectRead).toHaveBeenCalled()

    rectRead.mockClear()
    document.body.appendChild(document.createElement('aside'))
    await vi.advanceTimersByTimeAsync(500)
    expect(rectRead).toHaveBeenCalled()
    w.unmount()
  })
})
