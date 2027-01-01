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

  it('both locales hold the notice of a session that opened Read only (T545 F8)', () => {
    for (const locale of [en, ptBR]) {
      expect(locale.clients.notice.openedReadOnlyTitle).toContain('{client}')
      expect(locale.clients.notice.openedReadOnlyDescription).toContain('/permissions')
      expect(locale.clients.notice.notesUnreadableDescription).toContain('/permissions')
      expect(locale.clients.notice.fullAccessTakenTitle).toContain('{client}')
      expect(locale.clients.notice.fullAccessTakenDescription).toContain('/permissions')
      expect(locale.clients.notice.notNotedTitle).toContain('{client}')
      expect(locale.clients.notice.notNotedDescription).toMatch(/Harnu/)
    }
  })

  it('a new session that started unguarded has its notice in both locales (T545 stp-13)', () => {
    const titleKey = 'orchestrator.notice.unguardedTitle'
    expect(noticeI18nOf({ titleKey })).toEqual({ titleKey })
    for (const { orchestrator } of [en, ptBR]) {
      expect(orchestrator.notice.unguardedTitle).toBeTruthy()
      expect(orchestrator.notice.unguardedDescription).toContain('{why}')
      expect(orchestrator.unreadableBody).toContain('{why}')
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

describe('the unreadable-hook copy (verification of E6, finding 1)', () => {
  it.each([
    ['en', en],
    ['pt-BR', ptBR]
  ])('%s says what is always true: nothing about approvals having moved', (_name, messages) => {
    const notice = messages.clients.notice
    expect(notice.unreadableHookTitle).toContain('{version}')
    expect(notice.unreadableHookTitleUnknown).toContain('{client}')
    expect(notice.unreadableHookTitleUnknown).not.toContain('{version}')
    expect(notice.unreadableHookDescription).toContain('{tested}')
    expect(notice.unreadableHookDescription).toContain('{client}')
    expect(notice.unreadableHookDescription).not.toMatch(/approv|aprova|updated|atualizado/i)
  })
})
