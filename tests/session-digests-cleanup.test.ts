// @vitest-environment jsdom
/**
 * O5: Cleanup over a folder whose session digests are off. It digests nothing, says why in plain
 * words and keeps the confirmation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import CleanupTranscriptsConfirmDialog from '../src/renderer/src/components/CleanupTranscriptsConfirmDialog.vue'
import CleanupOtherItems from '../src/renderer/src/components/CleanupOtherItems.vue'
import { digestOrphans, type OrphanDigestDeps } from '../src/main/gc/gc-orphan-digest'
import type { OrphanTranscriptItem } from '../src/main/gc/gc-wire'

function item(slug: string, over: Partial<OrphanTranscriptItem> = {}): OrphanTranscriptItem {
  return {
    id: `transcripts:${slug}`,
    slug,
    folder: `/ws/org/proj/.claude/worktrees/${slug}`,
    repoLabel: 'proj',
    bytes: 1024,
    sessionCount: 2,
    newestAt: null,
    hasMemory: false,
    proof: 'proven',
    ...over
  }
}

describe('the orphan gather', () => {
  const LAST = '2026-12-23T11:00:00.000Z'

  function deps(over: Partial<OrphanDigestDeps> = {}): OrphanDigestDeps & { asked: string[] } {
    const asked: string[] = []
    const made = new Set<string>()
    return {
      asked,
      repoPaths: ['/ws/org/proj'],
      probe: { exists: async () => true, isCheckout: async () => true },
      sessionsOf: async (it) => [
        { sessionId: `${it.slug}-1`, transcriptPath: `/t/${it.slug}-1.jsonl`, mtimeMs: 1 },
        { sessionId: `${it.slug}-2`, transcriptPath: `/t/${it.slug}-2.jsonl`, mtimeMs: 2 }
      ],
      inspect: async () => ({ userTurns: 3, gitBranch: null, lastAt: LAST }),
      hasDigest: async (_home, sid) => made.has(sid),
      digest: async (a) => {
        asked.push(`${a.sessionId} from ${a.folder}`)
        made.add(a.sessionId)
      },
      ...over
    }
  }

  it('asks for no digest of a folder that is off, and says why', async () => {
    const off = item('off')
    const refusal = vi.fn(async (a: { folder: string }) =>
      a.folder === off.folder ? ('off' as const) : null
    )
    // One place left in the gather: the refused sessions do not take it.
    const d = deps({ refusal, maxPerGather: 2 })
    const [a, b] = await digestOrphans([off, item('on')], d)

    expect(d.asked).toEqual([`on-1 from ${item('on').folder}`, `on-2 from ${item('on').folder}`])
    expect(a!.digest).toEqual({
      done: 0,
      total: 2,
      home: '/ws/org/proj',
      refused: { why: 'off', sessions: 2 }
    })
    expect(b!.digest).toEqual({ done: 2, total: 2, home: '/ws/org/proj' })
    expect(refusal).toHaveBeenCalledWith({
      folder: off.folder,
      ownerRepo: '/ws/org/proj',
      lastAt: LAST
    })
  })
})

describe('what Cleanup says', () => {
  let wrapper: VueWrapper | null = null
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    i18n.global.locale.value = 'en'
    document.body.innerHTML = ''
  })

  const refused = (why: 'off' | 'before-on', sessions = 2, missing = 2) => ({
    digest: { done: 2 - missing, total: 2, home: '/ws/org/proj', refused: { why, sessions } }
  })

  async function open(items: OrphanTranscriptItem[]): Promise<HTMLElement> {
    wrapper = mount(CleanupTranscriptsConfirmDialog, {
      props: { items },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await flushPromises()
    return document.body.querySelector<HTMLElement>('[data-testid="orphan-dialog"]')!
  }
  const confirm = (): HTMLButtonElement =>
    document.body.querySelector<HTMLButtonElement>('[data-testid="orphan-dialog-confirm"]')!

  it('says capture is off, promises no retry and still asks', async () => {
    for (const [locale, messages] of [
      ['en', en],
      ['pt-BR', ptBR]
    ] as const) {
      i18n.global.locale.value = locale
      const dialog = await open([item('a', refused('off'))])
      const m = messages.cleanup.gc.orphans.confirm.undigested
      expect(dialog.textContent).toContain(m.off.replace('{n}', '2'))
      expect(dialog.textContent).not.toContain(m.retry)
      expect(dialog.textContent).not.toContain(m.row.split('·')[1]!.trim().split('{')[0])
      expect(confirm().disabled).toBe(true)
      document.body
        .querySelector<HTMLElement>('[data-testid="orphan-dialog-undigested-ack"]')!
        .click()
      await flushPromises()
      expect(confirm().disabled).toBe(false)
      wrapper!.unmount()
      wrapper = null
      document.body.innerHTML = ''
    }
    expect(en.cleanup.gc.orphans.confirm.undigested.off).toContain('off')
  })

  it('says when the sessions ran while capture was off', async () => {
    const dialog = await open([item('a', refused('before-on'))])
    expect(dialog.textContent).toContain(
      en.cleanup.gc.orphans.confirm.undigested.beforeOn.replace('{n}', '2')
    )
    expect(dialog.textContent).not.toContain(en.cleanup.gc.orphans.confirm.undigested.retry)
  })

  it('keeps the retry line while some session can still be digested', async () => {
    const dialog = await open([
      item('a', refused('off')),
      item('b', { digest: { done: 0, total: 1, home: '/ws/org/proj' } })
    ])
    expect(dialog.textContent).toContain(en.cleanup.gc.orphans.confirm.undigested.retry)
  })

  it('marks the row', () => {
    setActivePinia(createPinia())
    wrapper = mount(CleanupOtherItems, {
      props: { transcripts: [item('a', refused('off'))] },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    expect(wrapper.get('[data-testid="orphan-digest"]').text()).toBe(
      en.cleanup.gc.orphans.digest.off.replace('{n}', '2')
    )
  })
})
