/**
 * T848 / spec 2026-12-02-your-move-by-session S-1: Your move starts from the moment it is switched
 * on. `activeSince` is the cutoff: nothing written before it is judged, a session whose operator
 * last typed before it is not looked at, and the cards opened before it close.
 */
import { appendFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { realTmpdir } from '../helpers/tmp'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const reads = vi.hoisted(() => [] as { file: string; start: number }[])
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const createReadStream = ((file: string, opts?: { start?: number }) => {
    reads.push({ file: String(file), start: opts?.start ?? 0 })
    return actual.createReadStream(file, opts as Parameters<typeof actual.createReadStream>[1])
  }) as typeof actual.createReadStream
  return { ...actual, default: { ...actual, createReadStream }, createReadStream }
})

import {
  closeBeforeCutoff,
  freshCounts,
  type CardSource,
  type CardLane,
  type YourMoveCard
} from '../../src/main/your-move/core'
import { applySavedCutoff, setPrefs, startFresh } from '../../src/main/your-move/cutoff'
import { createInspector, type InspectRequest } from '../../src/main/your-move/inspector'
import type { EnrichOutcome, JudgeOutcome } from '../../src/main/your-move/judge'
import { createOperatorGate } from '../../src/main/your-move/operator'
import { readYourMovePrefs, writeYourMovePrefs } from '../../src/main/your-move/prefs'
import { openYourMoveStore, type YourMoveStore } from '../../src/main/your-move/store'
import { readFrom } from '../../src/main/your-move/transcript'
import { createSystemCards } from '../../src/main/your-move/triggers'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(path.join(realTmpdir(), 'your-move-active-since-'))
  reads.length = 0
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const T0 = Date.parse('2026-12-01T10:00:00.000Z')
const CUT = Date.parse('2026-12-02T14:32:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()

const asst = (text: string, at?: number) => ({
  type: 'assistant',
  entrypoint: 'cli',
  ...(at === undefined ? {} : { timestamp: iso(at) }),
  message: { content: [{ type: 'text', text }] }
})
const operator = (text: string, at?: number) => ({
  type: 'user',
  entrypoint: 'cli',
  origin: { kind: 'human' },
  ...(at === undefined ? {} : { timestamp: iso(at) }),
  message: { content: text }
})
const dispatch = (text: string, at?: number) => operator(`[Harnu · Roadmap dispatch] ${text}`, at)
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'

async function transcript(id: string, rows: unknown[]): Promise<string> {
  const file = path.join(dir, `${id}.jsonl`)
  await writeFile(file, jsonl(rows))
  return file
}

const card = (id: string, over: Partial<YourMoveCard> = {}): YourMoveCard => ({
  id,
  sessionId: 's1',
  folder: '/org/proj/www',
  kind: 'decide',
  ask: 'Pick',
  source: 'judge',
  lane: 'live',
  openedAt: T0,
  updatedAt: T0,
  ...over
})

async function seed(store: YourMoveStore, cards: YourMoveCard[]): Promise<void> {
  await store.transact((s) => ({ next: { ...s, cards }, result: null }))
}

const openIds = (store: YourMoveStore): string[] =>
  store
    .state()
    .cards.filter((c) => c.closedAt === undefined)
    .map((c) => c.id)
    .sort()

interface Rig {
  inspector: ReturnType<typeof createInspector>
  store: YourMoveStore
  detect: ReturnType<typeof vi.fn>
  clock: { now: number }
  cutoff: { since: number | undefined }
}

async function rig(
  opts: {
    hasOperator?: (id: string, file: string, since: number | undefined) => Promise<boolean>
    detect?: (input: string) => Promise<JudgeOutcome>
  } = {}
): Promise<Rig> {
  const store = await openYourMoveStore(path.join(dir, 'your-move.json'))
  const clock = { now: CUT + 60_000 }
  const cutoff: { since: number | undefined } = { since: CUT }
  const detect = vi.fn(
    opts.detect ??
      (async (): Promise<JudgeOutcome> => ({
        ok: true,
        costUsd: 0,
        durationMs: 1,
        verdict: { new: [{ kind: 'decide', ask: 'Pick A or B' }], update: [], close: [] }
      }))
  )
  const enrich = vi.fn(async (): Promise<EnrichOutcome> => ({ ok: false, reason: 'off' }))
  let n = 0
  const inspector = createInspector({
    store,
    read: readFrom,
    detect,
    enrich,
    now: () => clock.now,
    mintId: () => `id${++n}`,
    isBlocked: () => false,
    isArchived: () => false,
    isFolderOff: () => false,
    mode: () => 'live',
    midTurnLive: () => false,
    classify: () => 'interactive',
    activeSince: () => cutoff.since,
    hasOperator: (id, file) =>
      opts.hasOperator ? opts.hasOperator(id, file, cutoff.since) : Promise.resolve(true)
  })
  return { inspector, store, detect, clock, cutoff }
}

const stop = (id: string, file: string): InspectRequest => ({
  sessionId: id,
  folder: '/org/proj/www',
  transcriptPath: file,
  trigger: 'stop'
})

describe('activation', () => {
  const deps = async (now: () => number) => ({
    prefsPath: path.join(dir, 'your-move-prefs.json'),
    store: await openYourMoveStore(path.join(dir, 'your-move.json')),
    now,
    publish: () => undefined
  })

  it('Off to Observe stores activeSince as that moment', async () => {
    const d = await deps(() => CUT)
    const next = await setPrefs(d, { mode: 'observe' })
    expect(next.activeSince).toBe(CUT)
    expect((await readYourMovePrefs(d.prefsPath)).activeSince).toBe(CUT)
  })

  it('Off to Live stores it too, also from an install that never chose a mode', async () => {
    const d = await deps(() => CUT)
    expect((await readYourMovePrefs(d.prefsPath)).mode).toBeUndefined()
    expect((await setPrefs(d, { mode: 'live' })).activeSince).toBe(CUT)
  })

  it('Observe to Live and back leaves it unchanged', async () => {
    let now = CUT
    const d = await deps(() => now)
    await setPrefs(d, { mode: 'observe' })
    now = CUT + 1_000
    expect((await setPrefs(d, { mode: 'live' })).activeSince).toBe(CUT)
    now = CUT + 2_000
    expect((await setPrefs(d, { mode: 'observe' })).activeSince).toBe(CUT)
    now = CUT + 3_000
    expect((await setPrefs(d, { midTurnLive: true })).activeSince).toBe(CUT)
    expect((await readYourMovePrefs(d.prefsPath)).activeSince).toBe(CUT)
  })

  it('Off and on again moves it to the new moment', async () => {
    let now = CUT
    const d = await deps(() => now)
    await setPrefs(d, { mode: 'live' })
    now = CUT + 5_000
    await setPrefs(d, { mode: 'off' })
    expect((await readYourMovePrefs(d.prefsPath)).activeSince).toBe(CUT)
    now = CUT + 9_000
    expect((await setPrefs(d, { mode: 'observe' })).activeSince).toBe(CUT + 9_000)
  })

  it('a patch from the pane cannot set activeSince', async () => {
    const d = await deps(() => CUT)
    await setPrefs(d, { mode: 'live' })
    const next = await setPrefs(d, { activeSince: 1, mode: 'live' })
    expect(next.activeSince).toBe(CUT)
  })

  it('an install already on with no value gets none and closes nothing at start', async () => {
    const d = await deps(() => CUT)
    await writeYourMovePrefs(d.prefsPath, { mode: 'live' })
    await seed(d.store, [card('old', { openedAt: T0 })])
    const prefs = await readYourMovePrefs(d.prefsPath)
    expect(prefs.activeSince).toBeUndefined()
    expect(await applySavedCutoff(d.store, prefs, CUT)).toBe(0)
    expect(openIds(d.store)).toEqual(['old'])
    // a later change that is not an activation adds none either
    expect((await setPrefs(d, { mode: 'observe' })).activeSince).toBeUndefined()
    expect(openIds(d.store)).toEqual(['old'])
  })
})

describe('judge input', () => {
  it('a first sight reads its tail but no entry from before the cutoff', async () => {
    const r = await rig()
    const file = await transcript('s1', [
      operator('OLD-ASK help me', T0),
      asst('OLD-REPLY merge it?', T0 + 1_000),
      operator('NEW-ASK and now?', CUT + 1_000),
      asst('NEW-REPLY pick A or B?', CUT + 2_000)
    ])
    expect(await r.inspector.request(stop('s1', file))).toBe('judged')
    const inputs = r.detect.mock.calls.map((c) => String(c[0])).join('\n')
    expect(inputs).toContain('NEW-REPLY')
    expect(inputs).not.toContain('OLD-ASK')
    expect(inputs).not.toContain('OLD-REPLY')
  })

  it('a read from a cursor drops the entries before the cutoff too', async () => {
    const r = await rig()
    const file = await transcript('s1', [operator('first', T0)])
    const { size } = await stat(file)
    await r.store.transact((s) => ({
      next: { ...s, cursors: { s1: { offset: size, shadowOffset: size, lastInspectedAt: T0 } } },
      result: null
    }))
    await appendFile(
      file,
      jsonl([asst('OLD-REPLY from yesterday', T0 + 5_000), asst('NEW-REPLY today', CUT + 5)])
    )
    expect(await r.inspector.request(stop('s1', file))).toBe('judged')
    const inputs = r.detect.mock.calls.map((c) => String(c[0])).join('\n')
    expect(inputs).toContain('NEW-REPLY')
    expect(inputs).not.toContain('OLD-REPLY')
  })

  it('keeps an entry with no readable timestamp', async () => {
    const r = await rig()
    const file = await transcript('s1', [
      asst('OLD-REPLY', T0),
      asst('UNDATED-REPLY should I ship?'),
      { ...asst('GARBLED-DATE-REPLY'), timestamp: 'not a date' }
    ])
    expect(await r.inspector.request(stop('s1', file))).toBe('judged')
    const inputs = r.detect.mock.calls.map((c) => String(c[0])).join('\n')
    expect(inputs).toContain('UNDATED-REPLY')
    expect(inputs).toContain('GARBLED-DATE-REPLY')
    expect(inputs).not.toContain('OLD-REPLY')
  })

  it('a tail made only of entries before the cutoff is never judged, and its cursor moves', async () => {
    const r = await rig()
    const file = await transcript('s1', [operator('hi', T0), asst('OLD-REPLY q?', T0 + 1)])
    expect(await r.inspector.request(stop('s1', file))).toBe('empty')
    expect(r.detect).not.toHaveBeenCalled()
    expect(r.store.state().cursors.s1?.offset).toBe((await stat(file)).size)
  })

  it('with no cutoff, nothing is dropped (an install already on)', async () => {
    const r = await rig()
    r.cutoff.since = undefined
    const file = await transcript('s1', [asst('OLD-REPLY q?', T0)])
    expect(await r.inspector.request(stop('s1', file))).toBe('judged')
    expect(r.detect.mock.calls.map((c) => String(c[0])).join('\n')).toContain('OLD-REPLY')
  })
})

describe('eligibility', () => {
  it('a session whose operator last typed before the cutoff spawns no judge', async () => {
    const gate = createOperatorGate()
    const r = await rig({ hasOperator: (id, file, since) => gate.has(id, file, since) })
    const file = await transcript('s1', [
      operator('help', T0),
      asst('done', T0 + 1),
      asst('agent work after the cutoff: should I merge?', CUT + 10)
    ])
    expect(await gate.status('s1', file, CUT)).toBe('no')
    expect(await r.inspector.request(stop('s1', file))).toBe('skipped')
    expect(r.detect).not.toHaveBeenCalled()
  })

  it('after the operator types in it again, its next Stop is judged', async () => {
    const gate = createOperatorGate()
    const r = await rig({ hasOperator: (id, file, since) => gate.has(id, file, since) })
    const file = await transcript('s1', [operator('help', T0), asst('old q?', T0 + 1)])
    expect(await r.inspector.request(stop('s1', file))).toBe('skipped')
    await appendFile(file, jsonl([operator('back again', CUT + 100), asst('NEW q?', CUT + 200)]))
    expect(await r.inspector.request(stop('s1', file))).toBe('judged')
    expect(r.detect).toHaveBeenCalled()
  })

  it('without a cutoff, an old operator message still counts', async () => {
    const gate = createOperatorGate()
    const file = await transcript('s1', [operator('help', T0), asst('q?', T0 + 1)])
    expect(await gate.status('s1', file)).toBe('yes')
    expect(await gate.status('s1', file, undefined)).toBe('yes')
  })

  it('a yes is not final once a cutoff exists: a later cutoff asks again', async () => {
    const gate = createOperatorGate()
    const file = await transcript('s1', [dispatch('go', T0), operator('hi', T0 + 1)])
    expect(await gate.status('s1', file)).toBe('yes')
    expect(await gate.status('s1', file, CUT)).toBe('no')
    await appendFile(file, jsonl([operator('again', CUT + 1)]))
    expect(await gate.status('s1', file, CUT)).toBe('yes')
  })

  it('a first human entry after the cutoff counts unless Harnu spawned the session for an agent', async () => {
    const file = await transcript('s1', [operator('do the thing', CUT + 5)])
    expect(await createOperatorGate().status('s1', file, CUT)).toBe('yes')
    const agentGate = createOperatorGate({ agentSpawned: async () => true })
    expect(await agentGate.status('s1', file, CUT)).toBe('no')
  })

  it('a first human entry before the cutoff does not count', async () => {
    const file = await transcript('s1', [operator('do the thing', T0)])
    expect(await createOperatorGate().status('s1', file, CUT)).toBe('no')
  })

  it('an operator entry with no readable timestamp counts (a false alarm beats a miss)', async () => {
    const file = await transcript('s1', [dispatch('go', T0), operator('undated')])
    expect(await createOperatorGate().status('s1', file, CUT)).toBe('yes')
  })

  it('an unreadable transcript is unknown, not no', async () => {
    const gate = createOperatorGate()
    expect(await gate.status('x', path.join(dir, 'gone.jsonl'), CUT)).toBe('unknown')
  })
})

describe('incremental read', () => {
  const startsFor = (file: string): number[] =>
    reads.filter((r) => r.file === file).map((r) => r.start)

  it('reads only the bytes appended since the last check of that transcript', async () => {
    const gate = createOperatorGate()
    const file = await transcript('s1', [operator('hi', T0), asst('x'.repeat(5_000), T0 + 1)])
    const first = (await stat(file)).size
    expect(await gate.status('s1', file, CUT)).toBe('no')
    expect(startsFor(file)).toEqual([0])

    await appendFile(file, jsonl([asst('more agent work', CUT + 1)]))
    const second = (await stat(file)).size
    expect(await gate.status('s1', file, CUT)).toBe('no')
    expect(startsFor(file)).toEqual([0, first])

    await appendFile(file, jsonl([operator('back', CUT + 2)]))
    expect(await gate.status('s1', file, CUT)).toBe('yes')
    expect(startsFor(file)).toEqual([0, first, second])

    // nothing appended: nothing before the end is read again
    expect(await gate.status('s1', file, CUT)).toBe('yes')
    for (const start of startsFor(file).slice(3)) expect(start).toBeGreaterThanOrEqual(second)
  })

  it('a cutoff moved after a yes reads on from where the last check stopped', async () => {
    const gate = createOperatorGate()
    const file = await transcript('s1', [dispatch('go', T0), operator('hi', T0 + 1)])
    expect(await gate.status('s1', file)).toBe('yes')
    const size = (await stat(file)).size
    expect(await gate.status('s1', file, CUT)).toBe('no')
    expect(
      startsFor(file)
        .slice(1)
        .every((s) => s >= size)
    ).toBe(true)
  })

  it('a session checked by many Stops at once is read once', async () => {
    const gate = createOperatorGate()
    const file = await transcript('s1', [operator('hi', T0)])
    await Promise.all([1, 2, 3, 4].map(() => gate.status('s1', file, CUT)))
    expect(startsFor(file)).toEqual([0])
  })
})

describe('closing', () => {
  const SOURCES: CardSource[] = ['judge', 'verb', 'death', 'judge-failure', 'mission', 'human-gate']
  const LANES: CardLane[] = ['live', 'observe', 'mid-turn']
  const grid = (): YourMoveCard[] =>
    SOURCES.flatMap((source) =>
      LANES.flatMap((lane) => [
        card(`${source}-${lane}-old`, { source, lane, openedAt: T0, updatedAt: CUT + 99 }),
        card(`${source}-${lane}-new`, { source, lane, openedAt: CUT + 1, updatedAt: CUT + 1 })
      ])
    )

  it('closes judge, verb, death and judge-failure cards opened before it in every lane', () => {
    const before = { version: 1 as const, cards: grid(), cursors: {} }
    const after = closeBeforeCutoff(before, CUT, CUT + 500)
    for (const c of after.cards) {
      const cut = ['judge', 'verb', 'death', 'judge-failure'].includes(c.source)
      if (cut && c.id.endsWith('-old')) {
        expect(c, c.id).toMatchObject({ closedAt: CUT + 500, closedBy: 'fresh-start' })
      } else {
        expect(c.closedAt, c.id).toBeUndefined()
      }
    }
    expect(before.cards.every((c) => c.closedAt === undefined)).toBe(true)
  })

  it('keeps a card already closed as it was', () => {
    const s = {
      version: 1 as const,
      cards: [card('done', { closedAt: T0 + 5, closedBy: 'answered' })],
      cursors: {}
    }
    expect(closeBeforeCutoff(s, CUT, CUT + 1)).toBe(s)
  })

  it('counts what Start fresh would close, the sessions they come from, and what stays', () => {
    const s = {
      version: 1 as const,
      cards: [
        card('a', { sessionId: 's1' }),
        card('b', { sessionId: 's1', source: 'verb', lane: 'observe' }),
        card('c', { sessionId: 's2', source: 'death' }),
        card('d', { sessionId: 's3', source: 'mission' }),
        card('e', { sessionId: 's4', source: 'human-gate' }),
        card('f', { sessionId: 's5', closedAt: T0, closedBy: 'answered' })
      ],
      cursors: {}
    }
    expect(freshCounts(s, CUT)).toEqual({ close: 3, sessions: 2, keep: 2 })
  })

  it('Start fresh stores the cutoff and closes the cards in one go', async () => {
    const store = await openYourMoveStore(path.join(dir, 'your-move.json'))
    const prefsPath = path.join(dir, 'your-move-prefs.json')
    await writeYourMovePrefs(prefsPath, { mode: 'live' })
    await seed(store, [
      card('judge-old'),
      card('mission-old', { source: 'mission' }),
      card('gate-old', { source: 'human-gate' })
    ])
    const published: (number | undefined)[] = []
    const out = await startFresh({
      prefsPath,
      store,
      now: () => CUT,
      publish: (p) => published.push(p.activeSince)
    })
    expect(out.closed).toBe(1)
    expect(out.prefs.activeSince).toBe(CUT)
    expect(published[0]).toBe(CUT)
    expect((await readYourMovePrefs(prefsPath)).activeSince).toBe(CUT)
    expect(openIds(store)).toEqual(['gate-old', 'mission-old'])
    expect(store.state().cards.find((c) => c.id === 'judge-old')?.closedBy).toBe('fresh-start')
  })

  it('switching Your move on closes the cards opened while it was off', async () => {
    const store = await openYourMoveStore(path.join(dir, 'your-move.json'))
    const prefsPath = path.join(dir, 'your-move-prefs.json')
    await seed(store, [card('judge-old'), card('mission-old', { source: 'mission' })])
    await setPrefs({ prefsPath, store, now: () => CUT, publish: () => undefined }, { mode: 'live' })
    expect(openIds(store)).toEqual(['mission-old'])
  })
})

describe('races', () => {
  it('a judge run in flight when activeSince moves files no card, and its cursor still advances', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const r = await rig({
      detect: async () => {
        await gate
        return {
          ok: true,
          costUsd: 0,
          durationMs: 1,
          verdict: { new: [{ kind: 'decide', ask: 'Pick A or B' }], update: [], close: [] }
        }
      }
    })
    const file = await transcript('s1', [operator('hi', CUT + 10), asst('q?', CUT + 20)])
    const run = r.inspector.request(stop('s1', file))
    await vi.waitFor(() => expect(r.detect).toHaveBeenCalled())
    // the operator presses Start fresh while the judge runs
    r.clock.now += 5_000
    r.cutoff.since = r.clock.now
    release()
    await run
    expect(r.store.state().cards).toEqual([])
    expect(r.store.state().cursors.s1?.offset).toBe((await stat(file)).size)
  })

  it('a run that starts after the cutoff files as usual', async () => {
    const r = await rig()
    const file = await transcript('s1', [operator('hi', CUT + 10), asst('q?', CUT + 20)])
    expect(await r.inspector.request(stop('s1', file))).toBe('judged')
    expect(r.store.state().cards).toHaveLength(1)
  })

  it('a cutoff saved before a crash closes its cards at the next start', async () => {
    const prefsPath = path.join(dir, 'your-move-prefs.json')
    const statePath = path.join(dir, 'your-move.json')
    // the run that crashed: the cutoff is on disk, the cards were never closed
    await writeYourMovePrefs(prefsPath, { mode: 'live', activeSince: CUT })
    await seed(await openYourMoveStore(statePath), [
      card('judge-old'),
      card('verb-old', { source: 'verb' }),
      card('judge-new', { openedAt: CUT + 1 }),
      card('mission-old', { source: 'mission' })
    ])
    // the next start
    const store = await openYourMoveStore(statePath)
    const prefs = await readYourMovePrefs(prefsPath)
    expect(await applySavedCutoff(store, prefs, CUT + 9_000)).toBe(2)
    expect(openIds(store)).toEqual(['judge-new', 'mission-old'])
    expect(await applySavedCutoff(store, prefs, CUT + 9_500)).toBe(0)
  })

  /** A store whose write fails whenever it would close a card: the disk gives out mid-way. */
  const failingClose = (store: YourMoveStore): YourMoveStore => ({
    ...store,
    state: () => store.state(),
    onChange: (cb) => store.onChange(cb),
    transact: (decide) =>
      store.transact((s) => {
        const out = decide(s)
        if (out.next.cards.some((c) => c.closedBy === 'fresh-start')) {
          throw new Error('disk full')
        }
        return out
      })
  })

  it('switching on drops every cursor even when closing the old cards fails', async () => {
    const prefsPath = path.join(dir, 'your-move-prefs.json')
    const store = await openYourMoveStore(path.join(dir, 'your-move.json'))
    await store.transact((s) => ({
      next: {
        ...s,
        cards: [card('judge-old')],
        cursors: { s1: { offset: 10, lastInspectedAt: T0 } }
      },
      result: null
    }))
    const deps = { prefsPath, store: failingClose(store), now: () => CUT, publish: () => undefined }
    await expect(setPrefs(deps, { mode: 'live' })).rejects.toThrow('disk full')
    // the cutoff is saved, so the next start closes the cards; the days spent Off are never read
    expect((await readYourMovePrefs(prefsPath)).activeSince).toBe(CUT)
    expect(store.state().cursors).toEqual({})
    expect(await applySavedCutoff(store, await readYourMovePrefs(prefsPath), CUT + 1)).toBe(1)
  })

  it('Start fresh that cannot close the cards leaves the cutoff where it was', async () => {
    const prefsPath = path.join(dir, 'your-move-prefs.json')
    const store = await openYourMoveStore(path.join(dir, 'your-move.json'))
    await writeYourMovePrefs(prefsPath, { mode: 'live', activeSince: T0 })
    await seed(store, [card('judge-old', { openedAt: T0 + 1 })])
    const published: (number | undefined)[] = []
    await expect(
      startFresh({
        prefsPath,
        store: failingClose(store),
        now: () => CUT,
        publish: (p) => published.push(p.activeSince)
      })
    ).rejects.toThrow('disk full')
    // "Not saved" is what the pane says: nothing moved
    expect((await readYourMovePrefs(prefsPath)).activeSince).toBe(T0)
    expect(published.at(-1)).toBe(T0)
    expect(openIds(store)).toEqual(['judge-old'])
  })

  it('undoing a Start fresh never writes defaults over prefs it cannot read', async () => {
    const prefsPath = path.join(dir, 'your-move-prefs.json')
    const store = await openYourMoveStore(path.join(dir, 'your-move.json'))
    await writeYourMovePrefs(prefsPath, {
      mode: 'live',
      disabledFolders: ['/org/www'],
      activeSince: T0
    })
    await seed(store, [card('judge-old', { openedAt: T0 + 1 })])
    const broken: YourMoveStore = {
      ...store,
      state: () => store.state(),
      onChange: (cb) => store.onChange(cb),
      // the close fails, and the prefs file reads back as garbage at that moment
      transact: async () => {
        await writeFile(prefsPath, '{ not json')
        throw new Error('disk full')
      }
    }
    await expect(
      startFresh({ prefsPath, store: broken, now: () => CUT, publish: () => undefined })
    ).rejects.toThrow('disk full')
    const after = await readYourMovePrefs(prefsPath)
    expect(after.mode).toBe('live')
    expect(after.disabledFolders).toEqual(['/org/www'])
    expect(after.activeSince).toBe(T0)
  })

  it('Start fresh that cannot close the cards on an install with no cutoff leaves none', async () => {
    const prefsPath = path.join(dir, 'your-move-prefs.json')
    const store = await openYourMoveStore(path.join(dir, 'your-move.json'))
    await writeYourMovePrefs(prefsPath, { mode: 'live' })
    await seed(store, [card('judge-old')])
    const published: (number | undefined)[] = []
    await expect(
      startFresh({
        prefsPath,
        store: failingClose(store),
        now: () => CUT,
        publish: (p) => published.push(p.activeSince)
      })
    ).rejects.toThrow('disk full')
    expect((await readYourMovePrefs(prefsPath)).activeSince).toBeUndefined()
    expect(published.at(-1)).toBeUndefined()
  })

  // Delta 1: a run that FAILS is a failure exit too. Wired as ipc.ts wires it: the inspector's
  // onFailure files a "Could not check this session" card through the system cards.
  async function failRig(
    detect: (input: string) => Promise<JudgeOutcome>,
    hooks: { hasOperator?: () => Promise<boolean>; read?: typeof readFrom } = {}
  ) {
    const store = await openYourMoveStore(path.join(dir, 'your-move.json'))
    const clock = { now: CUT + 60_000 }
    const cutoff: { since: number | undefined } = { since: CUT }
    const write = { broken: false }
    const inspectorStore: YourMoveStore = {
      ...store,
      state: () => store.state(),
      onChange: (cb) => store.onChange(cb),
      transact: (decide) =>
        write.broken ? Promise.reject(new Error('disk full')) : store.transact(decide)
    }
    let n = 0
    const failures: string[] = []
    const system = createSystemCards({
      store,
      mode: () => 'live',
      lane: () => 'live',
      eligible: async () => true,
      locate: async () => null,
      resolveFolder: async () => null,
      read: readFrom,
      mintId: () => `sys${++n}`,
      now: () => clock.now
    })
    const judge = vi.fn(detect)
    const inspector = createInspector({
      store: inspectorStore,
      read: hooks.read ?? readFrom,
      detect: judge,
      enrich: vi.fn(async (): Promise<EnrichOutcome> => ({ ok: false, reason: 'off' })),
      now: () => clock.now,
      mintId: () => `id${++n}`,
      isBlocked: () => false,
      isArchived: () => false,
      isFolderOff: () => false,
      mode: () => 'live',
      midTurnLive: () => false,
      classify: () => 'interactive',
      activeSince: () => cutoff.since,
      hasOperator: hooks.hasOperator ?? (async () => true),
      onFailure: (req, reason) => {
        failures.push(reason)
        system.onInspectFailure(req, reason)
      },
      onSuccess: (req) => system.onInspectSuccess(req)
    })
    return { inspector, store, system, clock, cutoff, write, failures, judge }
  }

  const gated = <T>(value: T) => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    return { release, run: async (): Promise<T> => (await gate, value) }
  }
  const judgeFailed = { ok: false, reason: 'judge timed out' } as unknown as JudgeOutcome
  const judgeAsks: JudgeOutcome = {
    ok: true,
    costUsd: 0,
    durationMs: 1,
    verdict: { new: [{ kind: 'decide', ask: 'Pick A or B' }], update: [], close: [] }
  }

  it('a judge run in flight when activeSince moves files no card when the judge fails', async () => {
    const g = gated(judgeFailed)
    const r = await failRig(g.run)
    const file = await transcript('s1', [operator('hi', CUT + 10), asst('q?', CUT + 20)])
    const run = r.inspector.request(stop('s1', file))
    await vi.waitFor(() => expect(r.judge).toHaveBeenCalled())
    r.clock.now += 5_000
    r.cutoff.since = r.clock.now
    g.release()
    expect(await run).toBe('failed')
    await r.system.idle()
    expect(r.failures).toEqual([])
    expect(r.store.state().cards).toEqual([])
  })

  it('a judge run in flight when activeSince moves files no card when the store write fails', async () => {
    const g = gated(judgeAsks)
    const r = await failRig(g.run)
    const file = await transcript('s1', [operator('hi', CUT + 10), asst('q?', CUT + 20)])
    const run = r.inspector.request(stop('s1', file))
    await vi.waitFor(() => expect(r.judge).toHaveBeenCalled())
    r.clock.now += 5_000
    r.cutoff.since = r.clock.now
    r.write.broken = true
    g.release()
    expect(await run).toBe('failed')
    await r.system.idle()
    expect(r.failures).toEqual([])
    expect(r.store.state().cards).toEqual([])
  })

  it('a failed run that started after the cutoff still files its card', async () => {
    const r = await failRig(async () => judgeFailed)
    const file = await transcript('s1', [operator('hi', CUT + 10), asst('q?', CUT + 20)])
    expect(await r.inspector.request(stop('s1', file))).toBe('failed')
    await r.system.idle()
    expect(r.failures).toEqual(['judge timed out'])
    expect(r.store.state().cards.map((c) => [c.source, c.closedAt])).toEqual([
      ['judge-failure', undefined]
    ])
  })

  it('a store write that fails after the cutoff, in a run that started after it, still files', async () => {
    const r = await failRig(async () => judgeAsks)
    const file = await transcript('s1', [operator('hi', CUT + 10), asst('q?', CUT + 20)])
    r.write.broken = true
    expect(await r.inspector.request(stop('s1', file))).toBe('failed')
    await r.system.idle()
    expect(r.failures).toHaveLength(1)
    expect(r.store.state().cards.map((c) => c.source)).toEqual(['judge-failure'])
  })

  it('a judge failure in flight when activeSince moves leaves its segment behind the cursor', async () => {
    const g = gated(judgeFailed)
    const r = await failRig(g.run)
    // no timestamp: the cutoff filter keeps it, so only the cursor stops it being judged later
    const file = await transcript('s1', [operator('hi', CUT + 10), asst('old question?')])
    const run = r.inspector.request(stop('s1', file))
    await vi.waitFor(() => expect(r.judge).toHaveBeenCalled())
    r.clock.now += 5_000
    r.cutoff.since = r.clock.now
    g.release()
    await run
    expect(r.store.state().cursors.s1?.offset).toBe((await stat(file)).size)
    // the next turn is judged on its own: the old segment is not read again as new
    r.judge.mockImplementation(async () => judgeAsks)
    await appendFile(
      file,
      jsonl([operator('next', r.clock.now + 10), asst('new?', r.clock.now + 20)])
    )
    r.clock.now += 1_000
    expect(await r.inspector.request(stop('s1', file))).toBe('judged')
    const input = String(r.judge.mock.calls.at(-1)?.[0])
    expect(input).toContain('new?')
    expect(input).not.toContain('old question?')
  })

  // Delta 2 (F-5): the cutoff can move between a run's start and its read, so an overtaken run
  // can hold text written after the cutoff. It must never move a cursor past that text.
  const held = () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    return { release, wait: () => gate }
  }

  for (const judgeFails of [false, true]) {
    it(`an overtaken run whose judge ${judgeFails ? 'fails' : 'answers'} leaves a question written after the cutoff to the next Stop`, async () => {
      const check = held()
      let started!: () => void
      const checking = new Promise<void>((r) => (started = r))
      const r = await failRig(async () => (judgeFails ? judgeFailed : judgeAsks), {
        hasOperator: async () => {
          started()
          await check.wait()
          return true
        }
      })
      const file = await transcript('s1', [operator('hi', CUT + 10), asst('old?', CUT + 20)])
      const run = r.inspector.request(stop('s1', file))
      await checking
      // Start fresh while the run waits on the operator check, then a new question lands
      r.clock.now += 5_000
      r.cutoff.since = r.clock.now
      r.clock.now += 1_000
      await appendFile(file, jsonl([asst('NEW question after the cutoff?', r.clock.now)]))
      check.release()
      await run
      await r.system.idle()
      expect(r.store.state().cards).toEqual([])
      expect(r.failures).toEqual([])
      // the next Stop, from a run that starts after the cutoff, judges the new question
      r.judge.mockClear()
      r.judge.mockImplementation(async () => judgeAsks)
      expect(await r.inspector.request(stop('s1', file))).toBe('judged')
      expect(String(r.judge.mock.calls.at(-1)?.[0])).toContain('NEW question after the cutoff?')
      expect(String(r.judge.mock.calls.at(-1)?.[0])).not.toContain('old?')
      expect(r.store.state().cards.filter((c) => c.closedAt === undefined)).toHaveLength(1)
    })
  }

  it('an overtaken mid-turn run leaves the shadow cursor before a question written after the cutoff', async () => {
    const r = await failRig(async () => judgeAsks)
    const file = await transcript('s1', [operator('hi', CUT + 10), asst('old?', CUT + 20)])
    // a Stop before the cutoff moves sets both cursors
    expect(await r.inspector.request(stop('s1', file))).toBe('judged')
    const before = r.store.state().cursors.s1
    const again = held()
    let startedAgain!: () => void
    const checkingAgain = new Promise<void>((res) => (startedAgain = res))
    r.judge.mockClear()
    const mid = createInspector({
      store: r.store,
      read: readFrom,
      detect: r.judge,
      enrich: vi.fn(async (): Promise<EnrichOutcome> => ({ ok: false, reason: 'off' })),
      now: () => r.clock.now,
      mintId: () => 'mid1',
      isBlocked: () => false,
      isArchived: () => false,
      isFolderOff: () => false,
      mode: () => 'live',
      midTurnLive: () => false,
      classify: () => 'interactive',
      activeSince: () => r.cutoff.since,
      hasOperator: async () => {
        startedAgain()
        await again.wait()
        return true
      }
    })
    const run = mid.request({ ...stop('s1', file), trigger: 'mid-turn' })
    await checkingAgain
    r.clock.now += 5_000
    r.cutoff.since = r.clock.now
    r.clock.now += 1_000
    await appendFile(file, jsonl([asst('NEW mid-turn question?', r.clock.now)]))
    again.release()
    await run
    expect(r.store.state().cursors.s1?.shadowOffset).toBe(before?.shadowOffset)
    expect(r.store.state().cursors.s1?.offset).toBe(before?.offset)
  })

  // Proof gap (F-1): the other failure exits of a run the cutoff overtook file no card either.
  const overtaken = async (
    exit: 'crash' | 'eligibility' | 'read'
  ): Promise<{ outcome: string; failures: string[]; cards: number }> => {
    const g = held()
    let started!: () => void
    const reached = new Promise<void>((res) => (started = res))
    const stopHere = async () => {
      started()
      await g.wait()
    }
    const r = await failRig(
      async () => {
        if (exit === 'crash') {
          await stopHere()
          throw new Error('boom')
        }
        return judgeAsks
      },
      {
        hasOperator: async () => {
          if (exit !== 'eligibility') return true
          await stopHere()
          throw new Error('EACCES')
        },
        read: async (...a: Parameters<typeof readFrom>) => {
          if (exit !== 'read') return readFrom(...a)
          await stopHere()
          throw new Error('EIO')
        }
      }
    )
    const file = await transcript('s1', [operator('hi', CUT + 10), asst('q?', CUT + 20)])
    const run = r.inspector.request(stop('s1', file))
    await reached
    r.clock.now += 5_000
    r.cutoff.since = r.clock.now
    g.release()
    const outcome = await run
    await r.system.idle()
    return { outcome, failures: r.failures, cards: r.store.state().cards.length }
  }

  for (const exit of ['crash', 'eligibility', 'read'] as const) {
    it(`a run the cutoff overtook files no card when it fails at ${exit === 'read' ? 'an unreadable transcript' : exit === 'crash' ? 'a crash' : 'the eligibility check'}`, async () => {
      expect(await overtaken(exit)).toEqual({ outcome: 'failed', failures: [], cards: 0 })
    })
  }
})
