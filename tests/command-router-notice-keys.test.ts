/**
 * T545 E6: which translation keys a main-built notice may carry. The scheduler's, and the ones an
 * agent client's adapter sends; anything else is dropped and the plain text shows.
 */
import { describe, expect, it } from 'vitest'
import { noticeI18nOf } from '../src/renderer/src/stores/command-router'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'

describe('noticeI18nOf', () => {
  it('keeps the client notice keys and their params', () => {
    expect(
      noticeI18nOf({
        titleKey: 'clients.notice.unreadableHookTitle',
        descriptionKey: 'clients.notice.unreadableHookDescription',
        params: { client: 'Antigravity CLI', version: '1.6.1' }
      })
    ).toEqual({
      titleKey: 'clients.notice.unreadableHookTitle',
      descriptionKey: 'clients.notice.unreadableHookDescription',
      params: { client: 'Antigravity CLI', version: '1.6.1' }
    })
  })

  it('keeps a scheduler key and drops any other', () => {
    expect(noticeI18nOf({ titleKey: 'scheduler.notice.title' })).toEqual({
      titleKey: 'scheduler.notice.title'
    })
    for (const titleKey of ['clients.other.x', 'clients.notice.a.b', 'app.name']) {
      expect(noticeI18nOf({ titleKey }), titleKey).toBeUndefined()
    }
  })

  it('both locales hold the two client notice strings with their placeholders', () => {
    for (const locale of [en, ptBR]) {
      const notice = (locale.clients as unknown as { notice: Record<string, string> }).notice
      expect(notice.unreadableHookTitle).toContain('{client}')
      expect(notice.unreadableHookTitle).toContain('{version}')
      expect(notice.unreadableHookDescription).toBeTruthy()
    }
  })
})
