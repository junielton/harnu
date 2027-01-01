// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import MarkdownRenderer from '../src/renderer/src/components/MarkdownRenderer.vue'
import { renderMarkdown } from '../src/renderer/src/lib/markdown'
import { i18n } from '@renderer/i18n'

/**
 * A canvas box's text draws no image (links S-2, AC-24): a text a session wrote could otherwise
 * make the pane ask a server for a file. Every other use of the renderer draws images as before.
 */

const SOURCE = [
  '![a web picture](https://example.invalid/web.png "title")',
  '![a data picture](data:image/png;base64,AAAA)',
  '![a relative picture](assets/a.png)',
  '[![in a link](b.png)](https://example.invalid/page)',
  '![<img src=x onerror=1>](c.png)'
].join('\n\n')

const dom = (html: string): HTMLElement => {
  const el = document.createElement('div')
  el.innerHTML = html
  return el
}

describe('images as text', () => {
  it('draws every image as its alternative text', () => {
    const out = dom(renderMarkdown(SOURCE, undefined, undefined, { imagesAsText: true }))
    expect(out.querySelector('img')).toBeNull()
    for (const alt of ['a web picture', 'a data picture', 'a relative picture']) {
      expect(out.textContent).toContain(alt)
    }
    expect(out.querySelector('a')?.textContent).toBe('in a link')
    // An alternative text that looks like HTML stays text.
    expect(out.textContent).toContain('<img src=x onerror=1>')
  })

  it('without the option an image is left as it is written', () => {
    const images = [...dom(renderMarkdown(SOURCE)).querySelectorAll('img')]
    expect(images.map((img) => img.getAttribute('src'))).toEqual([
      'https://example.invalid/web.png',
      'data:image/png;base64,AAAA',
      'assets/a.png',
      'b.png',
      'c.png'
    ])
    expect(images[0].getAttribute('alt')).toBe('a web picture')
    expect(images[0].getAttribute('title')).toBe('title')
  })

  it('the component has the option, off unless asked, and then reads no file', async () => {
    const markdownRead = vi.fn()
    ;(window as unknown as { api: unknown }).api = { markdownRead }
    const props = { source: '![shot](assets/a.png)', linkBase: '/repo' }
    const asText = mount(MarkdownRenderer, {
      props: { ...props, imagesAsText: true },
      global: { plugins: [i18n] }
    })
    await flushPromises()
    expect(asText.find('img').exists()).toBe(false)
    expect(asText.text()).toBe('shot')
    expect(markdownRead).not.toHaveBeenCalled()

    markdownRead.mockReturnValue(new Promise(() => {}))
    const plain = mount(MarkdownRenderer, { props, global: { plugins: [i18n] } })
    await flushPromises()
    expect(plain.find('img').exists()).toBe(true)
    expect(markdownRead).toHaveBeenCalledOnce()
  })
})

describe('line breaks as typed (links S-2)', () => {
  const typed = 'Goals\nship the API\nwrite the docs'

  it('joins them unless asked', () => {
    expect(renderMarkdown(typed)).toBe('<p>Goals\nship the API\nwrite the docs</p>\n')
  })

  it('shows one line break for one Enter when asked, code untouched', () => {
    const html = renderMarkdown(`${typed}\n\n\`\`\`\na\nb\n\`\`\``, undefined, undefined, {
      lineBreaks: true
    })
    expect(html).toContain('<p>Goals<br>\nship the API<br>\nwrite the docs</p>')
    expect(html.match(/<br>/g)).toHaveLength(2)
  })

  it('is an option of the renderer component, off for every other user', () => {
    const drawn = (props: Record<string, unknown>): number =>
      mount(MarkdownRenderer, {
        props: { source: typed, ...props },
        global: { plugins: [i18n] }
      }).findAll('br').length
    expect(drawn({})).toBe(0)
    expect(drawn({ lineBreaks: true })).toBe(2)
  })
})
