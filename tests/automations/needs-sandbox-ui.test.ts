// @vitest-environment jsdom
/**
 * Automations P8: a routine that is paused because bubblewrap is there and the sandbox does not start.
 * Its Needs you row says so in both locales, and points Ubuntu to the user guide. That main sends this
 * key is in `tests/bots/bot-sessions.test.ts`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsNeedsYou from '../../src/renderer/src/components/AutomationsNeedsYou.vue'
import { i18n } from '../../src/renderer/src/i18n'
import en from '../../src/renderer/src/i18n/en.json'
import ptBR from '../../src/renderer/src/i18n/pt-BR.json'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import type { NeedsRow } from '../../src/preload'

const ROW: NeedsRow = {
  id: 'no-sandbox:a',
  kind: 'no-sandbox',
  tone: 'red',
  since: 0,
  subjects: [],
  actions: ['tryAgain'],
  text: { key: 'automations.bot.noSandbox', params: { routine: 'Review', bot: 'Rex' } },
  ask: '',
  note: { key: 'automations.bot.cannotStart', params: {} }
}

/** What each locale file says, and in English the words themselves. */
const said = (locale: 'en' | 'pt-BR'): { question: string; why: string; button: string } => {
  const { bot, needs } = { en, 'pt-BR': ptBR }[locale].automations
  const question = bot.noSandbox.replace('{routine}', 'Review').replace('{bot}', 'Rex')
  return { question, why: bot.cannotStart, button: needs.tryAgain }
}

let w: VueWrapper | undefined
beforeEach(() => setActivePinia(createPinia()))
afterEach(() => {
  w?.unmount()
  i18n.global.locale.value = 'en'
})

describe('the pause for a sandbox that does not start', () => {
  it.each(['en', 'pt-BR'] as const)('says why, and where to read, in %s', (locale) => {
    i18n.global.locale.value = locale
    useAutomationsStore().needs = [ROW]
    w = mount(AutomationsNeedsYou, { global: { plugins: [i18n] } })
    const { question, why: reason, button } = said(locale)
    const row = w.get('[data-row-id="no-sandbox:a"]')
    const why = row.get('[data-dsqa-part="needs-source"]')
    expect(row.get('[data-dsqa-part="needs-question"]').text()).toBe(question)
    expect(why.text()).toBe(reason)
    // The line is cut where the window is narrow; the tooltip has it whole.
    expect(why.attributes('title')).toBe(reason)
    expect(row.findAll('button').map((b) => b.text())).toEqual([button])
  })

  it('says what fails in English, and something else in Portuguese that names the same section', () => {
    const why = said('en').why
    expect(why).toBe(
      'bubblewrap is installed, but this system does not let the sandbox start. On Ubuntu, see "Bots on Ubuntu" in the Harnu user guide.'
    )
    expect(said('pt-BR').why).not.toBe(why)
    expect(said('pt-BR').why).toMatch(/bubblewrap.*sandbox.*Ubuntu.*"Bots on Ubuntu"/)
  })

  it('names a section the user guide has', () => {
    const guide = readFileSync(join(__dirname, '../../docs/user/automations.md'), 'utf8')
    expect(guide).toContain('\n### Bots on Ubuntu\n')
  })
})

describe('no curl for the hooks of a bot', () => {
  it.each(['en', 'pt-BR'] as const)(
    'says what is missing and how to install it, in %s',
    (locale) => {
      i18n.global.locale.value = locale
      const command = 'sudo apt-get install curl'
      useAutomationsStore().needs = [
        {
          ...ROW,
          id: 'no-curl',
          kind: 'no-curl',
          tone: 'amber',
          actions: ['copyCommand', 'tryAgain'],
          text: { key: 'automations.needs.noCurl', params: {} },
          note: { key: 'automations.bot.noSandboxLinux', params: { command } }
        }
      ]
      w = mount(AutomationsNeedsYou, { global: { plugins: [i18n] } })
      const { bot, needs } = { en, 'pt-BR': ptBR }[locale].automations
      const row = w.get('[data-row-id="no-curl"]')
      expect(needs.noCurl).toMatch(/bots.*curl/)
      expect(row.get('[data-dsqa-part="needs-question"]').text()).toBe(needs.noCurl)
      expect(row.get('[data-dsqa-part="needs-source"]').text()).toBe(
        bot.noSandboxLinux.replace('{command}', command)
      )
      expect(row.findAll('button').map((b) => b.text())).toEqual([
        needs.copyCommand,
        needs.tryAgain
      ])
    }
  )

  it('is one of the parts the user guide asks for on Linux', () => {
    const guide = readFileSync(join(__dirname, '../../docs/user/automations.md'), 'utf8')
    const needed = /\n### What bots need on Linux\n([\s\S]*?)\n### /.exec(guide)?.[1] ?? ''
    for (const part of ['bubblewrap', 'socat', 'curl']) expect(needed).toContain(`\`${part}\``)
  })
})
