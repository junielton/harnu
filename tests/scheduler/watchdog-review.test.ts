import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { plan } from '../../src/main/automations/engine-core'
import { fromWorker } from '../../src/main/automations/migrate'
import { newWorker, type Worker } from '../../src/main/scheduler-core'
import { emptyState, type YourMoveState } from '../../src/main/your-move/core'
import { buttonsFor } from '../../src/renderer/src/lib/your-move-view'
import {
  createWatchdogReview,
  isOldWatchdog,
  WATCHDOG_SOURCE_KEY,
  type WatchdogOffer,
  type WatchdogReviewDeps
} from '../../src/main/your-move/source-watchdogs'
import { realTmpdir } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>

const h = vi.hoisted(() => ({
  userDataDir: '',
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: IpcHandler): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))

const NOW = Date.parse('2026-12-06T12:00:00Z')
const DAY = 86_400_000

function worker(id: string, prompt: string, folder = '/org/proj/www'): Worker {
  return { ...newWorker(id), name: id, prompt, folder, enabled: true, everyMinutes: 15 }
}

/** An in-memory world: the Scheduler's workers, the Your move store and the offer file. */
function world(workers: Worker[], opts: { live?: boolean; offer?: WatchdogOffer } = {}) {
  let list = workers.slice()
  let state: YourMoveState = emptyState()
  let offer: WatchdogOffer = opts.offer ?? { version: 1 }
  const removed: string[] = []
  let ids = 0
  const deps: WatchdogReviewDeps = {
    workers: async () => list,
    remove: async (id) => {
      removed.push(id)
      list = list.filter((w) => w.id !== id)
    },
    store: () => ({
      state: () => state,
      transact: async (decide) => {
        const { next, result } = decide(state)
        state = next
        return result
      }
    }),
    readOffer: async () => offer,
    writeOffer: async (o) => {
      offer = o
    },
    live: () => opts.live ?? true,
    runsSince: async () => 3,
    openMission: async (folder) => folder === '/org/proj/www',
    now: () => NOW,
    mintId: () => `card-${++ids}`
  }
  return {
    deps,
    removed,
    workers: () => list,
    cards: () => state.cards.filter((c) => c.sourceKey === WATCHDOG_SOURCE_KEY),
    openCards: () =>
      state.cards.filter((c) => c.sourceKey === WATCHDOG_SOURCE_KEY && c.closedAt === undefined),
    offer: () => offer
  }
}

describe('isOldWatchdog', () => {
  it('knows the prompt by its skill, after leading space, under both prefixes', () => {
    expect(isOldWatchdog('/harnu:delivery-watchdog sweep')).toBe(true)
    expect(isOldWatchdog('  \n/capy:delivery-watchdog')).toBe(true)
    expect(isOldWatchdog('Run /harnu:delivery-watchdog later')).toBe(false)
    expect(isOldWatchdog('/harnu:delivery-watchdog-extra')).toBe(false)
    expect(isOldWatchdog('/harnu:status')).toBe(false)
  })
})

