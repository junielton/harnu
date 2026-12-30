/**
 * The Portuguese words of the Memory chapter that a mirror of the English table cannot check: the
 * tab names and the one pair of verbs for switching something on or off.
 */
import { describe, expect, it } from 'vitest'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'

const pane = ptBR.memoryPane
const menu = ptBR.folderMenu

describe('the Memory chapter in Portuguese', () => {
  it('names the five tabs', () => {
    const { hot, decisions, timeline, graph, review } = pane.tab
    expect([hot, decisions, timeline, graph, review]).toEqual([
      'agora',
      'decisões',
      'sessões',
      'grafo',
      'revisão'
    ])
  })

  it('switches on with one verb and off with its pair, everywhere in the chapter', () => {
    expect(pane.turnOn).toBe('Ligar')
    expect(pane.review.turnOn).toBe('Ligar…')
    expect(pane.review.turnOff).toBe('Desligar')
    expect(menu.memoryConsolidationConfirm).toBe('Ligar')
    expect(menu.memoryConsolidationOn).toMatch(/^Ligar /)
    expect(menu.memoryConsolidationTitle).toMatch(/^Ligar /)
    expect(menu.memoryConsolidationOff).toMatch(/^Desligar /)
    expect(menu.memoryConsolidationDisclosure).toContain('clique em Desligar')

    const chapter = JSON.stringify([
      pane,
      ptBR.memoryLocation.capture,
      Object.entries(menu).filter(([key]) => key.startsWith('memory'))
    ])
    // The verb, not the adjective: "ativas" also means "active" in the import's counts.
    expect(chapter.match(/\b(ativar|ativad[oa]|desativ\w*)/gi)).toBeNull()
  })

  it('says "restaurada" for what a restore brings back', () => {
    expect(pane.backup.restored).toContain('restaurada')
    expect(pane.history.restoredAll).toContain('restaurada')
  })

  it('tells a page that waits for every project where it will go', () => {
    expect(pane.review.everyProject).toContain('vai para {page}')
  })
})
