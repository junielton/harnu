// @vitest-environment jsdom
/**
 * Tabs shell S-11 delta 2, item 2: a shortcut pressed in a browser page runs in the app (main forwards the chord),
 * but the page keeps the keyboard. Anything the shortcut opens that takes typing (the jump palette, the command
 * palette, a rename, a dialog's field) must take the keyboard from the page, and Esc that closes it gives it back to
 * the page, through the shared `useKeyboardReturn`. A shortcut that opens nothing to type in (reload, zoom) leaves the
 * page its keyboard.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endPageChordWatch, runPageChord } from '../src/renderer/src/lib/page-chord-keyboard'

/** Every `take` the rule makes, so a test sees the page it named (S-11 delta 3: the verifier's G4). */
const takes = vi.hoisted(() => [] as unknown[][])
vi.mock('../src/renderer/src/composables/useKeyboardReturn', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../src/renderer/src/composables/useKeyboardReturn')>()
  return {
    useKeyboardReturn: () => {
      const k = real.useKeyboardReturn()
      return {
        ...k,
        take: (...a: Parameters<typeof k.take>) => {
          takes.push(a)
          k.take(...a)
        }
      }
    }
  }
})

const api = {
  browserFocusApp: vi.fn(async () => true),
  browserFocusPage: vi.fn(async (_p: string, _t?: string) => true)
}

beforeEach(() => {
  ;(window as unknown as { api: unknown }).api = api
  api.browserFocusApp.mockClear()
  api.browserFocusPage.mockClear()
  takes.length = 0
  document.body.innerHTML = ''
})

afterEach(() => {
  // A watch left open keeps timers of up to 1 s; one firing after jsdom is torn down is an unhandled error.
  endPageChordWatch()
  document.body.innerHTML = ''
  delete (window as unknown as { api?: unknown }).api
})

/** A palette as a command opens it: a dialog with a field, focused on mount (after a tick). */
function openPalette(): { root: HTMLElement; input: HTMLInputElement } {
  const root = document.createElement('div')
  root.setAttribute('role', 'dialog')
  const input = document.createElement('input')
  root.appendChild(input)
  document.body.appendChild(root)
  // Its own Esc closes it, as the palettes do.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') root.remove()
  })
  setTimeout(() => input.focus(), 0)
  return { root, input }
}

const press = (el: Element, key: string): void => {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('a shortcut pressed in a page', () => {
  it('that opens something to type in takes the keyboard from the page', async () => {
    let opened: ReturnType<typeof openPalette> | null = null
    runPageChord('bp-1', () => {
      opened = openPalette()
    })
    await tick()
    await tick()
    expect(document.activeElement).toBe(opened!.input)
    expect(api.browserFocusApp).toHaveBeenCalledTimes(1)
    // It records the page it took the keyboard from, so Esc can give it back.
    expect(takes).toEqual([[false, { paneId: 'bp-1' }]])
  })

  // S-11 delta 3, item 1: Settings focuses a button, not a field. Any layer a shortcut opens holds the keyboard, so its
  // Esc reaches it, and gives the keyboard back to the page.
  it('that opens a layer focused on a button takes the keyboard, and Esc gives it back', async () => {
    const root = document.createElement('div')
    root.setAttribute('role', 'dialog')
    const list = document.createElement('div')
    list.setAttribute('role', 'listbox')
    const button = document.createElement('button')
    list.appendChild(button)
    root.appendChild(list)
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      root.remove()
      window.removeEventListener('keydown', onEsc)
    }
    runPageChord('bp-7', () => {
      document.body.appendChild(root)
      window.addEventListener('keydown', onEsc)
      setTimeout(() => button.focus(), 0)
    })
    await tick()
    await tick()
    expect(api.browserFocusApp).toHaveBeenCalledTimes(1)
    expect(takes).toEqual([[false, { paneId: 'bp-7' }]])
    // An Esc inside its inner list does not end the watch: the dialog is the layer.
    press(button, 'ArrowDown')
    press(button, 'Escape')
    await tick()
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalledWith('bp-7', undefined))
  })

  it('gives the page its keyboard back when Esc closes what it opened', async () => {
    let opened: ReturnType<typeof openPalette> | null = null
    runPageChord('bp-1', () => {
      opened = openPalette()
    })
    await tick()
    await tick()
    press(opened!.input, 'Escape')
    await tick()
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalledWith('bp-1', undefined))
  })

  it('sees the Esc of a layer that swallows it at the window, as the jump palette does', async () => {
    const root = document.createElement('div')
    root.setAttribute('role', 'dialog')
    const input = document.createElement('input')
    root.appendChild(input)
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      root.remove()
      window.removeEventListener('keydown', onEsc, true)
    }
    runPageChord('bp-1', () => {
      document.body.appendChild(root)
      window.addEventListener('keydown', onEsc, true)
      setTimeout(() => input.focus(), 0)
    })
    await tick()
    await tick()
    press(input, 'Escape')
    await tick()
    await vi.waitFor(() => expect(api.browserFocusPage).toHaveBeenCalledWith('bp-1', undefined))
  })

  it('leaves the keyboard where a choice sent it, and no later Esc reaches the page', async () => {
    let opened: ReturnType<typeof openPalette> | null = null
    runPageChord('bp-1', () => {
      opened = openPalette()
    })
    await tick()
    await tick()
    // Enter chooses: the palette closes and the app puts the keyboard on what was chosen.
    const chosen = document.createElement('textarea')
    document.body.appendChild(chosen)
    opened!.root.remove()
    chosen.focus()
    await tick()
    press(chosen, 'Escape')
    await tick()
    expect(api.browserFocusPage).not.toHaveBeenCalled()
  })

  it('that opens nothing to type in leaves the page its keyboard', async () => {
    const button = document.createElement('button')
    document.body.appendChild(button)
    runPageChord('bp-1', () => {
      // A reload, a zoom: nothing in the app takes the focus.
    })
    await tick()
    await new Promise((r) => setTimeout(r, 50))
    // Later, the operator clicks a button in the app: not the chord's doing.
    button.focus()
    await tick()
    expect(api.browserFocusApp).not.toHaveBeenCalled()
  })

  it('an Esc that only clears the field keeps the palette and the keyboard', async () => {
    const root = document.createElement('div')
    const input = document.createElement('input')
    root.appendChild(input)
    document.body.appendChild(root)
    runPageChord('bp-1', () => input.focus())
    await tick()
    press(input, 'Escape')
    await tick()
    expect(document.activeElement).toBe(input)
    expect(api.browserFocusPage).not.toHaveBeenCalled()
  })
})
