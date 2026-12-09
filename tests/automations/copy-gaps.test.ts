// @vitest-environment jsdom
/**
 * Automations P4 S-8 (leader note 2) — three sentences the earlier slices left without a key:
 *
 * - the Needs you source line's `{ago}` read "· 21m": it is now `automations.ago`, "21m ago";
 * - an action the takeover asked main for and main refused said nothing: it now shows the
 *   "Not saved." strip with main's reason and a Dismiss button (design.md "Read-only and refused
 *   saves": a save never fails in silence);
 * - the 14-day bars' label read "1 failures": it is now pipe plurals, never joined strings.
 *
 * Each key is in both locale files, in PRD §7.15 as a phase 4 row, and named in design.md.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import { i18n } from '../../src/renderer/src/i18n'
import en from '../../src/renderer/src/i18n/en.json'
import ptBR from '../../src/renderer/src/i18n/pt-BR.json'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import {
  dayBarsLabel,
  refusalText,
  sinceAgo,
  type Translate
} from '../../src/renderer/src/lib/automations-view'
import type { AutomationView, NeedsRow } from '../../src/preload'

const ROOT = join(__dirname, '..', '..')
const NOW = Date.UTC(2026, 11, 9, 12, 0)
const MINUTE = 60_000

function fortnight(useful: number, failed: number): AutomationView['days'] {
  return Array.from({ length: 14 }, (_, i) => ({
    date: `2026-11-${String(26 + i).padStart(2, '0')}`,
    useful: i === 13 ? useful : 0,
    nothing: 0,
    failed: i === 13 ? failed : 0,
    skipped: 0,
    unknown: 0
  }))
}

function auto(id: string): AutomationView {
  const folders = ['/work/api-gateway']
  return {
    id,
    name: id,
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'Check the build.' },
    folders,
    mode: 'observe',
    model: 'sonnet',
    effort: 'high',
    timeoutSeconds: 1200,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'failure',
    perFolder: Object.fromEntries(folders.map((f) => [f, { failureStreak: 0, seenKeys: [] }])),
    projects: folders.map((folder) => ({ folder, running: false, usefulThisWeek: 0 })),
    days: fortnight(0, 0),
    usefulThisWeek: 0
  } as unknown as AutomationView
}

function failuresRow(since: number): NeedsRow {
  return {
    id: 'failures:nightly-check',
    kind: 'failures',
    tone: 'red',
    since,
    subjects: [
      { automationId: 'nightly-check', name: 'nightly-check', folder: '/work/api-gateway' }
    ],
    actions: ['open', 'tryAgain'],
    text: {
      key: 'automations.needs.failures',
      params: { name: 'nightly-check', project: 'api-gateway' }
    },
    ask: 'nightly-check failed 3 times in api-gateway'
  } as unknown as NeedsRow
}

const REMOTE_ERROR =
  "Error invoking remote method 'automations:setEnabled': Error: AUTOMATIONS_READ_ONLY: automations.json was written by a newer Harnu."

function stubApi(over: Record<string, unknown> = {}, needs: NeedsRow[] = []): void {
  const api: Record<string, unknown> = {
    automationsList: vi.fn(async () => ({ items: [auto('nightly-check')] })),
    automationsNeeds: vi.fn(async () => needs),
    automationsRuns: vi.fn(async () => []),
    automationsProjectRuns: vi.fn(async () => []),
    onAutomationsChanged: vi.fn(() => () => {}),
    onAutomationsNeedsChanged: vi.fn(() => () => {}),
    ...over
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(target, key: string) {
      return key in target ? target[key] : () => () => {}
    }
  })
}

const mounted: VueWrapper[] = []

async function open(): Promise<VueWrapper> {
  const w = mount(AutomationsView, { global: { plugins: [i18n] } })
  mounted.push(w)
  for (let i = 0; i < 4; i++) await flushPromises()
  return w
}

const body = (): DOMWrapper<Element> => new DOMWrapper(document.body)
const t = i18n.global.t as unknown as Translate

function lookup(dict: unknown, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dict)
}

beforeEach(() => {
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  localStorage.clear()
  setActivePinia(createPinia())
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount()
  vi.useRealTimers()
  i18n.global.locale.value = 'en'
})

describe('{n} ago', () => {
  it('says how long ago, through its own key', () => {
    expect(sinceAgo(NOW - 21 * MINUTE, NOW, t)).toBe('21m ago')
    expect(sinceAgo(NOW - 5 * 60 * MINUTE, NOW, t)).toBe('5h ago')
    i18n.global.locale.value = 'pt-BR'
    expect(sinceAgo(NOW - 21 * MINUTE, NOW, t)).toBe('há 21m')
  })

  it('reads "· 21m ago" on a Needs you source line', async () => {
    stubApi({}, [failuresRow(NOW - 21 * MINUTE)])
    const w = await open()
    const source = w.get('[data-dsqa-part="needs-source"]').text()
    expect(source).toBe('Automation in 1 project · 21m ago')
  })
})

describe('the 14-day bars label', () => {
  it('uses the singular and the plural of each count', () => {
    expect(dayBarsLabel(fortnight(1, 1), t)).toBe('Last 14 days: 1 useful run, 1 failure')
    expect(dayBarsLabel(fortnight(11, 1), t)).toBe('Last 14 days: 11 useful runs, 1 failure')
    expect(dayBarsLabel(fortnight(1, 3), t)).toBe('Last 14 days: 1 useful run, 3 failures')
    expect(dayBarsLabel(fortnight(0, 0), t)).toBe('Last 14 days: 0 useful runs, 0 failures')
  })

  it('does the same in pt-BR', () => {
    i18n.global.locale.value = 'pt-BR'
    const one = dayBarsLabel(fortnight(1, 1), t)
    const many = dayBarsLabel(fortnight(2, 3), t)
    expect(one).toMatch(/\b1 execução útil\b/)
    expect(one).toMatch(/\b1 falha\b/)
    expect(many).toMatch(/\b2 execuções úteis\b/)
    expect(many).toMatch(/\b3 falhas\b/)
  })
})

describe('Not saved.', () => {
  it('reads main’s reason without the IPC wrapper', () => {
    expect(refusalText(new Error(REMOTE_ERROR))).toBe(
      'AUTOMATIONS_READ_ONLY: automations.json was written by a newer Harnu.'
    )
    expect(refusalText('FOLDER_GONE')).toBe('FOLDER_GONE')
  })

  it('shows the strip with the reason when main refuses the switch, and Dismiss clears it', async () => {
    stubApi({
      automationsSetEnabled: vi.fn(async () => {
        throw new Error(REMOTE_ERROR)
      })
    })
    const w = await open()
    expect(w.find('[data-dsqa-part="refused-strip"]').exists()).toBe(false)
    useAutomationsStore().open('automation', 'nightly-check')
    await flushPromises()
    await body().get('#takeover-shell-actions [role="switch"]').trigger('click')
    for (let i = 0; i < 3; i++) await flushPromises()
    const strip = w.get('[data-dsqa-part="refused-strip"]')
    expect(strip.attributes('role')).toBe('alert')
    expect(strip.text()).toContain('Not saved.')
    expect(strip.text()).toContain('AUTOMATIONS_READ_ONLY: automations.json was written')
    expect(strip.text()).not.toContain('Error invoking remote method')
    await strip.get('[data-action="dismiss-refused"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-dsqa-part="refused-strip"]').exists()).toBe(false)
  })

  it('shows the strip when main answers a Needs you button with a refusal', async () => {
    stubApi({ automationsNeedsAct: vi.fn(async () => ({ ok: false, error: 'ROW_GONE' })) }, [
      failuresRow(NOW - 21 * MINUTE)
    ])
    const w = await open()
    await w.get('[data-dsqa-part="needs-row"] [data-action="tryAgain"]').trigger('click')
    for (let i = 0; i < 3; i++) await flushPromises()
    const strip = w.get('[data-dsqa-part="refused-strip"]')
    expect(strip.text()).toContain('Not saved.')
    expect(strip.text()).toContain('ROW_GONE')
  })

  it('shows the strip when Run now is refused', async () => {
    stubApi({
      automationsRunNow: vi.fn(async () => {
        throw new Error("Error invoking remote method 'automations:runNow': Error: NOT_FOUND")
      })
    })
    const w = await open()
    useAutomationsStore().open('automation', 'nightly-check')
    await flushPromises()
    await body().get('#takeover-shell-actions [data-action="run-now"]').trigger('click')
    for (let i = 0; i < 3; i++) await flushPromises()
    expect(w.get('[data-dsqa-part="refused-strip"]').text()).toContain('NOT_FOUND')
  })
})

describe('the keys', () => {
  const KEYS = {
    'automations.ago': '{n} ago',
    'automations.notSaved': 'Not saved.',
    'automations.dismiss': 'Dismiss',
    'automations.bars.label': 'Last 14 days: {n} useful runs, {f} failures',
    'automations.bars.labelOneFailure': 'Last 14 days: {n} useful runs, 1 failure'
  }
  const lastBranch = (s: string): string => s.split(' | ').at(-1)!.trim()

  it('are in both locale files, with the same placeholders', () => {
    for (const [key, english] of Object.entries(KEYS)) {
      const enValue = lookup(en, key)
      expect(typeof enValue, `en.json ${key}`).toBe('string')
      expect(lastBranch(enValue as string), `en.json ${key}`).toBe(english)
      const ptValue = lookup(ptBR, key)
      expect(typeof ptValue, `pt-BR.json ${key}`).toBe('string')
      const marks = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
      expect(marks(ptValue as string), `pt-BR.json ${key}`).toEqual(marks(enValue as string))
    }
  })

  it('are phase 4 rows of PRD §7.15 and named in design.md', () => {
    const prd = readFileSync(join(ROOT, 'docs/prds/automations.md'), 'utf8')
    const design = readFileSync(join(ROOT, 'design.md'), 'utf8')
    for (const [key, english] of Object.entries(KEYS)) {
      const row = prd.split('\n').find((l) => l.startsWith(`| \`${key}\` `))
      expect(row, `PRD §7.15 row for ${key}`).toBeDefined()
      const cells = row!.split('|').map((c) => c.trim())
      expect(cells[2], `PRD §7.15 ${key}`).toBe(english)
      expect(cells[4], `PRD §7.15 ${key} phase`).toBe('4')
      expect(
        design.includes(`\`${key.replace(/^automations\./, '')}\``) ||
          design.includes(`\`${key}\``),
        `design.md names ${key}`
      ).toBe(true)
    }
  })
})
