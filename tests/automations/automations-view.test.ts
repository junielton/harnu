// @vitest-environment jsdom
/**
 * Automations P4 S-4 — the main screen of the Automations takeover (spec
 * `docs/specs/2026-12-08-automations-p4-screen/spec.md`, design.md §6 "Automations (takeover)").
 *
 * `sections` is AC-9: Needs you (when it has rows) then Automations, nothing for Workers, Bots or
 * Ideas, the header summary, and the read-only strip. `grouping` is AC-10: By project (default) and
 * By subject, the choice kept across a restart, the right slot, off rows last, long names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationGroup from '../../src/renderer/src/components/AutomationGroup.vue'
import AutomationRow from '../../src/renderer/src/components/AutomationRow.vue'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import DayBars from '../../src/renderer/src/components/ui/DayBars.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { GROUPING_KEY, useAutomationsStore } from '../../src/renderer/src/stores/automations'
import {
  describeRule,
  groupAutomations,
  headerSummary,
  rightSlot,
  type Translate
} from '../../src/renderer/src/lib/automations-view'
import type { AutomationView, NeedsRow } from '../../src/preload'
import type { CapabilityManifest, ClientInfo } from '../../src/shared/agent-adapter'
import { useClientsStore } from '../../src/renderer/src/stores/clients'
import { ALL_OFF_MANIFEST } from '../../src/shared/capability-gates'

const NOW = Date.UTC(2026, 11, 9, 12, 0)
const HOUR = 3_600_000

function days(useful: number[] = []): AutomationView['days'] {
  return Array.from({ length: 14 }, (_, i) => ({
    date: `2026-11-${String(26 + i).padStart(2, '0')}`,
    useful: useful[i] ?? 0,
    nothing: 0,
    failed: 0,
    skipped: 0,
    unknown: 0
  }))
}

function auto(over: Partial<AutomationView> & { id: string }): AutomationView {
  const folders = over.folders ?? ['/work/api-gateway']
  return {
    name: over.id,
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
    days: days(),
    usefulThisWeek: 0,
    ...over
  } as AutomationView
}

function needsRow(id: string, tone: 'red' | 'amber' = 'red'): NeedsRow {
  return {
    id,
    kind: tone === 'red' ? 'failures' : 'folder-gone',
    tone,
    since: NOW - HOUR,
    subjects: [],
    actions: [],
    text: { key: 'automations.needs.folderGone', params: { project: id } },
    ask: `${id} was not found`
  } as unknown as NeedsRow
}

interface World {
  items: AutomationView[]
  needs: NeedsRow[]
  readOnly?: string
}

function stubApi(world: World) {
  const api = {
    automationsList: vi.fn(async () => ({
      items: world.items,
      ...(world.readOnly ? { readOnly: world.readOnly } : {})
    })),
    automationsNeeds: vi.fn(async () => world.needs),
    automationsRuns: vi.fn(async () => []),
    onAutomationsChanged: vi.fn(() => () => {}),
    onAutomationsNeedsChanged: vi.fn(() => () => {})
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(target: Record<string, unknown>, key: string) {
      return key in target ? target[key] : () => () => {}
    }
  })
  return api
}

const mounted: VueWrapper[] = []

async function open(world: World): Promise<VueWrapper> {
  stubApi(world)
  const w = mount(AutomationsView, { global: { plugins: [i18n] } })
  mounted.push(w)
  for (let i = 0; i < 4; i++) await flushPromises()
  return w
}

const actions = (): DOMWrapper<Element> =>
  new DOMWrapper(document.body).get('#takeover-shell-actions')
const t = i18n.global.t as unknown as Translate

beforeEach(() => {
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  localStorage.clear()
  setActivePinia(createPinia())
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount()
  vi.useRealTimers()
})

describe('sections', () => {
  it('shows Needs you, then Automations, and nothing for Workers, Bots or Ideas', async () => {
    const w = await open({
      items: [auto({ id: 'pr-review' })],
      needs: [needsRow('a'), needsRow('b')]
    })
    const sections = w.findAll('[data-dsqa-part=section]')
    expect(sections.map((s) => s.attributes('aria-label'))).toEqual(['Needs you', 'Automations'])
    // No header, no empty slot: the body holds exactly these two sections.
    const body = w.get('[data-dsqa-part=body]')
    expect(body.element.children).toHaveLength(2)
    expect(body.text()).not.toMatch(/Workers|Bots|Ideas/)
    expect(w.findAll('[data-dsqa-part=needs-row]')).toHaveLength(2)
  })

  it('leaves Needs you out when it has no row', async () => {
    const w = await open({ items: [auto({ id: 'pr-review' })], needs: [] })
    const sections = w.findAll('[data-dsqa-part=section]')
    expect(sections.map((s) => s.attributes('aria-label'))).toEqual(['Automations'])
  })

  it('reads "{n} running · {m} need you", leaves a zero part out, and says All quiet', () => {
    const running = auto({
      id: 'r',
      projects: [{ folder: '/work/api-gateway', running: true, usefulThisWeek: 0 }]
    })
    const idle = auto({ id: 'i' })
    expect(headerSummary([running, idle], 2, t)).toBe('1 running · 2 need you')
    expect(headerSummary([idle], 2, t)).toBe('2 need you')
    expect(headerSummary([idle], 1, t)).toBe('1 needs you')
    expect(headerSummary([running], 0, t)).toBe('1 running')
    expect(headerSummary([idle], 0, t)).toBe('All quiet')
    expect(headerSummary([], 0, t)).toBe('')
  })

  it('draws the summary in the header', async () => {
    await open({
      items: [
        auto({
          id: 'r',
          projects: [{ folder: '/work/api-gateway', running: true, usefulThisWeek: 0 }]
        })
      ],
      needs: [needsRow('a'), needsRow('b')]
    })
    expect(actions().get('[data-dsqa-part=header-summary]').text()).toBe('1 running · 2 need you')
  })

  it('says All quiet when nothing runs and nothing needs you', async () => {
    await open({ items: [auto({ id: 'pr-review' })], needs: [] })
    expect(actions().get('[data-dsqa-part=header-summary]').text()).toBe('All quiet')
  })

  it('with a read-only store shows the strip and disables every write control', async () => {
    const w = await open({
      items: [auto({ id: 'pr-review' })],
      needs: [],
      readOnly: 'automations.json was written by a newer Harnu.'
    })
    const strip = w.get('[data-dsqa-part=read-only-strip]')
    expect(strip.text()).toContain('Automations are read-only.')
    expect(strip.text()).toContain('automations.json was written by a newer Harnu.')
    const newButton = actions().get('[data-dsqa-part=new-button]')
    expect(newButton.attributes('disabled')).toBeDefined()
    expect(newButton.attributes('title')).toBe('Automations are read-only.')
    // Grouping changes the view, not an automation: it stays usable.
    expect(w.get('[data-group=subject]').attributes('disabled')).toBeUndefined()
  })

  it('disables Create an automation on a read-only first-use screen', async () => {
    const w = await open({ items: [], needs: [], readOnly: 'unknown version' })
    const create = w.get('[data-dsqa-part=first-use-card] [data-action=create]')
    expect(create.attributes('disabled')).toBeDefined()
    expect(create.attributes('title')).toBe('Automations are read-only.')
  })
})

describe('grouping', () => {
  const four = ['/work/web-api', '/work/api-gateway', '/work/portal', '/work/example-web']

  it('groups By project by default, alphabetically, one card per project', async () => {
    const w = await open({
      items: [auto({ id: 'deps', name: 'Dependency check', folders: four })],
      needs: []
    })
    const pressed = w.get('[data-dsqa-part=group-toggle] [aria-pressed=true]')
    expect(pressed.attributes('data-group')).toBe('project')
    const cards = w.findAll('[data-dsqa-part=card][data-group-kind=project]')
    expect(cards.map((c) => c.attributes('aria-label'))).toEqual([
      'api-gateway',
      'example-web',
      'portal',
      'web-api'
    ])
    // An automation in 4 projects shows in 4 cards.
    expect(w.findAll('[data-dsqa-part=automation-row][data-automation-id=deps]')).toHaveLength(4)
    expect(w.findAll('[data-dsqa-part=project-header]')).toHaveLength(4)
  })

  it('groups By subject with each subject colour and icon', async () => {
    const w = await open({
      items: [
        auto({ id: 'a', subject: 'prs' }),
        auto({ id: 'b', subject: 'alerts' }),
        auto({ id: 'c', subject: 'prs' })
      ],
      needs: []
    })
    await w.get('[data-dsqa-part=group-toggle] [data-group=subject]').trigger('click')
    const cards = w.findAll('[data-dsqa-part=card][data-group-kind=subject]')
    expect(cards.map((c) => c.attributes('data-subject'))).toEqual(['prs', 'alerts'])
    expect(cards.map((c) => c.attributes('aria-label'))).toEqual(['Pull requests', 'Alerts'])
    expect(cards[0].classes()).toContain('fh-blue')
    expect(cards[1].classes()).toContain('fh-yellow')
    expect(
      cards[0].find('[data-dsqa-part=group-header] [data-dsqa-part=subject-icon]').exists()
    ).toBe(true)
    expect(cards[0].findAll('[data-dsqa-part=automation-row]')).toHaveLength(2)
  })

  // AC-12: a component per row slows the open, but by too little for the ratio in
  // tests/perf/automations-open.perf.ts to see it (1.52 to 1.78 on Linux, limit 1.9).
  it.each(['project', 'subject'] as const)(
    'draws all the rows of a card with one component, By %s',
    async (grouping) => {
      const w = await open({
        items: [
          auto({ id: 'a', subject: 'prs', folders: four }),
          auto({ id: 'b', subject: 'prs', folders: four }),
          auto({ id: 'c', subject: 'alerts', folders: four })
        ],
        needs: []
      })
      await w.get(`[data-group=${grouping}]`).trigger('click')
      const cards = w.findAll(`[data-dsqa-part=card][data-group-kind=${grouping}]`)
      const rows = w.findAll('[data-dsqa-part=automation-row]')
      expect(cards.length).toBeGreaterThan(1)
      expect(rows.length).toBeGreaterThan(cards.length)
      const perCard = w
        .findAllComponents(AutomationGroup)
        .map((card) => card.findAllComponents(AutomationRow).length)
      expect(perCard).toEqual(cards.map(() => 1))
      expect(w.findAllComponents(AutomationRow)).toHaveLength(cards.length)
      expect(w.findAllComponents(DayBars)).toHaveLength(0)
      expect(rows.map((r) => r.findAll('[data-dsqa-part=day-bars]').length)).toEqual(
        rows.map(() => 1)
      )
    }
  )

  it('keeps the choice across a restart', async () => {
    const w = await open({ items: [auto({ id: 'a' })], needs: [] })
    await w.get('[data-group=subject]').trigger('click')
    expect(localStorage.getItem(GROUPING_KEY)).toBe('subject')
    // A restart: a new store reads the choice back.
    setActivePinia(createPinia())
    expect(useAutomationsStore().grouping).toBe('subject')
  })

  it('is one Tab stop, on the chosen option', async () => {
    const w = await open({ items: [auto({ id: 'a' })], needs: [] })
    const project = w.get('[data-group=project]')
    const subject = w.get('[data-group=subject]')
    expect(project.attributes('tabindex')).toBe('0')
    expect(subject.attributes('tabindex')).toBe('-1')
    expect(w.get('[data-dsqa-part=group-toggle]').attributes('role')).toBe('group')
    expect(w.get('[data-dsqa-part=group-toggle]').attributes('aria-label')).toBe(
      'Group automations'
    )
  })

  it('shows time since the last useful run, or Running, Paused, Off', () => {
    const f = '/work/api-gateway'
    expect(rightSlot(auto({ id: 'a', lastUsefulAt: NOW - 3 * HOUR }), f, NOW)).toEqual({
      kind: 'ago',
      text: '3h'
    })
    expect(rightSlot(auto({ id: 'a', lastUsefulAt: NOW - 4 * 24 * HOUR }), f, NOW)).toEqual({
      kind: 'ago',
      text: '4d'
    })
    expect(rightSlot(auto({ id: 'a' }), f, NOW)).toEqual({ kind: 'none' })
    expect(
      rightSlot(
        auto({ id: 'a', projects: [{ folder: f, running: true, usefulThisWeek: 0 }] }),
        f,
        NOW
      )
    ).toEqual({ kind: 'running' })
    const paused = auto({
      id: 'a',
      perFolder: {
        [f]: { failureStreak: 3, seenKeys: [], paused: { why: 'failures', since: NOW } }
      } as AutomationView['perFolder']
    })
    expect(rightSlot(paused, f, NOW)).toEqual({ kind: 'paused' })
    expect(rightSlot(auto({ id: 'a', enabled: false }), f, NOW)).toEqual({ kind: 'off' })
  })

  it('draws the right slot word in its colour', async () => {
    const f = '/work/api-gateway'
    const w = await open({
      items: [
        auto({ id: 'run', projects: [{ folder: f, running: true, usefulThisWeek: 0 }] }),
        auto({
          id: 'pause',
          perFolder: {
            [f]: { failureStreak: 3, seenKeys: [], paused: { why: 'failures', since: NOW } }
          } as AutomationView['perFolder']
        }),
        auto({ id: 'off', enabled: false }),
        auto({ id: 'ago', lastUsefulAt: NOW - 3 * HOUR })
      ],
      needs: []
    })
    const slot = (id: string) => w.get(`[data-automation-id=${id}] [data-dsqa-part=right-slot]`)
    expect(slot('run').text()).toBe('Running')
    expect(slot('run').attributes('data-tone')).toBe('green')
    expect(slot('pause').text()).toBe('Paused')
    expect(slot('pause').attributes('data-tone')).toBe('red')
    expect(slot('off').text()).toBe('Off')
    expect(slot('ago').text()).toBe('3h')
  })

  it('puts off rows last at 55%, everything except the word', async () => {
    const w = await open({
      items: [
        auto({ id: 'aaa-off', name: 'A off one', enabled: false }),
        auto({ id: 'zzz', name: 'Z on one' })
      ],
      needs: []
    })
    const rows = w.findAll('[data-dsqa-part=automation-row]')
    expect(rows.map((r) => r.attributes('data-automation-id'))).toEqual(['zzz', 'aaa-off'])
    const off = rows[1]
    expect(off.attributes('data-off')).toBeDefined()
    const faded = off.findAll('.opacity-55')
    expect(faded.length).toBe(3)
    expect(off.get('[data-dsqa-part=right-slot]').classes()).not.toContain('opacity-55')
    expect(rows[0].findAll('.opacity-55')).toHaveLength(0)
  })

  it('keeps a long name on one line with the full name in its tooltip', async () => {
    const long = 'Check every open pull request for a reviewer who has not answered in two days'
    const w = await open({ items: [auto({ id: 'long', name: long })], needs: [] })
    const name = w.get('[data-dsqa-part=automation-name]')
    expect(name.classes()).toContain('truncate')
    expect(name.attributes('title')).toBe(long)
  })

  it('orders a project group By subject and By project from the same data', () => {
    const list = [
      auto({ id: 'b', name: 'Beta', folders: ['/w/zeta', '/w/alpha'] }),
      auto({ id: 'a', name: 'Alpha', folders: ['/w/alpha'] })
    ]
    const name = (f: string) => f.split('/').pop() ?? f
    const byProject = groupAutomations(list, 'project', name, NOW)
    expect(byProject.map((g) => g.name)).toEqual(['alpha', 'zeta'])
    expect(byProject[0].rows.map((r) => r.automation.id)).toEqual(['a', 'b'])
    const bySubject = groupAutomations(list, 'subject', name, NOW)
    expect(bySubject.map((g) => g.subject)).toEqual(['upkeep'])
  })
})

describe('Runs on names another client (T545 D6)', () => {
  const runsOn = (client: string | null, locale = 'en'): string => {
    const before = i18n.global.locale.value
    i18n.global.locale.value = locale as typeof before
    try {
      const a = auto({ id: 'x', model: 'auto', effort: 'high', timeoutSeconds: 300 })
      return describeRule(a, t, client).find((l) => l.key === 'runsOn')!.text
    } finally {
      i18n.global.locale.value = before
    }
  }

  it('says the client instead of an effort its runs ignore', () => {
    expect(runsOn('Copilot CLI')).toBe('auto on Copilot CLI, up to 5 minutes')
    expect(runsOn('Copilot CLI', 'pt-BR')).toBe('auto no Copilot CLI, até 5 minutos')
  })

  it('is unchanged on the default client', () => {
    expect(runsOn(null)).toBe('auto, high effort, up to 5 minutes')
  })
})

describe('a client no automation can run on (T545 F9)', () => {
  const client = (
    provider: string,
    displayName: string,
    manifest: Partial<CapabilityManifest> | null,
    enabled = true
  ): ClientInfo =>
    ({
      provider,
      displayName,
      enabled,
      manifest: manifest && { ...ALL_OFF_MANIFEST, provider, ...manifest }
    }) as unknown as ClientInfo
  const EXACT = {
    headless: true,
    toolRestriction: 'allowlist',
    toolRestrictionExact: true
  } as const
  const SANDBOX = { headless: true, toolRestriction: 'sandbox' } as const
  const claude = client('claude', 'Claude Code', EXACT)
  const codex = client('codex', 'Codex CLI', SANDBOX)
  const items = [auto({ id: 'pr-review' })]
  const WHY =
    'Codex CLI can’t run automations. It has no exact list of read-only tools, and automations that make changes run on Claude Code only.'

  async function lines(infos: ClientInfo[], world: World = { items, needs: [] }) {
    useClientsStore().infos = infos
    const w = await open(world)
    return w.findAll('[data-dsqa-part=client-note]').map((n) => n.text())
  }

  it('says why Codex is not offered while Codex is on', async () => {
    expect(await lines([claude, codex])).toEqual([WHY])
  })

  it('says it on the first-use screen too', async () => {
    expect(await lines([claude, codex], { items: [], needs: [] })).toEqual([WHY])
  })

  it('says it in Portuguese', async () => {
    i18n.global.locale.value = 'pt-BR'
    try {
      const [line] = await lines([claude, codex])
      expect(line).toBe(t('automations.clientNote', { client: 'Codex CLI' }))
      expect(line).not.toBe(WHY)
    } finally {
      i18n.global.locale.value = 'en'
    }
  })

  it.each([
    ['Codex is off', [claude, client('codex', 'Codex CLI', SANDBOX, false)]],
    ['Codex was not checked yet', [claude, client('codex', 'Codex CLI', null)]],
    ['only Claude Code is on', [claude]],
    ['Copilot is on', [claude, client('copilot', 'Copilot CLI', EXACT)]],
    [
      'Copilot could not be checked',
      [claude, client('copilot', 'Copilot CLI', { ...EXACT, toolRestrictionExact: false })]
    ],
    ['Antigravity is on', [claude, client('antigravity', 'Antigravity', { headless: false })]]
  ])('says nothing when %s', async (_, infos) => {
    expect(await lines(infos)).toEqual([])
  })
})
