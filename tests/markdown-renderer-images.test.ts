// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import MarkdownRenderer from '../src/renderer/src/components/MarkdownRenderer.vue'
import { i18n } from '@renderer/i18n'

/**
 * A relative `![](assets/x.png)` is shown from the `data:` URL the confined `markdown:read`
 * returns (the app CSP allows `img-src data:` only). Only with a `linkBase`; only for local
 * paths; and only when the file really is an image.
 */
const markdownRead = vi.fn()

beforeEach(() => {
  markdownRead.mockReset()
  ;(window as unknown as { api: unknown }).api = { markdownRead }
})

function mountSource(source: string, linkBase?: string) {
  return mount(MarkdownRenderer, { props: { source, linkBase }, global: { plugins: [i18n] } })
}

describe('MarkdownRenderer — relative images', () => {
  it('reads a relative image against the link base and shows its data URL', async () => {
    markdownRead.mockResolvedValue({
      ok: true,
      kind: 'image',
      content: 'data:image/png;base64,AAA'
    })
    const w = mountSource('![shot](assets/a%20b.png)', '/repo/docs')
    await flushPromises()
    expect(markdownRead).toHaveBeenCalledWith('assets/a b.png', '/repo/docs')
    expect(w.get('img').attributes('src')).toBe('data:image/png;base64,AAA')
  })

  it('does not ask the app origin for the file while it loads', async () => {
    markdownRead.mockReturnValue(new Promise(() => {}))
    const w = mountSource('![shot](assets/a.png)', '/repo/docs')
    await flushPromises()
    expect(w.get('img').attributes('src')).toBeUndefined()
  })

  it('leaves images alone without a link base', async () => {
    mountSource('![shot](assets/a.png)')
    await flushPromises()
    expect(markdownRead).not.toHaveBeenCalled()
  })

  it('never reads remote or data images', async () => {
    mountSource('![a](https://example.com/a.png) ![b](data:image/png;base64,AAA)', '/repo/docs')
    await flushPromises()
    expect(markdownRead).not.toHaveBeenCalled()
  })

  it('shows nothing but the alt text when the read is refused or is not an image', async () => {
    markdownRead.mockResolvedValueOnce({ ok: false, code: 'outside-roots' })
    markdownRead.mockResolvedValueOnce({ ok: true, kind: 'text', content: 'secret' })
    const w = mountSource('![one](../x.png) ![two](notes.txt)', '/repo/docs')
    await flushPromises()
    for (const img of w.findAll('img')) expect(img.attributes('src')).toBeUndefined()
  })
})
