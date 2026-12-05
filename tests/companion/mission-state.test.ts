/**
 * T589: the feed that keeps a session's quiet rows in step with its missions. It re-reads the missions
 * of every live, enabled binding on a poll, sends `mission.state` when what the card draws changed
 * (debounced), sends it again at a hello, and stops when the binding ends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import {
  createMissionStateFeed,
  readViewsFromRecords
} from '../../src/main/companion/mission-state'
import {
  reportedUnreadableMissionFiles,
  resetUnreadableMissionFiles
} from '../../src/main/missions/store'
import { MISSION_DEBOUNCE_MS, MISSION_POLL_MS } from '../../src/main/companion/contract'
import type { BindingView } from '../../src/main/companion/session-table'
import { realTmpdir } from '../helpers/tmp'

const SID = '19cc0181-9f04-41a9-b93a-18231ee36b64'

const binding = (over: Partial<BindingView> = {}): BindingView =>
  ({
    key: 1,
    owner: { kind: 'pty', sessionKey: 'k1' },
    trust: 'operator',
    sid: SID,
    sessionKey: 'k1',
    cwd: '/work/acme/www',
    profile: 'interactive',
    cliVersion: '2.1.312',
    modVersion: '0.1.0',
    declared: ['ui.quietRows'],
    enabled: ['sense.identity', 'act.channel', 'ui.quietRows'],
    proven: [],
    lease: 'live',
    state: 'bound',
    helloAfterSpawnMs: 100,
    ...over
  }) as BindingView

const mission = (over: Record<string, unknown> = {}) => ({
  mission: {
    id: 'mnt-7be1529e',
    owner: { sessionId: SID },
    steps: [{ id: 'stp-2', title: 'phase A', kind: 'custom', links: [], blockers: [] }],
    blockers: []
  },
  title: 'Acme content migration',
  progress: {
    total: 1,
    current: { from: 1, to: 1 },
    allDone: false,
    done: 0,
    verified: 0,
    states: { 'stp-2': 'running' },
    leftBehind: [],
    unprovable: [],
    computedAt: 'x'
  },
  derived: { steps: [] },
  you: [],
  ...over
})

function rig() {
  type Fn = (...a: never[]) => void
  const handlers: Record<string, Fn[]> = {}
  const bus = {
    on: (name: string, fn: Fn) => {
      ;(handlers[name] ??= []).push(fn)
      return () => undefined
    }
  }
  let changeFn: ((b: BindingView) => void) | null = null
  const host = {
    bus,
    onBindingChange: (fn: (b: BindingView) => void) => {
      changeFn = fn
      return () => undefined
    }
  }
  const views = { current: [mission()] as unknown[] }
  const unreadable = { current: [] as string[] }
  const listViews = vi.fn(async (_folders: readonly string[], _sessions: readonly string[]) => ({
    views: views.current,
    unreadable: unreadable.current
  }))
  const sent: { sid: string; args: { missions: { id: string; title: string }[] } }[] = []
  const send = vi.fn((req: { sid: string; args: never }) => {
    sent.push(req as never)
    return { ok: true } as const
  })
  const feed = createMissionStateFeed({
    host: host as never,
    listViews: listViews as never,
    send: send as never,
    log: () => undefined
  })
  const emit = (name: string, ...a: unknown[]) =>
    (handlers[name] ?? []).forEach((fn) => (fn as (...x: unknown[]) => void)(...a))
  return {
    feed,
    emit,
    views,
    unreadable,
    listViews,
    sent,
    send,
    change: (b: BindingView) => changeFn?.(b)
  }
}

const flush = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms)
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('the mission state feed', () => {
  it('sends a session its missions at its hello, after the debounce', async () => {
    const r = rig()
    r.emit('hello', binding(), 'spawn')
    await flush(MISSION_DEBOUNCE_MS - 1)
    expect(r.sent).toHaveLength(0)
    await flush(5)
    expect(r.sent).toHaveLength(1)
    expect(r.sent[0].sid).toBe(SID)
    expect(r.sent[0].args.missions.map((m) => m.id)).toEqual(['mnt-7be1529e'])
    expect(r.listViews).toHaveBeenCalledWith(['/work/acme/www'], [SID])
    r.feed.dispose()
  })

  it('sends nothing to a session with no mission of its own', async () => {
    const r = rig()
    r.views.current = [
      mission({ mission: { ...mission().mission, owner: { sessionId: 'someone-else' } } })
    ]
    r.emit('hello', binding(), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + MISSION_POLL_MS)
    expect(r.sent).toHaveLength(0)
    r.feed.dispose()
  })

  it('re-reads on a poll and sends only when what the card draws changed', async () => {
    const r = rig()
    r.emit('hello', binding(), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(1)
    await flush(MISSION_POLL_MS + MISSION_DEBOUNCE_MS + 5) // same state: quiet
    expect(r.sent).toHaveLength(1)
    r.views.current = [
      mission({
        progress: {
          ...mission().progress,
          current: { from: 1, to: 1 },
          states: { 'stp-2': 'verified' },
          done: 1,
          verified: 1
        }
      })
    ]
    await flush(MISSION_POLL_MS + MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(2)
    r.feed.dispose()
  })

  it('a hello again (a reload, a resume) sends the state again, even when nothing changed', async () => {
    const r = rig()
    r.emit('hello', binding(), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + 5)
    r.emit('hello', binding(), 'resume')
    await flush(MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(2)
    r.feed.dispose()
  })

  it('tells the mod when its last mission is gone, so no stale card is drawn', async () => {
    const r = rig()
    r.emit('hello', binding(), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + 5)
    r.views.current = []
    await flush(MISSION_POLL_MS + MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(2)
    expect(r.sent[1].args.missions).toEqual([])
    await flush(MISSION_POLL_MS * 2) // and then nothing more
    expect(r.sent).toHaveLength(2)
    r.feed.dispose()
  })

  it('ignores a binding that is not interactive, has no feature, or has lost its lease', async () => {
    const r = rig()
    r.emit('hello', binding({ profile: 'external', key: 2 }), 'spawn')
    r.emit('hello', binding({ profile: 'headless', key: 3 }), 'spawn')
    r.emit('hello', binding({ enabled: ['sense.identity', 'act.channel'], key: 4 }), 'spawn')
    r.emit('hello', binding({ lease: 'lost', key: 5 }), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + MISSION_POLL_MS)
    expect(r.sent).toHaveLength(0)
    expect(r.listViews).not.toHaveBeenCalled()
    r.feed.dispose()
  })

  it('stops reading when the binding ends, and when the feed is disposed', async () => {
    const r = rig()
    r.emit('hello', binding(), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + 5)
    r.emit('end', binding({ state: 'ended' }))
    const calls = r.listViews.mock.calls.length
    await flush(MISSION_POLL_MS * 3)
    expect(r.listViews.mock.calls.length).toBe(calls)
    r.emit('hello', binding(), 'resume')
    r.feed.dispose()
    const after = r.listViews.mock.calls.length
    await flush(MISSION_POLL_MS * 3)
    expect(r.listViews.mock.calls.length).toBe(after)
  })

  it('a read that fails changes nothing and is tried again on the next poll', async () => {
    const r = rig()
    r.listViews.mockRejectedValueOnce(new Error('disk'))
    r.emit('hello', binding(), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(0)
    await flush(MISSION_POLL_MS + MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(1)
    r.feed.dispose()
  })

  it('a send the channel refuses is not recorded as sent: the next poll tries again', async () => {
    const r = rig()
    r.send.mockReturnValueOnce({ ok: false, reason: 'QUEUE_FULL' } as never)
    r.emit('hello', binding(), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + 5)
    expect(r.send).toHaveBeenCalledTimes(1)
    await flush(MISSION_POLL_MS + MISSION_DEBOUNCE_MS + 5)
    expect(r.send).toHaveBeenCalledTimes(2)
    r.feed.dispose()
  })

  it('reads each folder once per pass, however many sessions are in it', async () => {
    const r = rig()
    r.emit('hello', binding({ key: 1 }), 'spawn')
    r.emit('hello', binding({ key: 2, sid: 'other-session' }), 'spawn')
    await flush(5)
    expect(r.listViews).toHaveBeenCalledTimes(1)
    r.feed.dispose()
  })

  it('asks for the missions of the sessions in a folder only, so a folder with none costs no derive (T589 review #5)', async () => {
    const r = rig()
    r.emit('hello', binding({ key: 1 }), 'spawn')
    r.emit('hello', binding({ key: 2, sid: 'other-session' }), 'spawn')
    r.emit('hello', binding({ key: 3, sid: 'third', cwd: '/work/else' }), 'spawn')
    await flush(5)
    const calls = r.listViews.mock.calls.map(([f, s]) => [[...f], [...s].sort()])
    expect(calls).toContainEqual([['/work/acme/www'], [SID, 'other-session'].sort()])
    expect(calls).toContainEqual([['/work/else'], ['third']])
    r.feed.dispose()
  })

  it('never tells a session it has no missions because a mission file could not be read (T589 review #1)', async () => {
    const r = rig()
    r.emit('hello', binding(), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(1)
    r.views.current = [] // the file failed to parse: the read says nothing about this mission
    r.unreadable.current = ['mnt-7be1529e-acme.md']
    await flush(MISSION_POLL_MS + MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(1) // not an empty push
    r.unreadable.current = [] // readable again, and really gone
    await flush(MISSION_POLL_MS + MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(2)
    expect(r.sent[1].args.missions).toEqual([])
    r.feed.dispose()
  })

  it('an unreadable file elsewhere does not hold back the missions that did read (T589 review #1)', async () => {
    const r = rig()
    r.emit('hello', binding(), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + 5)
    r.unreadable.current = ['broken.md']
    r.views.current = [mission({ title: 'Acme migration, renamed' })]
    await flush(MISSION_POLL_MS + MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(2)
    expect(r.sent[1].args.missions[0].title).toBe('Acme migration, renamed')
    r.feed.dispose()
  })

  it('a pending push is dropped when a later read finds the state the mod already holds (T589 review #2)', async () => {
    const r = rig()
    r.emit('hello', binding({ key: 1 }), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(1)
    // a change is read and its push armed ...
    r.views.current = [mission({ title: 'a state that was superseded' })]
    r.emit('hello', binding({ key: 2, sid: 'other-session' }), 'spawn') // another session says hello: a read
    await flush(5)
    // ... and before it fires, the state reverts to what the mod holds and is read again
    r.views.current = [mission()]
    r.emit('hello', binding({ key: 3, sid: 'third-session' }), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + 5)
    const titles = r.sent.filter((x) => x.sid === SID).map((x) => x.args.missions[0].title)
    expect(titles).not.toContain('a state that was superseded')
    r.feed.dispose()
  })

  it('a hello after a lease loss in the same boot clears a mission that closed meanwhile (T589 delta 3)', async () => {
    const r = rig()
    r.emit('hello', binding(), 'spawn')
    await flush(MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(1)
    r.emit('lease', binding({ lease: 'lost' })) // the feed forgets the binding ...
    r.views.current = [] // ... the mission closes meanwhile ...
    r.emit('hello', binding(), 'resume') // ... and the mod, which still holds it, says hello again
    await flush(MISSION_DEBOUNCE_MS + 5)
    expect(r.sent).toHaveLength(2)
    expect(r.sent[1].args.missions).toEqual([]) // an empty snapshot is right here
    r.feed.dispose()
  })

  it('a binding that never held a mission still hears nothing at a hello, even after a lease loss', async () => {
    const r = rig()
    r.views.current = []
    r.emit('hello', binding(), 'spawn')
    r.emit('lease', binding({ lease: 'lost' }))
    r.emit('hello', binding(), 'resume')
    await flush(MISSION_DEBOUNCE_MS + MISSION_POLL_MS)
    expect(r.sent).toHaveLength(0)
    r.feed.dispose()
  })
})

// ---- Missions v4 S-40 (Decision 12): a record file the companion could not read is named, never skipped ------

describe('readViewsFromRecords — an unreadable record file is named to the app', () => {
  const LEADER = '3f1c9a52-7d4e-4b8a-9c21-5e6a0b7d8f10' // the leader of the frozen v3 fixture below
  const BAD = 'mnt-0badc0de-broken.md'
  let root = ''

  beforeEach(() => {
    resetUnreadableMissionFiles()
    root = mkdtempSync(path.join(realTmpdir(), 'harnu-s40-companion-'))
    mkdirSync(path.join(root, '.git'))
    mkdirSync(path.join(root, '.harnu', 'missions'), { recursive: true })
    writeFileSync(
      path.join(root, '.harnu', 'missions', 'mnt-5c0de001-modern-active.md'),
      readFileSync(
        path.join(
          __dirname,
          '..',
          'fixtures',
          'missions-v4-compat',
          'missions',
          'mnt-5c0de001-modern-active.md'
        ),
        'utf8'
      )
    )
    mkdirSync(path.join(root, '.harnu', 'missions-v4'), { recursive: true })
    writeFileSync(path.join(root, '.harnu', 'missions-v4', BAD), '{ this is not a mission record')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('keeps reading the missions it can, and names the file it could not', async () => {
    const asked: string[] = []
    await readViewsFromRecords([root], [LEADER], {
      readDetail: async (_folder, id) => {
        asked.push(id)
        return null
      }
    })
    // The good v3 mission is still read (the bad file does not stop the pass)…
    expect(asked).toEqual(['mnt-5c0de001'])
    // …and the bad file is named to the app's unreadable list (one Activity notice), not skipped quietly.
    expect(reportedUnreadableMissionFiles()).toEqual([BAD])
    // A second poll is the same failure, not a second name.
    await readViewsFromRecords([root], [LEADER], { readDetail: async () => null })
    expect(reportedUnreadableMissionFiles()).toEqual([BAD])
    // Once the file reads again (here: it is gone) the name leaves the list.
    rmSync(path.join(root, '.harnu', 'missions-v4', BAD))
    await readViewsFromRecords([root], [LEADER], { readDetail: async () => null })
    expect(reportedUnreadableMissionFiles()).toEqual([])
  })
})
