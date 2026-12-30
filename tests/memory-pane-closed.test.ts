// @vitest-environment jsdom
/** The memory stays inside its project (BUG-394): what the Memory pane says when it is closed. */
import { describe, it, expect, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import type { AnyHelperPane } from '../src/renderer/src/stores/helpers'
import { memoryClosedMessage, parseMemoryClosed } from '../src/shared/memory-closed'

const FOLDER = '/work/example-web'
const LINK = '.harnu/memory'

let pane: VueWrapper | null = null

async function shown(
  why: 'tracked' | 'unknown',
  more: { untrack?: string; folder?: string } = {}
): Promise<string> {
  const api: Record<string, unknown> = {
    memoryRead: async () => ({
      ok: true,
      data: {
        exists: false,
        notFollowed: { link: LINK, why, ...more },
        memoryDir: `${FOLDER}/.harnu/memory`,
        hot: null,
        hotPreview: '',
        decisions: null,
        timeline: []
      }
    })
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(t, p: string) {
      return p in t ? t[p] : () => () => {}
    }
  })
  const pinia = createPinia()
  setActivePinia(pinia)
  pane = mount(MemoryPane, {
    props: {
      pane: { id: 'h-memory', type: 'memory', folder: FOLDER } as AnyHelperPane,
      worktreePath: FOLDER
    },
    global: { plugins: [pinia, i18n] }
  })
  await flushPromises()
  return pane.get('[data-testid="memory-closed"]').text()
}

afterEach(() => {
  pane?.unmount()
  i18n.global.locale.value = 'en'
})

describe('a memory that is not followed', () => {
  it.each([
    ['en', en],
    ['pt-BR', ptBR]
  ] as const)('says why and names the link (%s)', async (locale, messages) => {
    i18n.global.locale.value = locale
    const sentence = (key: 'tracked' | 'unknown'): string =>
      messages.memoryPane.closed[key].replace('{link}', LINK)

    expect(await shown('tracked')).toContain(sentence('tracked'))
    pane?.unmount()
    expect(await shown('unknown')).toContain(sentence('unknown'))
    expect(sentence('unknown')).not.toBe(sentence('tracked'))
  })

  it.each([
    ['en', en],
    ['pt-BR', ptBR]
  ] as const)(
    'gives the command only when there is one, else the folder that holds the link (%s)',
    async (locale, messages) => {
      i18n.global.locale.value = locale
      const closed = messages.memoryPane.closed as Record<string, string>

      expect(await shown('tracked', { untrack: LINK })).toContain(
        closed.trackedCommand
          ?.replace('{link}', LINK)
          .replace('{command}', `git rm --cached -- ${LINK}`)
      )
      pane?.unmount()
      expect(await shown('tracked')).not.toContain('git rm')
      pane?.unmount()
      expect(await shown('tracked', { folder: '~/notes' })).toContain(
        closed.trackedElsewhere?.replace('{link}', LINK).replace('{folder}', '~/notes')
      )
    }
  )

  it('never says the memory is empty', async () => {
    const text = await shown('tracked')

    expect(text).not.toContain(en.memoryPane.empty.title)
    expect(pane!.text()).not.toContain(en.memoryPane.empty.title)
  })
})

describe('the reason that crossed to another screen', () => {
  it.each(['tracked', 'unknown'] as const)('is read back from the error text (%s)', (why) => {
    const closed = { link: '.harnu/memory', why }
    const crossed = `Error invoking remote method 'roadmap:load': MemoryNotFollowedError: ${memoryClosedMessage(closed)}`

    expect(parseMemoryClosed(crossed)).toEqual(closed)
    expect(parseMemoryClosed('ENOENT: no such file')).toBeNull()
  })
})
