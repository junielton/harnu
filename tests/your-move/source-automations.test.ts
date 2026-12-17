/**
 * Automations P4 S-3 (AC-8): each sign-in, failures and folder-gone row of Needs you is also a Your
 * move card, and acting on the card acts on the cause.
 *
 * The reducer is driven over plain states; the actions run through the REAL Scheduler shell and the
 * `automations:*` channels over a throwaway userData, and `remove_folder` through the REAL wired
 * handler. Only `electron` (and the sidebar's ghost removal) is stubbed.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { needsRows, type NeedsRow } from '../../src/main/automations/needs-core'
import type { Automation, FolderState } from '../../src/main/automations/types'
import {
  EXPIRE_AFTER_MS,
  closeCard,
  closeForFolder,
  emptyState,
  expireStale,
  upsertStructured,
  type YourMoveCard,
  type YourMoveState
} from '../../src/main/your-move/core'
import { cleanupQueue, sweepStaleCards } from '../../src/main/your-move/hygiene'
import {
  AUTOMATIONS_SOURCE,
  syncAutomationCards,
  type AutomationsCardCtx
} from '../../src/main/your-move/source-automations'
import type { YourMoveStore } from '../../src/main/your-move/store'
import { realTmpdir } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>

const h = vi.hoisted(() => ({
  userData: '',
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>(),
  copied: [] as string[],
  removed: [] as string[]
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userData,
    getAppPath: (): string => h.userData
  },
  clipboard: { writeText: (t: string): void => void h.copied.push(t) },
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
vi.mock('../../src/main/claude-cli', async (orig) => ({
  ...(await orig<typeof import('../../src/main/claude-cli')>()),
  resolveClaudePath: async () => null
}))
vi.mock('../../src/main/worktree-ipc', async (orig) => ({
  ...(await orig<typeof import('../../src/main/worktree-ipc')>()),
  removeGhostFolderFromSidebar: async (folder: string) => {
    h.removed.push(folder)
    return { ok: true, removed: { path: folder, unpinned: true, sessionsDropped: 0 } }
  }
}))

const T = Date.UTC(2026, 11, 9, 9, 0, 0)
const MIN = 60_000

function auto(id: string, folders: string[], extra: Partial<Automation> = {}): Automation {
  return {
    id,
    name: `Automation ${id}`,
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'look' },
    folders,
    mode: 'observe',
    model: 'haiku',
    effort: 'low',
    timeoutSeconds: 300,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'silent',
    perFolder: {},
    ...extra
  }
}

const paused = (p: FolderState['paused']): FolderState => ({
  failureStreak: p?.why === 'failures' ? 3 : 0,
  seenKeys: [],
  ...(p ? { paused: p } : {})
})

function pause(a: Automation, map: Record<string, FolderState['paused']>): Automation {
  const perFolder = { ...a.perFolder }
  for (const [f, p] of Object.entries(map)) perFolder[f] = paused(p)
  return { ...a, perFolder }
}

/** A sign-in pausing two automations, one automation failing, and a folder gone from two. */
function world(): Automation[] {
  return [
    pause(auto('s1', ['/w/beta']), { '/w/beta': { why: 'sign-in', since: T, service: 'gh' } }),
    pause(auto('s2', ['/w/alpha']), {
      '/w/alpha': { why: 'sign-in', since: T + MIN, service: 'gh' }
    }),
    pause(auto('f', ['/w/zeta', '/w/eta']), {
      '/w/zeta': { why: 'failures', since: T + 2 * MIN },
      '/w/eta': { why: 'failures', since: T + 3 * MIN }
    }),
    pause(auto('g1', ['/w/gone', '/w/g1']), { '/w/gone': { why: 'folder-gone', since: T } }),
    pause(auto('g2', ['/w/gone', '/w/g2']), { '/w/gone': { why: 'folder-gone', since: T } })
  ]
}

const WATCHDOGS = { n: 2, since: T - MIN }

let seq = 0
const ctx = (over: Partial<AutomationsCardCtx> = {}): AutomationsCardCtx => ({
  lane: 'live',
  folderOff: () => false,
  mintId: () => `card-${++seq}`,
  now: T + 10 * MIN,
  ...over
})