describe('watchdog review', () => {
  it('only ticked', async () => {
    const a = worker('a', '/harnu:delivery-watchdog')
    const b = worker('b', ' /capy:delivery-watchdog', '/org/www')
    const plain = worker('c', 'Summarise the day')
    const w = world([a, b, plain])
    const review = createWatchdogReview(w.deps)

    // After the update: the offer is checked, and nothing is paused, edited or removed.
    await review.check()
    await review.check()
    expect(w.removed).toEqual([])
    expect(w.workers()).toEqual([a, b, plain])
    // They still run: the engine still finds both due.
    const due = plan(
      w.workers().map((x) => fromWorker(x)),
      { reason: 'beat', missing: new Set() },
      NOW,
      'UTC',
      []
    )
    expect(due.start.map((x) => x.automationId)).toEqual(['a', 'b'])

    // The dialog lists the watchdogs only, with what each row shows.
    const rows = await review.rows()
    expect(rows.map((r) => r.id)).toEqual(['a', 'b'])
    expect(rows[0]).toMatchObject({
      folder: '/org/proj/www',
      everyMinutes: 15,
      runsLast7Days: 3,
      openMission: true
    })
    expect(rows[1].openMission).toBe(false)

    // Remove deletes exactly the ticked watchdogs; a ticked id that is not a watchdog is refused.
    const out = await review.remove(['b', 'c', 'zzz'])
    expect(out.removed).toEqual(['b'])
    expect(w.removed).toEqual(['b'])
    expect(w.workers().map((x) => x.id)).toEqual(['a', 'c'])
    // Remove answers the offer: the card closes and is not filed again.
    expect(w.openCards()).toHaveLength(0)
    expect(w.offer().answer).toBe('removed')
  })

  it('removes nothing when nothing is ticked', async () => {
    const w = world([worker('a', '/harnu:delivery-watchdog')])
    const review = createWatchdogReview(w.deps)
    await review.check()
    expect((await review.remove([])).removed).toEqual([])
    expect(w.removed).toEqual([])
    expect(w.openCards()).toHaveLength(1)
  })

  it('offered once', async () => {
    const w = world([
      worker('a', '/harnu:delivery-watchdog'),
      worker('b', '/harnu:delivery-watchdog')
    ])
    const review = createWatchdogReview(w.deps)

    await review.check()
    await review.check()
    expect(w.cards()).toHaveLength(1)
    const [card] = w.cards()
    expect(card).toMatchObject({ kind: 'go_no_go', source: 'watchdogs', lane: 'live' })
    expect(card.askKey).toEqual({ key: 'automations.update.row', params: { n: '2' } })
    expect(card.ask).toBe('2 old delivery watchdogs are no longer needed')

    // Keep them closes the card, removes nothing and records the answer.
    await review.keep()
    expect(w.openCards()).toHaveLength(0)
    expect(w.cards()[0].closedBy).toBe('answered')
    expect(w.removed).toEqual([])
    expect(w.offer()).toMatchObject({ answer: 'keep', answeredAt: NOW })

    // Never filed again: not by this pass, not after a restart that reads the same offer file.
    await review.check()
    await createWatchdogReview(w.deps).check()
    expect(w.cards()).toHaveLength(1)
    expect(w.openCards()).toHaveLength(0)
  })

  it('files nothing when there is no watchdog or Your move is not Live', async () => {
    const none = world([worker('c', 'Summarise the day')])
    await createWatchdogReview(none.deps).check()
    expect(none.cards()).toHaveLength(0)
    expect(none.offer().filedAt).toBeUndefined()

    const off = world([worker('a', '/harnu:delivery-watchdog')], { live: false })
    await createWatchdogReview(off.deps).check()
    expect(off.cards()).toHaveLength(0)
    expect(off.offer().filedAt).toBeUndefined()
  })

  it('a card closed some other way is not filed again', async () => {
    const w = world([worker('a', '/harnu:delivery-watchdog')], {
      offer: { version: 1, filedAt: NOW - 9 * DAY }
    })
    await createWatchdogReview(w.deps).check()
    expect(w.cards()).toHaveLength(0)
  })

  it('closes the open card when the watchdogs are gone', async () => {
    const w = world([worker('a', '/harnu:delivery-watchdog')])
    const review = createWatchdogReview(w.deps)
    await review.check()
    await w.deps.remove('a')
    await review.check()
    expect(w.openCards()).toHaveLength(0)
    expect(w.cards()[0].closedBy).toBe('source-resolved')
  })
})

describe('the watchdog card', () => {
  it('offers Keep them and Review, and nothing that opens a session', async () => {
    const w = world([worker('a', '/harnu:delivery-watchdog')])
    await createWatchdogReview(w.deps).check()
    const [card] = w.cards()
    const view = { ...card, answerable: false, optionDeliverable: [] }
    expect(buttonsFor(view).map((b) => b.action.type)).toEqual([
      'keep-watchdogs',
      'review-watchdogs'
    ])
  })
})

