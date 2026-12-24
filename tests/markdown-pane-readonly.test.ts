// @vitest-environment jsdom
/**
 * T624 S-3 — the Markdown pane on a file it may only read (a memory page in central storage): it
 * offers no edit, says so, and its reload reads the file again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import MarkdownPane, {
  __resetMarkdownDraftCacheForTests
} from '../src/renderer/src/components/MarkdownPane.vue'
import { useHelpersStore } from '@renderer/stores/helpers'
import { i18n } from '@renderer/i18n'

const FILE = '/home/user/vault/example-web--0a1b2c3d/hot.md'

let content = ''
let readOnly = true
let markdownRead: ReturnType<typeof vi.fn>
let markdownWrite: ReturnType<typeof vi.fn>
let wrapper: VueWrapper | null = null

beforeEach(() => {
  __resetMarkdownDraftCacheForTests()
  setActivePinia(createPinia())
  i18n.global.locale.value = 'en'
  content = '# Where we left off'
  readOnly = true
  markdownRead = vi.fn(async (path: string) => ({
    ok: true,
    path,
    kind: 'text',
    content,
    ...(readOnly ? { readOnly: true } : {})
  }))
  markdownWrite = vi.fn(async () => ({ ok: true }))
  const api: Record<string, unknown> = { markdownRead, markdownWrite }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t, k: string) => (k in t ? t[k] : () => () => {})
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

async function open(extra: Record<string, unknown> = {}): Promise<VueWrapper> {
  wrapper = mount(MarkdownPane, {
    props: {
      pane: { id: 'p1', type: 'markdown', cwd: '/wt', ratio: 1, filePath: FILE, ...extra },
      worktreePath: '/wt'
    } as never,
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  await flushPromises()
  return wrapper
}

const editButton = (w: VueWrapper): boolean => w.find('button[aria-label="Edit"]').exists()
const chip = (w: VueWrapper): boolean => w.find('[data-testid="markdown-read-only"]').exists()

describe('MarkdownPane — a read-only file', () => {
  it('offers no edit and says it is read only', async () => {
    const w = await open()
    expect(editButton(w)).toBe(false)
    expect(w.get('[data-testid="markdown-read-only"]').text()).toBe('Read only')
    expect(w.get('[data-testid="markdown-read-only"]').attributes('title')).toBe(
      'This page is outside your folders, so it opens for reading only.'
    )
    expect(w.text()).toContain('Where we left off')
  })

  it('keeps an editable file as it was', async () => {
    readOnly = false
    const w = await open()
    expect(editButton(w)).toBe(true)
    expect(chip(w)).toBe(false)
  })

  it('never goes to edit mode, however it is asked', async () => {
    content = ''
    const w = await open({ initialMode: 'edit' })
    useHelpersStore().markdownEditRequest = 'p1'
    await flushPromises()
    expect(w.find('button[aria-label="Save (⌘S)"]').exists()).toBe(false)
    expect(markdownWrite).not.toHaveBeenCalled()
  })

  it('reads the file again on reload', async () => {
    const w = await open()
    content = '# Changed on disk'
    await w.get('button[aria-label="Reload file"]').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Changed on disk')
    expect(chip(w)).toBe(true)
    expect(editButton(w)).toBe(false)
  })
})