const open = (s: YourMoveState): YourMoveCard[] =>
  s.cards.filter((c) => c.closedAt === undefined && c.source === AUTOMATIONS_SOURCE)

/** Phase 2's own card, as `source-watchdogs.ts` files it. */
function withWatchdogCard(s: YourMoveState): YourMoveState {
  return upsertStructured(
    s,
    {
      sessionId: '',
      folder: '/w/beta',
      kind: 'go_no_go',
      ask: '2 old delivery watchdogs are no longer needed',
      askKey: { key: 'automations.update.row', params: { n: '2' } },
      source: 'watchdogs',
      sourceKey: 'old-delivery-watchdogs',
      lane: 'live'
    },
    () => 'card-wd',
    T
  )
}

/** A store over a plain state, as hygiene reads it. */
function memoryStore(initial: YourMoveState): YourMoveStore {
  let s = initial
  return {
    state: () => s,
    transact: async (decide) => {
      const { next, result } = decide(s)
      s = next
      return result
    },
    onChange: () => () => {}
  } as unknown as YourMoveStore
}

beforeEach(() => {
  seq = 0
})

describe('sync', () => {
  it('files one automations card per sign-in, failures and folder-gone row, and only once', () => {
    const rows = needsRows({ automations: world(), watchdogs: WATCHDOGS })
    expect(rows.map((r) => r.id)).toEqual([
      'signin:gh',
      'failures:f',
      'watchdogs',
      'folder-gone:/w/gone'
    ])
    const once = syncAutomationCards(emptyState(), rows, ctx())
    const cards = open(once)
    expect(cards.map((c) => c.sourceKey)).toEqual([
      `signin:gh@${T}`,
      `failures:f@${T + 2 * MIN}`,
      `folder-gone:/w/gone@${T}`
    ])
    const [signIn, failing, gone] = cards
    expect(signIn).toMatchObject({
      sessionId: '',
      // The first affected project, alphabetically: a label, not an owner.
      folder: '/w/alpha',
      kind: 'do',
      lane: 'live',
      askKey: { key: 'automations.needs.signInMany', params: { service: 'GitHub', n: '2' } },
      ask: 'GitHub sign-in expired, so 2 automations are paused',
      needs: { rowId: 'signin:gh', action: 'copyCommand', command: 'gh auth login' }
    })
    expect(failing).toMatchObject({
      folder: '/w/eta',
      needs: { rowId: 'failures:f', action: 'tryAgain' }
    })
    expect(gone).toMatchObject({
      // The project it stops is the missing folder itself.
      folder: '/w/gone',
      needs: { rowId: 'folder-gone:/w/gone', action: 'chooseFolder', folder: '/w/gone' }
    })
    // The same rows again file nothing new.
    const twice = syncAutomationCards(once, rows, ctx({ now: T + 20 * MIN }))
    expect(open(twice).map((c) => c.id)).toEqual(cards.map((c) => c.id))
    expect(twice.cards).toHaveLength(3)
  })

  it('files a decide card for the many-events row, carrying both answers (R-11)', () => {
    const queue = Array.from({ length: 21 }, (_, i) => ({
      subject: `pr:org/repo#${i}`,
      key: `k${i}`,
      line: 'Trigger: PR opened',
      also: [],
      at: T,
      closesAt: T,
      ...(i < 16 ? { held: true as const } : {})
    }))
    const crowded = auto('m', ['/w/www'], {
      perFolder: { '/w/www': { failureStreak: 0, seenKeys: [], queue, manyEvents: { since: T } } }
    })
    const rows = needsRows({ automations: [crowded] })
    const [card] = open(syncAutomationCards(emptyState(), rows, ctx()))
    expect(card).toMatchObject({
      folder: '/w/www',
      kind: 'decide',
      sourceKey: `many-events:m@${T}`,
      askKey: { key: 'automations.needs.manyEvents', params: { n: '21' } },
      ask: '21 PRs at once. Run all, or only the newest 5?',
      needs: { rowId: 'many-events:m', action: 'onlyNewest', also: ['runAll'] }
    })
  })

  it('leaves phase 2’s watchdogs card untouched', () => {
    const rows = needsRows({ automations: [], watchdogs: WATCHDOGS })
    const before = withWatchdogCard(emptyState())
    const after = syncAutomationCards(before, rows, ctx())
    expect(after.cards).toEqual(before.cards)
    // And with automation rows that come and go beside it.
    const busy = syncAutomationCards(after, needsRows({ automations: world() }), ctx())
    const cleared = syncAutomationCards(busy, [], ctx({ now: T + 30 * MIN }))
    expect(cleared.cards.find((c) => c.source === 'watchdogs')).toEqual(before.cards[0])
  })

  it('closes the card source-resolved when its row leaves, and files a new occurrence anew', () => {
    const first = syncAutomationCards(emptyState(), needsRows({ automations: world() }), ctx())
    const resolved = syncAutomationCards(first, [], ctx({ now: T + 30 * MIN }))
    expect(open(resolved)).toEqual([])
    expect(
      resolved.cards.filter((c) => c.source === AUTOMATIONS_SOURCE).map((c) => c.closedBy)
    ).toEqual(['source-resolved', 'source-resolved', 'source-resolved'])
    // The sign-in expires again later: a new occurrence, a new card.
    const again = [
      pause(auto('s1', ['/w/beta']), {
        '/w/beta': { why: 'sign-in', since: T + 60 * MIN, service: 'gh' }
      })
    ]
    const next = syncAutomationCards(
      resolved,
      needsRows({ automations: again }),
      ctx({ now: T + 61 * MIN })
    )
    expect(open(next).map((c) => c.sourceKey)).toEqual([`signin:gh@${T + 60 * MIN}`])
  })

  it('keeps its card while one row narrows, instead of filing another', () => {
    const first = syncAutomationCards(emptyState(), needsRows({ automations: world() }), ctx())
    const id = open(first).find((c) => c.needs?.rowId === 'signin:gh')!.id
    // s1 (the oldest pause) signs in again by itself; s2 stays paused, so the row's since moves.
    const narrowed = world().filter((a) => a.id !== 's1')
    const next = syncAutomationCards(first, needsRows({ automations: narrowed }), ctx())
    const card = open(next).find((c) => c.needs?.rowId === 'signin:gh')!
    expect(card.id).toBe(id)
    expect(card.askKey).toEqual({
      key: 'automations.needs.signIn',
      params: { service: 'GitHub', name: 'Automation s2' }
    })
  })

  it('is never closed by hygiene or expiry, nor by its label folder going away', async () => {
    const filed = syncAutomationCards(emptyState(), needsRows({ automations: world() }), ctx())
    const later = T + 10 * MIN + EXPIRE_AFTER_MS * 3
    expect(open(expireStale(filed, later))).toHaveLength(3)
    expect(open(closeForFolder(filed, '/w/alpha', 'folder-removed', later))).toHaveLength(3)
    // Every label folder and every session reads as surely gone: nothing closes.
    const store = memoryStore(filed)
    const deps = {
      store,
      lookup: async () => ({ state: 'missing' }) as never,
      folder: async () => 'missing' as const,
      now: () => later
    }
    await sweepStaleCards(deps)
    expect(open(store.state())).toHaveLength(3)
    await cleanupQueue({
      ...deps,
      readViews: async () => ({}) as never,
      folderOff: () => false,
      lastReplyAt: async () => null
    })
    expect(open(store.state())).toHaveLength(3)
  })

  it('files no card when every affected folder has Your move off, and labels an on one', () => {
    const rows = needsRows({ automations: world() })
    const off = syncAutomationCards(emptyState(), rows, ctx({ folderOff: () => true }))
    expect(off.cards).toEqual([])
    // Only /w/alpha is off: the sign-in card takes /w/beta, the next one alphabetically.
    const partly = syncAutomationCards(
      emptyState(),
      rows,
      ctx({ folderOff: (f) => f === '/w/alpha' })
    )
    expect(open(partly).find((c) => c.needs?.rowId === 'signin:gh')?.folder).toBe('/w/beta')
  })

  it('does not file again a card the operator closed while the same occurrence stands', () => {
    const rows = needsRows({ automations: world() })
    const filed = syncAutomationCards(emptyState(), rows, ctx())
    const signIn = open(filed).find((c) => c.needs?.rowId === 'signin:gh')!
    const failing = open(filed).find((c) => c.needs?.rowId === 'failures:f')!
    let s = closeCard(filed, signIn.id, 'already-handled', T + 11 * MIN)
    s = closeCard(s, failing.id, 'not-for-me', T + 11 * MIN)
    const resynced = syncAutomationCards(s, rows, ctx({ now: T + 12 * MIN }))
    expect(open(resynced).map((c) => c.needs?.rowId)).toEqual(['folder-gone:/w/gone'])
    // Even once the row narrows, it is the same occurrence.
    const narrowed = needsRows({ automations: world().filter((a) => a.id !== 's1') })
    const still = syncAutomationCards(resynced, narrowed, ctx({ now: T + 13 * MIN }))
    expect(open(still).map((c) => c.needs?.rowId)).toEqual(['folder-gone:/w/gone'])
    // The rows themselves are untouched by what the queue did.
    expect(needsRows({ automations: world() })).toEqual(rows)
  })

  it('with Your move off files nothing, and the rows are the same', () => {
    const rows = needsRows({ automations: world(), watchdogs: WATCHDOGS })
    expect(syncAutomationCards(emptyState(), rows, ctx({ lane: null })).cards).toEqual([])
    // In Observe the cards go to the debug lane, like any source.
    expect(
      open(syncAutomationCards(emptyState(), rows, ctx({ lane: 'observe' }))).map((c) => c.lane)
    ).toEqual(['observe', 'observe', 'observe'])
  })
})