/** The review as `index.ts` wires it, over a real userData dir. */
describe('reads automations', () => {
  let stop: Array<() => void> = []
  afterEach(() => {
    for (const s of stop) s()
    stop = []
  })

  const automation = (id: string, prompt: string, folders: string[]): Record<string, unknown> => ({
    id,
    name: id,
    enabled: false,
    subject: 'alerts',
    origin: { by: 'migrated' },
    triggers: [{ kind: 'interval', everyMinutes: 15 }],
    conditions: [],
    do: { kind: 'prompt', prompt },
    folders,
    mode: 'observe',
    model: 'haiku',
    effort: 'low',
    timeoutSeconds: 300,
    carryLastResult: false,
    ifMissed: 'run-once',
    runOnBoot: false,
    notifyOn: 'silent',
    perFolder: {}
  })

  it('lists watchdogs with their folders, and closes the offer when none is left', async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-watchdog-'))
    const at = (name: string): string => path.join(h.userDataDir, name)
    await fs.writeFile(
      at('automations.json'),
      JSON.stringify({
        version: 1,
        automations: [
          automation('a', '/harnu:delivery-watchdog', ['/org/proj/www', '/org/www']),
          automation('b', '/capy:delivery-watchdog', ['/org/www']),
          automation('c', 'Summarise the day', ['/org/www'])
        ]
      })
    )
    // The old file still names a watchdog the operator removed since: nothing reads it any more.
    await fs.writeFile(
      at('schedulers.json'),
      JSON.stringify({
        version: 1,
        workers: [{ ...worker('gone', '/harnu:delivery-watchdog'), enabled: false }]
      })
    )
    await fs.writeFile(at('your-move-prefs.json'), JSON.stringify({ version: 1, mode: 'live' }))

    vi.resetModules()
    h.ipc.clear()
    const shell = await import('../../src/main/scheduler-shell')
    const wiring = await import('../../src/main/scheduler-ipc')
    const yourMove = await import('../../src/main/your-move/store')
    const store = await yourMove.openYourMoveStore(at('your-move.json'))
    yourMove.setYourMoveStore(store)
    shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
    const review = wiring.registerWatchdogReview()
    stop = [shell.stopSchedulerTicker, wiring.stopWatchdogReview]

    const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
      h.ipc.get(channel)!(null, ...(args as never[])) as Promise<T>
    const offers = (): Array<{ closedAt?: number; closedBy?: string }> =>
      store.state().cards.filter((c) => c.sourceKey === WATCHDOG_SOURCE_KEY)

    const rows = await call<Array<{ id: string; folders: string[] }>>('scheduler:watchdogs:rows')
    expect(rows.map((r) => [r.id, r.folders])).toEqual([
      ['a', ['/org/proj/www', '/org/www']],
      ['b', ['/org/www']]
    ])
    await review.check()
    expect(offers()).toHaveLength(1)
    expect(offers()[0].closedAt).toBeUndefined()

    // P4 S-8: the old `scheduler:delete` is gone; the delete it called is `automations:delete`'s.
    await shell.deleteAutomation('a')
    await shell.deleteAutomation('b')
    await review.check()
    expect(await call('scheduler:watchdogs:rows')).toEqual([])
    expect(offers()).toHaveLength(1)
    expect(offers()[0].closedBy).toBe('source-resolved')
  })

  it('removes ticked watchdogs from the automations store, a times-only one too', async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-watchdog-'))
    const file = path.join(h.userDataDir, 'automations.json')
    const timed = {
      ...automation('timed', '/harnu:delivery-watchdog', ['/org/www']),
      triggers: [{ kind: 'times', days: [1], at: ['09:00'] }]
    }
    await fs.writeFile(
      file,
      JSON.stringify({
        version: 1,
        automations: [automation('a', '/harnu:delivery-watchdog', ['/org/www']), timed]
      })
    )
    vi.resetModules()
    h.ipc.clear()
    const shell = await import('../../src/main/scheduler-shell')
    const wiring = await import('../../src/main/scheduler-ipc')
    shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
    wiring.registerWatchdogReview()
    stop = [shell.stopSchedulerTicker, wiring.stopWatchdogReview]

    await expect(
      h.ipc.get('scheduler:watchdogs:remove')!(null, ['timed', 'a'] as never)
    ).resolves.toEqual({ removed: ['a', 'timed'] })
    const left = JSON.parse(await fs.readFile(file, 'utf8')) as { automations: unknown[] }
    expect(left.automations).toEqual([])
  })
})
