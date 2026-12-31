// @vitest-environment jsdom
/**
 * Automations phase 6, S-7 — what the Workers section, the worker detail, the project views and the
 * footer pill draw (AC-26, AC-27, AC-29; design.md §6 "Automations (takeover)" → "Workers section",
 * "Worker card and progress path", "Worker detail"; PRD §7.7, §7.12, §7.16).
 *
 * The view model is pure, so each of the six detail states and each overview state is reached here
 * from a plain worker.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { i18n } from '@renderer/i18n'
import AutomationsView from '../src/renderer/src/components/AutomationsView.vue'
import StatusFooter from '../src/renderer/src/components/StatusFooter.vue'
import { useAutomationsStore } from '../src/renderer/src/stores/automations'
import { FINISH_LINGER_MS, useWorkersStore } from '../src/renderer/src/stores/workers'
import {
  allowedModel,
  cardState,
  dealModel,
  detailState,
  filterWorkers,
  finishedDay,
  finishedSince,
  folderWorkers,
  footerPill,
  footerText,
  happenedDays,
  headerActions,
  headerFit,
  nowLine,
  overviewCards,
  pathPoints,
  projectEvents,
  resultOf,
  stripModel,
  WEEK_MS,
  whyOf,
  whereLine,
  workingCount,
  type Translate
} from '../src/renderer/src/lib/workers-view'
import type { AutomationView, WorkerDetailView, WorkerView } from '../src/preload'

const t = i18n.global.t as unknown as Translate
const NOW = Date.UTC(2026, 11, 24, 12, 0)
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const PORTAL = '/work/portal'

function worker(id: string, extra: Partial<WorkerView> = {}): WorkerView {
  return {
    id,
    goal: `Take ${id} to merge`,
    brief: 'Fix what turns red.',
    folder: PORTAL,
    branch: 'feature/login-form',
    origin: { by: 'operator' },
    finish: { kind: 'pr', repo: 'org/portal', number: 412 },
    wakes: [
      { kind: 'pr', on: 'check-red' },
      { kind: 'pr', on: 'review' }
    ],
    limits: { days: 7, wakes: 10 },
    state: 'asleep',
    wakeCount: 3,
    startedAt: NOW - 3 * DAY,
    pr: { repo: 'org/portal', number: 412 },
    facts: { pr: 'OPEN', checks: 'passing', at: NOW - HOUR },
    sessionId: `session-${id}`,
    queued: 0,
    starting: false,
    talking: false,
    activeAt: NOW - HOUR,
    ...extra
  }
}

const finished = (id: string, at: number, extra: Partial<WorkerView> = {}): WorkerView =>
  worker(id, { state: 'finished', ended: { at, how: 'fact' }, activeAt: at, ...extra })

const events = (list: Array<[number, string, string]>): WorkerDetailView['events'] =>
  list.map(([at, kind, text]) => ({ at, kind, text })) as WorkerDetailView['events']

describe('overview', () => {
  it('orders cards Needs you, Stopped, Working, Asleep, then by latest activity', () => {
    const out = overviewCards(
      [
        worker('old', { activeAt: NOW - 5 * HOUR }),
        worker('new', { activeAt: NOW - MIN }),
        worker('working', { state: 'working' }),
        worker('stopped', { state: 'stopped' }),
        worker('needs', { state: 'needs-you' }),
        finished('done', NOW - HOUR)
      ],
      { now: NOW }
    )
    expect(out.cards.map((w) => w.id)).toEqual(['needs', 'stopped', 'working', 'new', 'old'])
  })

  it('counts a wake on its way as working', () => {
    expect(cardState(worker('a', { starting: true }))).toBe('working')
    expect(cardState(worker('a'))).toBe('asleep')
  })

  it('shows 6 cards and offers the rest', () => {
    const many = Array.from({ length: 8 }, (_, i) => worker(`w${i}`, { activeAt: NOW - i * MIN }))
    const cut = overviewCards(many, { now: NOW })
    expect([cut.cards.length, cut.total, cut.hidden]).toEqual([6, 8, 2])
    expect(overviewCards(many, { now: NOW, showAll: true }).cards).toHaveLength(8)
  })

  it('holds the order while the pointer is over the grid, and puts a new card last', () => {
    const a = worker('a', { activeAt: NOW - HOUR })
    const b = worker('b', { activeAt: NOW - MIN })
    const held = overviewCards([a, b], { now: NOW }).order
    const later = [{ ...a, state: 'needs-you' as const }, b, worker('c', { state: 'stopped' })]
    expect(overviewCards(later, { now: NOW, held }).cards.map((w) => w.id)).toEqual(['b', 'a', 'c'])
    expect(overviewCards(later, { now: NOW }).cards.map((w) => w.id)).toEqual(['a', 'c', 'b'])
  })

  it('lists the jobs finished in the last week, newest first, and keeps a lingering one in the grid', () => {
    const list = [
      finished('older', NOW - 2 * DAY),
      finished('newer', NOW - HOUR),
      finished('ancient', NOW - 8 * DAY)
    ]
    expect(finishedSince(list, NOW - WEEK_MS).map((w) => w.id)).toEqual(['newer', 'older'])
    const lingering = new Set(['newer'])
    expect(finishedSince(list, NOW - WEEK_MS, lingering).map((w) => w.id)).toEqual(['older'])
    expect(overviewCards(list, { now: NOW, lingering }).cards.map((w) => w.id)).toEqual(['newer'])
  })

  it('keeps the card of a job that just finished where it was', () => {
    const working = worker('a', { state: 'working', activeAt: NOW - HOUR })
    const asleep = worker('b', { activeAt: NOW - MIN })
    const done = finished('b', NOW)
    const out = overviewCards([working, done], {
      now: NOW,
      lingering: new Set(['b']),
      before: new Map([['b', asleep]])
    })
    expect(out.cards.map((w) => w.id)).toEqual(['a', 'b'])
    expect(footerText(done, NOW, t)).toBe('3 wakes')
  })

  it('names each result of a finished job', () => {
    const say = (w: WorkerView): [string, boolean] => {
      const r = resultOf(w, t)
      return [r.text, r.done]
    }
    expect(say(finished('a', NOW, { wakeCount: 2 }))).toEqual(['Merged · 2 wakes', true])
    expect(
      say(
        finished('b', NOW, {
          wakeCount: 1,
          finish: { kind: 'checks', repo: 'org/portal', branch: 'main', times: 3 }
        })
      )
    ).toEqual(['Checks passed · 1 wake', true])
    expect(
      say(
        finished('b2', NOW, {
          wakeCount: 1,
          finish: { kind: 'checks', repo: 'org/portal', branch: 'main', times: 3 },
          facts: { pr: 'MERGED' }
        })
      )
    ).toEqual(['Merged · 1 wake', true])
    expect(say(finished('c', NOW, { wakeCount: 4, finish: { kind: 'confirm' } }))).toEqual([
      'You confirmed it · 4 wakes',
      true
    ])
    expect(say(finished('d', NOW, { ended: { at: NOW, how: 'closed-unmerged' } }))).toEqual([
      'Closed, not merged · 3 wakes',
      false
    ])
    expect(say(finished('e', NOW, { ended: { at: NOW, how: 'you' } }))[1]).toBe(false)
  })

  it('writes the now-line of each wait', () => {
    const line = (extra: Partial<WorkerView>): string => nowLine(worker('a', extra), t, NOW).text
    expect(line({ waiting: 'window' })).toBe("Waiting for Harnu's window")
    expect(line({ waiting: 'slot' })).toBe('Waiting for its turn')
    expect(line({ waiting: 'folder' })).toBe('Waiting for another session in this folder')
    expect(line({ waiting: 'blocked' })).toBe(
      'Held: this folder is blocked for agents. It goes on when you unblock it.'
    )
    expect(line({ talking: true })).toBe('Asked another session about its uncommitted changes')
    expect(line({ facts: { pr: 'OPEN', prUnread: true, at: NOW } })).toBe(
      'Waiting to read its pull request'
    )
    expect(line({ starting: true })).toBe('Waking up')
    expect(line({})).toBe(
      'Waiting for the merge. Wakes when a check turns red or someone reviews or comments.'
    )
  })

  it('says a start or a wake failed and when it tries again, not that it waits for the merge', () => {
    const at = new Date(NOW).setHours(23, 5, 0, 0)
    const line = (why: string, when = at): ReturnType<typeof nowLine> =>
      nowLine(worker('a', { retry: { at: when, since: NOW, why } } as never), t, NOW)
    expect(line('start')).toEqual({
      text: 'Could not start it. Tries again at 23:05.',
      strong: true
    })
    expect(line('wake').text).toBe('Could not wake it. Tries again at 23:05.')
    expect(line('turn').text).toBe('Its last turn failed. Tries again at 23:05.')
    expect(line('limit').text).toBe('Usage limit reached. Tries again at 23:05.')
    expect(line('limit', new Date(2026, 11, 28, 9, 0).getTime()).text).toBe(
      'Usage limit reached. Tries again at 2026-12-28 09:00.'
    )
  })

  it('writes the question of a job that needs you, in bold', () => {
    const w = worker('a', {
      state: 'needs-you',
      ask: { kind: 'question', text: 'Keep the old endpoint, or remove it now?' }
    })
    expect(nowLine(w, t, NOW)).toEqual({
      text: 'Keep the old endpoint, or remove it now?',
      strong: true
    })
  })

  it('says why it woke from the wake line', () => {
    expect(whyOf('check failed · PR #412 · abc1234', t)).toBe('a check failed')
    expect(whyOf('changes requested · PR #412 · by sam · review 9', t)).toBe(
      'changes were requested by sam'
    )
    expect(whyOf('3 events while Harnu was closed · PR #412 · check failed, comment', t)).toBe(
      '3 events while Harnu was closed'
    )
    expect(whyOf('wake now', t)).toBe('you woke it')
  })

  it('writes the footer of a sleeping and a working card', () => {
    expect(footerText(worker('a'), NOW, t)).toBe('Woke 3 times · 4 days left')
    expect(footerText(worker('a', { state: 'working', wokeAt: NOW - 2 * MIN }), NOW, t)).toBe(
      'Woke 2m ago · 3 of 10 wakes'
    )
  })
})

describe('progress path', () => {
  const marks = (w: WorkerView): string[] =>
    pathPoints(w, t, 'en').map((p) => `${p.label}:${p.mark}`)

  it('walks a PR from checks to review, and back when a check turns red', () => {
    expect(marks(worker('a'))).toEqual(['Opened:ok', 'Checks:ok', 'Review:now', 'Merged:'])
    expect(marks(worker('a', { facts: { pr: 'OPEN', checks: 'failing', at: NOW } }))).toEqual([
      'Opened:ok',
      'Checks:now',
      'Review:',
      'Merged:'
    ])
  })

  it('rings the current point amber or red, and leaves none on a finished job', () => {
    expect(marks(worker('a', { state: 'needs-you' }))[2]).toBe('Review:ask')
    expect(marks(worker('a', { state: 'stopped' }))[2]).toBe('Review:err')
    expect(marks(finished('a', NOW))).toEqual(['Opened:ok', 'Checks:ok', 'Review:ok', 'Merged:ok'])
    expect(marks(finished('a', NOW, { ended: { at: NOW, how: 'you' } }))).toEqual([
      'Opened:ok',
      'Checks:ok',
      'Review:',
      'Merged:'
    ])
  })

  it('draws the points of the other finishes', () => {
    const checks = (times: number, greens: number): WorkerView =>
      worker('a', {
        finish: { kind: 'checks', repo: 'org/portal', branch: 'main', times },
        facts: { pr: 'OPEN', greens, at: NOW }
      })
    expect(marks(checks(3, 1))).toEqual(['Started:ok', 'Green 1:ok', 'Green 2:now', 'Green 3:'])
    expect(marks(checks(1, 0))).toEqual(['Started:ok', 'Running:now', 'Green:'])
    expect(marks(checks(5, 3))).toEqual(['Started:ok', 'Green 3:ok', 'Green 4:now', 'Green 5:'])
    expect(
      marks(worker('a', { finish: { kind: 'step', missionId: 'm', stepId: 's' }, pr: undefined }))
    ).toEqual(['Started:ok', 'PR open:now', 'Checked:', 'Done:'])
    expect(marks(worker('a', { finish: { kind: 'card', folder: PORTAL, slug: 'c' } }))).toEqual([
      'Started:ok',
      'PR open:ok',
      'Review:now',
      'Done:'
    ])
    expect(marks(worker('a', { finish: { kind: 'confirm' } }))).toEqual([
      'Started:ok',
      'Says done:now',
      'You confirm:'
    ])
    expect(
      marks(
        worker('a', {
          finish: { kind: 'confirm' },
          state: 'needs-you',
          ask: { kind: 'confirm', text: 'Done.' }
        })
      )
    ).toEqual(['Started:ok', 'Says done:ok', 'You confirm:ask'])
  })
})

describe('detail states', () => {
  const woke = events([[NOW - 2 * MIN, 'woke', 'check failed · PR #412 · abc1234']])
  const strip = (w: WorkerView, ev = woke): ReturnType<typeof stripModel> =>
    stripModel(w, ev, NOW, t, 'en')

  it('default: asleep, no strip, Wake now and End it', () => {
    const w = worker('a')
    expect(detailState(w)).toBe('default')
    expect(strip(w)).toBeNull()
    expect(headerActions(w)).toEqual({ openSession: true, wakeNow: true, end: true })
  })

  it('default while something holds it: a neutral strip with the wait', () => {
    expect(strip(worker('a', { waiting: 'folder' }))).toMatchObject({
      tone: 'wait',
      title: 'Waiting for another session in this folder',
      actions: []
    })
  })

  it('a wake that failed: a red strip with the retry, neutral for a usage limit', () => {
    const retry = { at: new Date(NOW).setHours(23, 5, 0, 0), since: NOW, why: 'wake' as const }
    expect(strip(worker('a', { retry }))).toMatchObject({
      tone: 'bad',
      title: 'Could not wake it. Tries again at 23:05.',
      actions: []
    })
    expect(strip(worker('a', { retry: { ...retry, why: 'limit' } }))?.tone).toBe('wait')
  })

  it('says on the page, too, that a blocked folder holds it', () => {
    expect(strip(worker('a', { waiting: 'blocked' }))).toMatchObject({
      tone: 'wait',
      title: 'Held: this folder is blocked for agents. It goes on when you unblock it.'
    })
  })

  it('working: why it woke and Stop, but no Stop while the wake is still being sent', () => {
    const w = worker('a', { state: 'working' })
    expect(detailState(w)).toBe('working')
    expect(strip(w)).toMatchObject({
      tone: 'run',
      title: 'Working for 2 minutes.',
      sub: 'Woke: a check failed',
      actions: ['stop']
    })
    expect(headerActions(w).wakeNow).toBe(false)
    expect(strip(worker('a', { starting: true }))?.actions).toEqual([])
  })

  it('needs you: the question, two ready answers as text, and Answer in session', () => {
    const w = worker('a', {
      state: 'needs-you',
      ask: { kind: 'question', text: 'Split it?', options: ['Split it', 'Explain', 'Other'] }
    })
    expect(detailState(w)).toBe('needs-you')
    expect(strip(w)).toMatchObject({
      tone: 'you',
      title: 'Split it?',
      chips: ['Split it', 'Explain'],
      actions: ['answer']
    })
  })

  it('needs you to confirm: Not yet and Yes, end it', () => {
    const w = worker('a', {
      state: 'needs-you',
      finish: { kind: 'confirm' },
      ask: { kind: 'confirm', text: 'The docs are updated.' }
    })
    expect(strip(w)).toMatchObject({
      tone: 'you',
      title: 'Is it done?',
      sub: 'The docs are updated.',
      actions: ['confirmNo', 'confirmYes']
    })
  })

  it('limit: what ran out and 5 more wakes', () => {
    const w = worker('a', {
      state: 'needs-you',
      wakeCount: 10,
      ask: { kind: 'limit', text: 'wakes' }
    })
    expect(detailState(w)).toBe('limit')
    expect(strip(w)).toMatchObject({
      tone: 'you',
      title: 'It used its 10 wakes and the goal is not met.',
      sub: 'It will not wake again unless you say so.',
      actions: ['extend']
    })
  })

  it('stopped: why, and Try again', () => {
    const w = worker('a', { state: 'stopped', stoppedWhy: 'folder-gone' })
    expect(detailState(w)).toBe('stopped')
    expect(strip(w)).toMatchObject({
      tone: 'bad',
      title: 'Its folder is gone, so it stopped.',
      actions: ['tryAgain']
    })
  })

  it('done: how it ended, what it took and Open #412', () => {
    const w = finished('a', NOW - HOUR, { startedAt: NOW - HOUR - 2 * DAY })
    expect(detailState(w)).toBe('done')
    const s = strip(w)
    expect(s?.tone).toBe('ok')
    expect(s?.title).toContain('#412')
    expect(s?.sub).toBe('3 wakes in 2 days.')
    expect(s?.actions).toEqual(['openPr'])
    expect(headerActions(w)).toEqual({ openSession: true, wakeNow: false, end: false })
  })

  it('writes how long it ran in words, two units at most', () => {
    const sub = (ran: number) =>
      strip(finished('a', NOW - HOUR, { startedAt: NOW - HOUR - ran }))?.sub
    expect(sub(DAY + 20 * HOUR + 30 * MIN)).toBe('3 wakes in 1 day and 20 hours.')
    expect(sub(2 * HOUR + MIN)).toBe('3 wakes in 2 hours and 1 minute.')
    expect(sub(10_000)).toBe('3 wakes in 1 minute.')
  })

  it('says it is checking, without the red note, while the permission mode is not read', () => {
    expect(allowedModel(null, t)).toEqual({ text: 'Checking…' })
    expect(allowedModel({ kind: 'unknown' }, t)).toMatchObject({ warn: true })
  })

  it('gives up the header words by the width of the takeover', () => {
    expect(headerFit(0)).toEqual({ crumb: true, buttons: true, title: true })
    expect(headerFit(900)).toEqual({ crumb: true, buttons: true, title: true })
    expect(headerFit(760)).toEqual({ crumb: false, buttons: true, title: true })
    expect(headerFit(600)).toEqual({ crumb: false, buttons: false, title: true })
    expect(headerFit(400)).toEqual({ crumb: false, buttons: false, title: false })
  })

  it('writes the deal and says why no comment wakes it', () => {
    const deal = dealModel(worker('a'), NOW, t)
    expect(deal.ends).toBe('#412 is merged or closed. Harnu checks it, not the worker')
    expect(deal.wakes).toBe('A check turns red or someone reviews or comments')
    expect(deal.givesUp).toBe('7 days or 10 wakes, then asks you')
    expect(deal.meter).toEqual({ ratio: 0.3, text: '3 of 10 wakes · 4 days left' })
    expect(deal.note).toBeNull()
    const unread = worker('a', {
      facts: { pr: 'OPEN', collaboratorsUnreadable: true, at: NOW }
    })
    expect(dealModel(unread, NOW, t).note).toBe(
      "Harnu could not read the repository's collaborators, so no comment wakes it."
    )
  })

  it('writes What happened by day, from its start', () => {
    const days = happenedDays(
      worker('a'),
      events([
        [NOW - DAY, 'woke', 'check failed · PR #412 · abc1234'],
        [NOW - DAY + MIN, 'slept', ''],
        [NOW - HOUR, 'asked', 'question']
      ]),
      { now: NOW, t, locale: 'en', startedBy: null }
    )
    expect(days.map((d) => d.label)).toEqual(['Today', 'Yesterday', expect.any(String)])
    expect(days.flatMap((d) => d.rows.map((r) => r.text))).toEqual([
      'Asked you a question',
      'Went back to sleep',
      'Woke: a check failed',
      'Started by you'
    ])
  })
})

// ── The counts: the project card, the project detail and the footer pill (AC-29) ─────────────

function auto(id: string): AutomationView {
  return {
    id,
    name: id,
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'Check the build.' },
    folders: [PORTAL],
    perFolder: { [PORTAL]: { failureStreak: 0, seenKeys: [] } },
    projects: [{ folder: PORTAL, running: false, usefulThisWeek: 0 }],
    days: [],
    usefulThisWeek: 0
  } as unknown as AutomationView
}

let pushWorkers: ((list: { workers: WorkerView[] }) => void) | null = null
let calls: Array<[string, unknown[]]> = []

function stubApi(workers: WorkerView[], needs: unknown[] = []): void {
  calls = []
  pushWorkers = null
  const none = (): (() => void) => () => {}
  const record =
    (name: string, answer: unknown) =>
    async (...args: unknown[]): Promise<unknown> => {
      calls.push([name, args])
      return answer
    }
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {
      automationsList: record('automationsList', { items: [auto('a')] }),
      automationsNeeds: record('automationsNeeds', needs),
      automationsProjectRuns: record('automationsProjectRuns', []),
      workersList: record('workersList', { workers }),
      workersGet: async (id: string) => {
        const w = workers.find((x) => x.id === id)
        return w ? { ...w, events: [], sessions: [] } : null
      },
      workersEnd: record('workersEnd', { ok: true, worker: workers[0] }),
      onWorkersChanged: (cb: (list: { workers: WorkerView[] }) => void) => {
        pushWorkers = cb
        return () => {}
      },
      reaperSnapshot: record('reaperSnapshot', null),
      reaperJournal: record('reaperJournal', []),
      reaperPrefs: record('reaperPrefs', { dehydrateIdleDays: 7 }),
      containersSnapshot: record('containersSnapshot', null),
      gcSnapshot: record('gcSnapshot', null),
      gcJobs: record('gcJobs', [])
    } as Record<string, unknown>,
    {
      get: (target, key: string) => {
        if (key in target) return target[key]
        return key.startsWith('on') ? none : vi.fn(async () => null)
      }
    }
  )
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await flushPromises()
}

async function mountView(workers: WorkerView[]): Promise<VueWrapper> {
  stubApi(workers)
  const header = document.createElement('div')
  header.innerHTML = '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  document.body.append(header)
  const w = mount(AutomationsView, { attachTo: document.body, global: { plugins: [i18n] } })
  await settle()
  return w
}

describe('counts', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    document.body.innerHTML = ''
  })

  const list = [
    worker('one', { state: 'working' }),
    worker('two', { starting: true }),
    worker('three'),
    worker('elsewhere', { folder: '/work/web-api' }),
    finished('done', Date.now() - HOUR)
  ]

  it('counts the jobs in progress of a folder and the ones working', () => {
    expect(folderWorkers(list, PORTAL).map((w) => w.id)).toEqual(['one', 'two', 'three'])
    expect(workingCount(list)).toBe(2)
  })

  it('lets Needs you win over working, and working over running', () => {
    expect(footerPill(1, 2, 3)).toEqual({ kind: 'needs', n: 1 })
    expect(footerPill(0, 2, 3)).toEqual({ kind: 'working', n: 2 })
    expect(footerPill(0, 0, 3)).toEqual({ kind: 'running', n: 3 })
    expect(footerPill(0, 0, 0)).toEqual({ kind: 'quiet', n: 0 })
  })

  it('reads "{n} working" in the footer pill, and "{n} need you" wins', async () => {
    stubApi(list)
    const w = mount(StatusFooter, { global: { plugins: [i18n] } })
    await settle()
    const pill = () => w.get('[data-dsqa="automations-footer-pill"]')
    expect(pill().text()).toBe('2 working')
    expect(pill().attributes('aria-label')).toBe('Open Automations, 2 working')
    useAutomationsStore().needs = [{ id: 'x' } as never]
    await nextTick()
    expect(pill().text()).toBe('1 needs you')
    w.unmount()
  })

  it('puts the "{n} worker" chip on the project card and the workers in the project detail', async () => {
    const w = await mountView(list)
    expect(w.get('[data-dsqa-part="worker-chip"]').text()).toBe('3 workers')
    expect(w.get('[data-section="workers"] [data-dsqa-part="section-count"]').text()).toBe('4')
    useAutomationsStore().open('project', PORTAL)
    await settle()
    expect(w.text()).toContain('3 workers · 1 automation')
    expect(w.findAll('[data-dsqa-part="worker-card"]')).toHaveLength(3)
    w.unmount()
  })

  it('draws the section, the empty line and the finished fold', async () => {
    const w = await mountView([finished('done', Date.now() - HOUR, { wakeCount: 2 })])
    const section = w.get('[data-section="workers"]')
    expect(section.text()).toContain(
      'No job in progress. A session can hand one off, or you can start one.'
    )
    const fold = section.get('[data-dsqa-part="finished-fold"]')
    expect(fold.text()).toContain('Finished this week')
    await fold.trigger('click')
    expect(section.get('[data-dsqa-part="finished-row"]').text()).toContain('Merged · 2 wakes')
    w.unmount()
  })

  it('opens a card on Enter and ends a worker only after the confirm', async () => {
    const w = await mountView([worker('one')])
    await w.get('[data-dsqa-part="worker-card"]').trigger('keydown', { key: 'Enter' })
    await settle()
    expect(useAutomationsStore().nav).toEqual({ view: 'worker', id: 'one' })
    const actions = new DOMWrapper(document.querySelector('#takeover-shell-actions') as Element)
    await actions.get('[data-action="end-worker"]').trigger('click')
    await settle()
    expect(calls.some(([name]) => name === 'workersEnd')).toBe(false)
    const confirm = document.querySelector<HTMLButtonElement>('[data-action="end-confirm"]')!
    confirm.click()
    await settle()
    expect(calls.filter(([name]) => name === 'workersEnd')).toEqual([['workersEnd', ['one']]])
    w.unmount()
  })

  it('keeps a job that just finished in the grid for 5 seconds', async () => {
    vi.useFakeTimers()
    try {
      stubApi([worker('one')])
      const store = useWorkersStore()
      void store.init()
      await vi.advanceTimersByTimeAsync(0)
      pushWorkers!({ workers: [finished('one', Date.now())] })
      expect([...store.lingering]).toEqual(['one'])
      await vi.advanceTimersByTimeAsync(FINISH_LINGER_MS)
      expect([...store.lingering]).toEqual([])
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

// ── Find (PRD §7.10) ─────────────────────────────────────────────────────────────────────────

async function search(w: VueWrapper, text: string): Promise<void> {
  useAutomationsStore().setQuery(text)
  await new Promise((r) => setTimeout(r, 120))
  await settle()
  void w
}

// ── "Allowed to" on the detail: the folder's real startup mode, as the dialog says it ─────────

describe('what the detail discloses about permissions', () => {
  let view: VueWrapper | null = null
  beforeEach(() => {
    setActivePinia(createPinia())
    document.body.innerHTML = ''
  })
  afterEach(() => {
    view?.unmount()
    view = null
  })

  async function openWith(
    read: (folder: string) => Promise<unknown>,
    extra: Partial<WorkerView> = {}
  ): Promise<string> {
    view = await mountView([worker('one', extra)])
    ;(window.api as unknown as Record<string, unknown>).claudeConfigStartupMode = read
    await view.get('[data-dsqa-part="worker-card"]').trigger('click')
    await settle()
    return allowed().text()
  }
  const allowed = (): DOMWrapper<Element> => view!.get('[data-dsqa-part="allowed"]')
  const says = (mode: string, extra = {}) => vi.fn(async () => ({ kind: 'mode', mode, ...extra }))
  const red = (): boolean => allowed().find('.bg-red-soft').exists()

  it.each([
    ['default', 'Approvals still come to you', false],
    ['manual', 'Approvals still come to you', false],
    ['plan', 'Approvals still come to you', false],
    ['acceptEdits', 'File edits are approved without asking', false],
    ['dontAsk', 'Nothing is asked', false],
    ['auto', 'decides which actions run without asking you', true],
    ['bypassPermissions', 'permission checks off', true]
  ])('%s', async (mode, words, warns) => {
    const read = says(mode)
    const text = await openWith(read)
    expect(read).toHaveBeenCalledWith(PORTAL)
    expect(text).toContain(words)
    expect(text).toContain(mode)
    expect(red()).toBe(warns)
    if (!words.startsWith('Approvals')) expect(text).not.toContain('Approvals still come to you')
  })

  it('nothing set: says auto, in red', async () => {
    expect(await openWith(says('auto', { unset: true }))).toContain('No permission mode is set')
    expect(red()).toBe(true)
  })

  it.each([
    ['failed', () => Promise.reject(new Error('nope'))],
    ['empty', () => Promise.resolve(null)],
    ['unknown', () => Promise.resolve({ kind: 'unknown' })]
  ])('a %s read says it could not be read, in red', async (_name, read) => {
    const text = await openWith(read)
    expect(text).toContain('Could not read the permission mode')
    expect(text).not.toContain('Approvals still come to you')
    expect(red()).toBe(true)
  })

  it('a pending read says it is checking, with no red note', async () => {
    const text = await openWith(() => new Promise(() => {}))
    expect(text).toBe('Checking…')
    expect(red()).toBe(false)
  })

  it.each<Partial<WorkerView>>([
    { state: 'working' },
    { state: 'needs-you', ask: { kind: 'question', text: 'Which one?' } }
  ])('says a session already started may have another mode', async (extra) => {
    const text = await openWith(says('default'), extra)
    expect(text).toContain('may have started with another')
    expect(text).not.toContain('Approvals still come to you')
  })

  it('says nothing of a running session while none runs', async () => {
    expect(await openWith(says('default'))).not.toContain('may have started with another')
  })

  it('reads the mode again when the worker wakes', async () => {
    const read = says('default')
    await openWith(read)
    read.mockResolvedValue({ kind: 'mode', mode: 'bypassPermissions' })
    pushWorkers!({ workers: [worker('one', { wakeCount: 4 })] })
    await settle()
    expect(allowed().text()).toContain('permission checks off')
  })

  it('an unrelated change of the worker reads nothing again', async () => {
    const read = says('default')
    await openWith(read)
    pushWorkers!({ workers: [worker('one', { contextPercent: 41 })] })
    await settle()
    expect(read).toHaveBeenCalledTimes(1)
    expect(allowed().text()).toContain('Approvals still come to you')
  })

  it('a red note stays while the mode is read again', async () => {
    const read = vi.fn<() => Promise<unknown>>(async () => ({
      kind: 'mode',
      mode: 'bypassPermissions'
    }))
    await openWith(read)
    read.mockReturnValue(new Promise(() => {}))
    pushWorkers!({ workers: [worker('one', { wakeCount: 4 })] })
    await settle()
    expect(red()).toBe(true)
    expect(allowed().text()).toContain('permission checks off')
  })

  it('a mild line does not stay while the mode is read again', async () => {
    const mild = vi.fn<() => Promise<unknown>>(async () => ({ kind: 'mode', mode: 'default' }))
    await openWith(mild)
    mild.mockReturnValue(new Promise(() => {}))
    pushWorkers!({ workers: [worker('one', { wakeCount: 4 })] })
    await settle()
    expect(allowed().text()).toBe('Checking…')
  })
})

describe('find', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    document.body.innerHTML = ''
  })

  it('searches the goal, the project, the branch and the brief, without accents', () => {
    const nameOf = (): string => 'Portal'
    const list = [
      worker('a', { goal: 'Ship the café page', branch: 'feature/menu', brief: 'Mind the RSS.' })
    ]
    for (const q of ['cafe', 'portal', 'feature/men', 'rss']) {
      expect(filterWorkers(list, q, nameOf)).toHaveLength(1)
    }
    expect(filterWorkers(list, 'zebra', nameOf)).toEqual([])
  })

  it('shows only the sections with hits', async () => {
    const w = await mountView([worker('one', { brief: 'Zebra crossing.' })])
    await search(w, 'zebra')
    expect(w.find('[data-section="workers"]').exists()).toBe(true)
    expect(w.find('[data-section="automations"]').exists()).toBe(false)
    expect(w.find('[data-dsqa-part="no-hits"]').exists()).toBe(false)
    await search(w, 'check the build')
    expect(w.find('[data-section="workers"]').exists()).toBe(false)
    expect(w.find('[data-section="automations"]').exists()).toBe(true)
    expect(w.text()).not.toContain('No job in progress')
    w.unmount()
  })

  it('says "Nothing matches" once when neither has a hit, also with only workers', async () => {
    const w = await mountView([worker('one')])
    useAutomationsStore().items = []
    await search(w, 'nothing-like-it')
    expect(w.findAll('[data-dsqa-part="no-hits"]')).toHaveLength(1)
    expect(w.find('[data-section="workers"]').exists()).toBe(false)
    expect(w.find('[data-section="automations"]').exists()).toBe(false)
    expect(w.text()).not.toContain('No job in progress')
    w.unmount()
  })
})

// ── A folder with workers only, and the project's "What happened here" (AC-29, PRD §7.13) ────

describe('projects with workers', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    document.body.innerHTML = ''
  })

  const API = '/work/web-api'

  it('gives a folder with workers and no automations its own project card and detail', async () => {
    const w = await mountView([worker('one', { folder: API })])
    const card = w.get(`[data-dsqa-part="card"][data-folder="${API}"]`)
    expect(card.get('[data-dsqa-part="worker-chip"]').text()).toBe('1 worker')
    expect(card.text()).not.toContain('off')
    await card.get('[data-dsqa-part="project-header"]').trigger('click')
    await settle()
    const detail = w.get('[data-dsqa-part="project-detail"]')
    expect(detail.get('[data-dsqa-part="title-block"] p').text()).toBe('1 worker')
    expect(detail.findAll('[data-dsqa-part="worker-card"]')).toHaveLength(1)
    w.unmount()
  })

  it('shows that card when there is no automation at all', async () => {
    stubApi([worker('one', { folder: API })])
    ;(window.api as unknown as Record<string, unknown>).automationsList = async () => ({
      items: []
    })
    const header = document.createElement('div')
    header.innerHTML = '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
    document.body.append(header)
    const w = mount(AutomationsView, { attachTo: document.body, global: { plugins: [i18n] } })
    await settle()
    expect(w.find(`[data-dsqa-part="card"][data-folder="${API}"]`).exists()).toBe(true)
    w.unmount()
  })

  it('writes worker events among the project’s runs, newest first, for 7 days', () => {
    const rows = projectEvents(
      [
        {
          ...finished('done', NOW - MIN, { finish: { kind: 'pr', repo: 'o/r', number: 405 } }),
          events: events([[NOW - MIN, 'finished', 'fact']]),
          sessions: []
        },
        {
          ...worker('a'),
          events: events([
            [NOW - 8 * DAY, 'woke', 'conflict'],
            [NOW - DAY, 'woke', 'check failed · PR #412'],
            [NOW - DAY + MIN, 'slept', '']
          ]),
          sessions: []
        }
      ],
      NOW,
      t
    )
    expect(rows.map((r) => r.text)).toEqual([
      'Worker finished: #405 was merged',
      'A worker on #412 · Woke: a check failed'
    ])
  })

  it('draws them in "What happened here"', async () => {
    const one = worker('one', { folder: PORTAL })
    const w = await mountView([one])
    ;(window.api as unknown as Record<string, unknown>).workersGet = async () => ({
      ...one,
      events: [{ at: Date.now() - MIN, kind: 'woke', text: 'check failed · PR #412' }],
      sessions: []
    })
    useAutomationsStore().open('project', PORTAL)
    await settle()
    expect(w.get('[data-dsqa-part="runs"] [data-dsqa-part="worker-event-row"]').text()).toContain(
      'A worker on #412 · Woke: a check failed'
    )
    w.unmount()
  })
})

// ── Words and marks as drawn (PRD §5.2, §7.7, §7.12) ─────────────────────────────────────────

describe('as drawn', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    document.body.innerHTML = ''
  })

  it('says "Ended by you" for a job you ended', () => {
    const ended = finished('a', NOW, { ended: { at: NOW, how: 'you' }, wakeCount: 2 })
    expect(resultOf(ended, t).text).toBe('Ended by you · 2 wakes')
    expect(stripModel(ended, [], NOW, t, 'en')!.title).toMatch(/^Finished\. Ended by you on /)
  })

  it('names the day of a finished row Today, Yesterday or the weekday', () => {
    expect(finishedDay(NOW - HOUR, NOW, t, 'en')).toBe('Today')
    expect(finishedDay(NOW - DAY, NOW, t, 'en')).toBe('Yesterday')
    expect(finishedDay(NOW - 3 * DAY, NOW, t, 'en')).toMatch(/^\w{3}$/)
  })

  it('heads a card with the project and its branch, or its mission step', () => {
    expect(whereLine(worker('a'), 'Portal')).toBe('Portal · feature/login-form')
    const step = worker('b', { finish: { kind: 'step', missionId: 'mnt-1', stepId: 'stp-3' } })
    expect(whereLine(step, 'Portal')).toBe('Portal · stp-3')
    const checks = worker('c', {
      branch: undefined,
      finish: { kind: 'checks', repo: 'o/r', branch: 'main', times: 2 }
    })
    expect(whereLine(checks, 'Portal')).toBe('Portal · main')
  })

  it('tells what it asked from what you answered', () => {
    const days = happenedDays(
      worker('a'),
      events([
        [NOW - 2 * MIN, 'asked', 'question'],
        [NOW - MIN, 'answered', '']
      ]),
      { now: NOW, t, locale: 'en', startedBy: null }
    )
    expect(days.flatMap((d) => d.rows.map((r) => r.icon))).toEqual(['answered', 'asked', 'start'])
  })

  it('draws ready answers as text that cannot be pressed, cut with their full text on hover', async () => {
    const long = 'Split the form into two pull requests and ask sam to review each one'
    const w = await mountView([
      worker('one', {
        state: 'needs-you',
        ask: { kind: 'question', text: 'Split it?', options: [long], at: NOW }
      })
    ])
    useAutomationsStore().open('worker', 'one')
    await settle()
    const answer = w.get('[data-dsqa-part="ready-answer"]')
    expect(answer.element.tagName).toBe('SPAN')
    expect(answer.attributes('title')).toBe(long)
    expect(answer.classes().join(' ')).not.toMatch(/bg-|rounded|border/)
    expect(answer.get('span').classes()).toContain('truncate')
    w.unmount()
  })

  it('writes the source line of a worker’s Needs you row', () => {
    expect(
      t('automations.needs.workerSource', { goal: 'Ship it', project: 'portal', ago: '2h ago' })
    ).toBe('Worker “Ship it” in portal · 2h ago')
  })
})

// ── The detail round trip (PRD §7.17) and read-only files ───────────────────────────────────

const shell = (): DOMWrapper<Element> =>
  new DOMWrapper(document.querySelector('#takeover-shell-actions') as Element)

describe('the usage-limit row of several workers', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    document.body.innerHTML = ''
  })

  it('says where they are, and Open goes to the first of them', async () => {
    const jobs = [worker('one'), worker('two', { folder: '/work/web-api' })]
    const view = await mountView(jobs)
    useAutomationsStore().needs = [
      {
        id: 'usage-limit',
        kind: 'usage-limit',
        tone: 'amber',
        since: Date.now() - HOUR,
        subjects: [],
        actions: ['open', 'tryAgain'],
        text: { key: 'automations.needs.usageLimitWorkers', params: { n: '2', time: '23:05' } },
        ask: '',
        workers: jobs.map((w) => ({ id: w.id, goal: w.goal, folder: w.folder }))
      }
    ] as never
    await settle()
    const row = view.get('[data-dsqa-part="needs-row"]')
    expect(row.text()).toContain('Usage limit reached, so 2 workers wait until 23:05')
    expect(row.text()).toContain('In 2 projects')
    await row.get('[data-action="open"]').trigger('click')
    expect(useAutomationsStore().nav).toEqual({ view: 'worker', id: 'one' })
    view.unmount()
  })
})

describe('round trip and read-only', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    document.body.innerHTML = ''
  })

  it('returns the focus to the same job, with "Show all" and the fold as they were', async () => {
    const many = Array.from({ length: 8 }, (_, i) => worker(`w${i}`, { activeAt: NOW - i * MIN }))
    const w = await mountView([...many, finished('done', Date.now() - HOUR)])
    await w.get('[data-dsqa-part="workers-more"]').trigger('click')
    await w.get('[data-dsqa-part="finished-fold"]').trigger('click')
    await w.get('[data-worker-id="w7"]').trigger('click')
    await settle()
    // It moves while its page is open.
    pushWorkers!({
      workers: [
        ...many.slice(0, 7),
        { ...many[7], state: 'needs-you' },
        finished('done', Date.now() - HOUR)
      ]
    })
    await shell().get('[data-action="back"]').trigger('click')
    await settle()
    expect(w.findAll('[data-dsqa-part="worker-card"]')).toHaveLength(8)
    expect(w.find('[data-dsqa-part="finished-row"]').exists()).toBe(true)
    expect(document.activeElement?.getAttribute('data-worker-id')).toBe('w7')
    w.unmount()
  })

  const limit = {
    id: 'worker-limit:one',
    kind: 'worker-limit',
    tone: 'amber',
    since: NOW,
    subjects: [],
    actions: ['open', 'extend'],
    text: { key: 'automations.needs.workerStopped', params: { n: 3 } },
    worker: { id: 'one', goal: 'Ship', folder: PORTAL }
  }

  async function mountWith(extra: {
    workersReadOnly?: string
    automationsReadOnly?: string
  }): Promise<VueWrapper> {
    const job = worker('one', {
      state: 'needs-you',
      ask: { kind: 'limit', text: 'wakes', at: NOW }
    })
    stubApi([job], [limit])
    const api = window.api as unknown as Record<string, unknown>
    api.workersList = async () => ({
      workers: [job],
      ...(extra.workersReadOnly ? { readOnly: extra.workersReadOnly } : {})
    })
    api.automationsList = async () => ({
      items: [auto('a')],
      ...(extra.automationsReadOnly ? { readOnly: extra.automationsReadOnly } : {})
    })
    api.automationsNeedsAct = async (...args: unknown[]) => {
      calls.push(['automationsNeedsAct', args])
      return { ok: true }
    }
    const header = document.createElement('div')
    header.innerHTML = '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
    document.body.append(header)
    const w = mount(AutomationsView, { attachTo: document.body, global: { plugins: [i18n] } })
    await settle()
    return w
  }

  it('leaves a worker’s row working when automations.json is read-only', async () => {
    const w = await mountWith({ automationsReadOnly: 'automations.json is newer.' })
    const extend = w.get('[data-dsqa-part="needs-row"] [data-action="extend"]')
    expect(extend.attributes('disabled')).toBeUndefined()
    await extend.trigger('click')
    await settle()
    expect(calls.some(([name]) => name === 'automationsNeedsAct')).toBe(true)
    w.unmount()
  })

  it('offers no change to a worker when workers.json is read-only', async () => {
    const w = await mountWith({ workersReadOnly: 'workers.json is newer.' })
    expect(w.get('[data-dsqa-part="read-only-strip"]').text()).toContain('workers.json is newer.')
    const row = w.get('[data-dsqa-part="needs-row"]')
    expect(row.get('[data-action="extend"]').attributes('disabled')).toBeDefined()
    expect(row.get('[data-action="open"]').attributes('disabled')).toBeUndefined()
    await row.get('[data-action="open"]').trigger('click')
    await settle()
    expect(w.get('[data-dsqa-part="strip"] [data-action="extend"]').attributes('disabled')).toBe('')
    expect(shell().get('[data-action="end-worker"]').attributes('disabled')).toBe('')
    w.unmount()
  })
})