// ── the actions, through the real shell ─────────────────────────────────────

let stop: (() => void) | null = null
let here = ''

const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  h.ipc.get(channel)!(null, ...(args as never[])) as Promise<T>

async function boot(
  automations: Automation[]
): Promise<typeof import('../../src/main/scheduler-shell')> {
  await fs.writeFile(
    path.join(h.userData, 'automations.json'),
    JSON.stringify({ version: 1, automations }, null, 2)
  )
  vi.resetModules()
  h.ipc.clear()
  const shell = await import('../../src/main/scheduler-shell')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerAutomationsIpc(() => null)
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
  return shell
}

const needs = (): Promise<NeedsRow[]> => call<NeedsRow[]>('automations:needs')
const storedFolders = async (id: string): Promise<string[]> => {
  const file = JSON.parse(await fs.readFile(path.join(h.userData, 'automations.json'), 'utf8')) as {
    automations: Automation[]
  }
  return file.automations.find((a) => a.id === id)?.folders ?? []
}

describe('sync · the actions, through the real shell', () => {
  beforeEach(() => {
    h.userData = mkdtempSync(path.join(realTmpdir(), 'automations-needs-'))
    here = path.join(h.userData, 'projects')
    for (const p of ['a', 'b', 'picked']) mkdirSync(path.join(here, p), { recursive: true })
    h.copied = []
    h.removed = []
  })

  afterEach(async () => {
    stop?.()
    stop = null
    // A run that started lands its record after the test; let it settle before the folder goes.
    await new Promise((r) => setTimeout(r, 100))
    rmSync(h.userData, { recursive: true, force: true })
  })

  const gone = (): string => path.join(h.userData, 'vanished')
  const p = (name: string): string => path.join(here, name)

  it('Try again and Choose folder clear the cause, and the card closes', async () => {
    await boot([
      pause(auto('f', [p('a'), p('b')]), {
        [p('a')]: { why: 'failures', since: T },
        [p('b')]: { why: 'failures', since: T }
      }),
      pause(auto('g1', [gone(), p('a')]), { [gone()]: { why: 'folder-gone', since: T } }),
      pause(auto('g2', [gone(), p('picked')]), { [gone()]: { why: 'folder-gone', since: T } })
    ])
    const rows = await needs()
    expect(rows.map((r) => r.id)).toEqual(['failures:f', `folder-gone:${gone()}`])
    let s = syncAutomationCards(emptyState(), rows, ctx())
    expect(open(s)).toHaveLength(2)

    expect(await call('automations:needsAct', { rowId: 'failures:f', action: 'tryAgain' })).toEqual(
      { ok: true }
    )
    expect(
      await call('automations:needsAct', {
        rowId: `folder-gone:${gone()}`,
        action: 'chooseFolder',
        folder: p('picked')
      })
    ).toEqual({ ok: true })
    expect(await needs()).toEqual([])
    expect(await storedFolders('g1')).toEqual([p('picked'), p('a')])
    expect(await storedFolders('g2')).toEqual([p('picked')])

    s = syncAutomationCards(s, await needs(), ctx({ now: T + 20 * MIN }))
    expect(open(s)).toEqual([])
    expect(s.cards.map((c) => c.closedBy)).toEqual(['source-resolved', 'source-resolved'])
  })

  it('Copy command leaves the card until the free check sees the sign-in', async () => {
    const shell = await boot([
      pause(auto('s', [p('a')]), { [p('a')]: { why: 'sign-in', since: T, service: 'gh' } })
    ])
    let s = syncAutomationCards(emptyState(), await needs(), ctx())
    expect(
      await call('automations:needsAct', { rowId: 'signin:gh', action: 'copyCommand' })
    ).toEqual({ ok: true, command: 'gh auth login' })
    expect(h.copied).toEqual(['gh auth login'])
    s = syncAutomationCards(s, await needs(), ctx({ now: T + 20 * MIN }))
    expect(open(s)).toHaveLength(1)

    shell.setSignInCheck(async () => true)
    await shell.checkSignInPauses()
    shell.setSignInCheck(null)
    s = syncAutomationCards(s, await needs(), ctx({ now: T + 30 * MIN }))
    expect(open(s)).toEqual([])
    expect(s.cards[0].closedBy).toBe('source-resolved')
  })

  it('refuses an action the row does not offer, and an unknown row, writing nothing', async () => {
    await boot([pause(auto('s', [p('a')]), { [p('a')]: { why: 'sign-in', since: T } })])
    expect(
      await call('automations:needsAct', { rowId: 'signin:claude', action: 'tryAgain' })
    ).toEqual({ ok: false, error: 'NOT_AN_ACTION' })
    expect(await call('automations:needsAct', { rowId: 'nope', action: 'tryAgain' })).toEqual({
      ok: false,
      error: 'ROW_NOT_FOUND'
    })
    expect((await needs()).map((r) => r.id)).toEqual(['signin:claude'])
  })

  it('remove_folder on a folder only an automations card names removes it from the automations', async () => {
    await boot([
      pause(auto('g', [gone(), p('a')]), { [gone()]: { why: 'folder-gone', since: T } }),
      pause(auto('last', [gone()]), { [gone()]: { why: 'folder-gone', since: T } })
    ])
    const { WIRED_TOOLS } = await import('../../src/main/mcp/tool-handlers')
    const { openYourMoveStore, setYourMoveStore } = await import('../../src/main/your-move/store')
    const { writeYourMovePrefs } = await import('../../src/main/your-move/prefs')
    await writeYourMovePrefs(path.join(h.userData, 'your-move-prefs.json'), { mode: 'live' })
    const store = await openYourMoveStore(path.join(h.userData, 'your-move.json'))
    setYourMoveStore(store)
    try {
      const rows = await needs()
      await store.transact((s) => ({ next: syncAutomationCards(s, rows, ctx()), result: null }))
      // The card is labelled with the missing folder itself (the first, alphabetically).
      expect(open(store.state()).map((c) => c.folder)).toEqual([gone()])

      const tool = WIRED_TOOLS.find((t) => t.op === 'remove_folder')!
      const res = (await tool.handler({}, {
        folder: gone(),
        folders: [],
        denyFolders: [],
        bridge: undefined
      } as never)) as CallToolResult
      expect(res.isError).toBeUndefined()
      expect(h.removed).toEqual([gone()])
      // What Remove it here does: gone from `g`, kept by `last`, whose only project it is.
      expect(await storedFolders('g')).toEqual([p('a')])
      expect(await storedFolders('last')).toEqual([gone()])
      expect((await needs()).map((r) => r.subjects.map((x) => x.automationId))).toEqual([['last']])
    } finally {
      setYourMoveStore(null)
    }
  })
})
