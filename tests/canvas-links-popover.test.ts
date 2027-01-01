// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import CanvasLinksPopover from '../src/renderer/src/components/CanvasLinksPopover.vue'
import { i18n } from '../src/renderer/src/i18n'
import type { LinkSearch } from '../src/main/canvas-links'

/**
 * Canvas links S-3: `Enter` while a search runs is about the text in the field, not the one before
 * it. The search here answers when the test says so.
 */
type Find = (text: string) => Promise<LinkSearch | null>

let pane: VueWrapper | null = null
const answers = new Map<string, (found: LinkSearch) => void>()
const find: Find = (text) => new Promise((resolve) => answers.set(text, resolve))

const files = (...paths: string[]): LinkSearch => ({
  cards: [],
  files: paths.map((path) => ({ path }))
})

async function open(): Promise<void> {
  // jsdom has no layout, and so no scrolling.
  Element.prototype.scrollIntoView = (): void => {}
  const anchor = document.body.appendChild(document.createElement('button'))
  pane = mount(CanvasLinksPopover, {
    attachTo: document.body,
    props: { rows: [], full: false, repo: null, anchor, find },
    global: { plugins: [i18n] }
  })
  await flushPromises()
}

const field = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>('[data-testid="canvas-links-field"]')!

async function type(text: string): Promise<void> {
  field().value = text
  field().dispatchEvent(new Event('input'))
  await flushPromises()
}

async function key(name: string): Promise<void> {
  field().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))
  await flushPromises()
}

async function answer(text: string, found: LinkSearch): Promise<void> {
  answers.get(text)!(found)
  await flushPromises()
}

const added = (): string[] =>
  (pane!.emitted('add') ?? []).map((args) => (args as [{ ref: string }])[0].ref)

/** "al" is answered and shows `old.md`; "alpha" is typed and not answered yet. */
async function searching(): Promise<void> {
  await open()
  await type('al')
  await answer('al', files('old.md'))
  await type('alpha')
}

afterEach(() => {
  pane?.unmount()
  pane = null
  answers.clear()
  document.body.innerHTML = ''
})

describe('Enter while a search runs', () => {
  it('adds the first offer of the text in the field, once it is answered', async () => {
    await searching()
    await key('Enter')
    expect(added()).toEqual([])
    await answer('alpha', files('alpha.md', 'alpha-2.md'))
    expect(added()).toEqual(['alpha.md'])
    expect(field().value).toBe('')
  })

  it('adds nothing when the text finds nothing', async () => {
    await searching()
    await key('Enter')
    await answer('alpha', files())
    expect(added()).toEqual([])
    expect(field().value).toBe('alpha')
  })

  it.each(['ArrowDown', 'Escape', 'x', 'Shift'])(
    'is forgotten by a further key: "%s"',
    async (further) => {
      await searching()
      await key('Enter')
      await key(further)
      await answer('alpha', files('alpha.md'))
      expect(added()).toEqual([])
    }
  )

  it('is forgotten by a text that changed without a key', async () => {
    await searching()
    await key('Enter')
    await type('alphabet')
    await answer('alphabet', files('alphabet.md'))
    expect(added()).toEqual([])
  })

  it('leaves a press on a shown offer adding that offer, and only it', async () => {
    await searching()
    await key('Enter')
    document.querySelector<HTMLElement>('[data-testid="canvas-link-result"]')!.click()
    await flushPromises()
    await answer('alpha', files('alpha.md'))
    expect(added()).toEqual(['old.md'])
  })

  it('changes nothing once the text is answered', async () => {
    await searching()
    await answer('alpha', files('alpha.md'))
    await key('Enter')
    expect(added()).toEqual(['alpha.md'])
  })
})
