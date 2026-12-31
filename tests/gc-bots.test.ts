// Cleanup and bots (Automations P8): a worktree a bot lives in, or that one of its routines is set to
// run in, is never removed or shelved by Harnu on its own. The operator still can, once told.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import * as path from 'node:path'
import {
  AS_GIVEN,
  bucketOf,
  buildBundles,
  type BotInside,
  type BuildBundlesInput,
  type WorktreeBundle
} from '../src/main/gc/bundle-core'
import {
  botClaims,
  botsAt,
  botsByItem,
  botsInside,
  readBotClaims,
  setBotSource,
  type BotFacts
} from '../src/main/gc/gc-bots'
import { planCycle } from '../src/main/gc/autopilot-core'
import { parseOptions } from '../src/main/gc/gc-options'
import type { GcExpected } from '../src/main/gc/gc-wire'
import { bundleChangedSince, expectedOf } from '../src/main/gc/gc-confirm'
import { createForcedGcOps } from '../src/main/gc/gc-forced-ops'
import { defaultGcPrefs } from '../src/main/gc/gc-prefs'
import { createGcOps } from '../src/main/gc/gc-shell'
import { applyPrBindings, type PrBindingInput } from '../src/main/gc/pr-binding-core'
import { refusalOf } from '../src/main/gc/pipeline-core'
import { shelveCandidate } from '../src/main/gc/shelve-eligibility-core'
import { reviewReason } from '../src/main/mcp/cleanup-listing'
import { bundleRemovability } from '../src/renderer/src/lib/gc-removability'
import type { BranchFacts, ReapItem } from '../src/main/reaper/reaper-core'
import { bundle, NOW, reapItem } from './gc-fixtures'
import { worldFor, WT } from './helpers/gc-world'
import { realTmpdir } from './helpers/tmp'

const ada = { id: 'b1', name: 'Ada', home: 'repo' as const, folder: WT, slug: 'ada' }
const store = (over: Partial<BotFacts> = {}): BotFacts => ({ bots: [], automations: [], ...over })
const inside = (s: BotFacts, wt = WT): ReturnType<typeof botsInside> =>
  botsInside(wt, botClaims(s), AS_GIVEN, 'linux')

afterEach(() => setBotSource(null))

describe('which worktrees a bot holds', () => {
  it('the one it lives in, by the folder the operator chose or the real path it led to', () => {
    expect(inside(store({ bots: [ada] }))).toEqual([{ id: 'b1', name: 'Ada', notes: true }])
    expect(inside(store({ bots: [{ ...ada, folder: `${WT}/app` }] }))).toHaveLength(1)
    expect(inside(store({ bots: [{ ...ada, folder: '/link', real: WT }] }))).toHaveLength(1)
  })

  it('the one a routine of it is set to run in, where its notes are not', () => {
    const general = { ...ada, home: 'general' as const, folder: '/home/u/Harnu/bots/ada' }
    const s = store({ bots: [general], automations: [{ ownerBot: 'b1', folders: ['/x', WT] }] })
    expect(inside(s)).toEqual([{ id: 'b1', name: 'Ada', notes: false }])
    const linked = store({
      bots: [general],
      automations: [{ ownerBot: 'b1', folders: ['/link'], realFolders: { '/link': WT } }]
    })
    expect(inside(linked)).toEqual([{ id: 'b1', name: 'Ada', notes: false }])
  })

  it('names a bot once, with its notes, when it lives there and its routine runs there', () => {
    const s = store({ bots: [ada], automations: [{ ownerBot: 'b1', folders: [WT] }] })
    expect(inside(s)).toEqual([{ id: 'b1', name: 'Ada', notes: true }])
  })

  it('not one beside it, not one nested in the checkout the bot lives in', () => {
    expect(inside(store({ bots: [{ ...ada, folder: `${WT}-2` }] }))).toEqual([])
    expect(inside(store({ bots: [{ ...ada, folder: path.dirname(WT) }] }))).toEqual([])
  })

  it('a removed bot holds nothing, though its routines are still in the store', () => {
    expect(inside(store({ automations: [{ ownerBot: 'b1', folders: [WT] }] }))).toEqual([])
  })

  it('an automation that is no bot’s holds nothing', () => {
    expect(inside(store({ bots: [], automations: [{ folders: [WT] }] }))).toEqual([])
  })
})

describe('reading the list', () => {
  it('a store that is read-only, that throws, or that nobody wired is not an empty one', async () => {
    expect((await readBotClaims()).unread).toBe(true)
    setBotSource(async () => {
      throw new Error('x')
    })
    expect((await readBotClaims()).unread).toBe(true)
    setBotSource(async () => store({ bots: [ada], readOnly: 'invalid JSON' }))
    const read = await readBotClaims()
    expect(read.unread).toBe(true)
    expect(read.claims).toHaveLength(1) // what could be read still counts
    setBotSource(async () => store())
    expect(await readBotClaims()).toEqual({ claims: [], unread: false })
  })

  it('a store that is not loaded yet is unread', async () => {
    setBotSource(async () => null)
    expect(await readBotClaims()).toEqual({ claims: [], unread: true })
  })

  it('looks through a symlink, on the disk as it is now', async () => {
    const root = mkdtempSync(path.join(realTmpdir(), 'harnu-gcbot-'))
    try {
      mkdirSync(path.join(root, 'wt'))
      symlinkSync(path.join(root, 'wt'), path.join(root, 'link'))
      setBotSource(async () => store({ bots: [{ ...ada, folder: path.join(root, 'link') }] }))
      expect((await botsAt(path.join(root, 'wt'))).bots).toEqual([
        { id: 'b1', name: 'Ada', notes: true }
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

/** The first bundle of the scan fixture, proven ready, with what the bot list says of it. */
const judged = (over: Partial<WorktreeBundle>): WorktreeBundle => {
  const checkpoints: ReapItem['checkpoints'] = [{ id: 'local-clean', state: 'green' }]
  const base = bundle(WT, 'ready')
  const b = { ...base, item: { ...base.item, checkpoints }, ...over }
  return { ...b, ...bucketOf(b, NOW, b.graceDays ?? 0) }
}
const lives = { bots: [{ id: 'b1', name: 'Ada', notes: true }] }
const closed = { fate: 'closed-unmerged' as const, signal: null, strong: false }
const runs = { bots: [{ id: 'b1', name: 'Ada', notes: false }] }

describe('the verdict', () => {
  it('is ready without a bot, and says which bot is there with one', () => {
    expect(judged({}).bucket).toBe('ready')
    expect(judged(lives)).toMatchObject({ bucket: 'review', reason: { code: 'bot-home' } })
    expect(judged(lives).reason?.detail).toBe(
      'The bot Ada lives in this worktree, and its notes go with the folder.'
    )
    expect(judged(runs)).toMatchObject({ bucket: 'review', reason: { code: 'bot-routine' } })
    expect(judged({ botsUnread: true })).toMatchObject({
      bucket: 'review',
      reason: { code: 'bots-unread' }
    })
  })

  it('buildBundles joins the bots by worktree and leaves the others byte for byte as they were', () => {
    const items = [reapItem(WT), reapItem(`${WT}-2`)]
    const fateInputs = new Map(
      items.map((i) => [
        i.id,
        { facts: { ancestor: true } as unknown as BranchFacts, localTip: 'a' }
      ])
    )
    const base: BuildBundlesInput = {
      items,
      fateInputs,
      stacks: [],
      stackPaths: new Map(),
      containers: [],
      sessions: new Map(),
      keep: new Set(),
      neverClean: new Set(),
      now: NOW,
      graceDays: 0,
      volumes: new Map(),
      knownFolders: [],
      protectedProjects: new Set(),
      canonical: AS_GIVEN,
      foreignCheckouts: new Map(items.map((i) => [i.id, []]))
    }
    const before = buildBundles(base)
    const claims = botClaims(store({ bots: [ada] }))
    const after = buildBundles({ ...base, bots: botsByItem(items, claims, AS_GIVEN, 'linux') })
    expect(after[0]!.bots).toEqual([{ id: 'b1', name: 'Ada', notes: true }])
    expect(after[1]).toEqual(before[1])
    const none = botsByItem(items, [], AS_GIVEN, 'linux')
    expect(buildBundles({ ...base, bots: none, botsUnread: false })).toEqual(before)
  })

  it.each([['bot-home'], ['bot-routine'], ['bots-unread']])(
    'list_cleanup gives %s with a sentence of its own, with no name and no path',
    (code) => {
      const r = reviewReason({ code, detail: `The bot Ada lives in ${WT}` })
      expect(r?.code).toBe(code)
      expect(r?.sentence).not.toMatch(/needs your review|Ada|\//)
    }
  )
})

describe('nothing Harnu does on its own takes it', () => {
  it('a worker and a bot in one worktree hold it each: the bot still does when the worker is done', () => {
    const bots = [{ id: 'b1', name: 'Ada', notes: true }]
    const both = judged({ bots, workerHold: true })
    expect(both.bucket).toBe('in-use')
    expect(refusalOf(both, { confirmed: true } as never)).toBe('not-ready')
    expect(judged({ bots }).bucket).toBe('review')
  })

  const prefs = { ...defaultGcPrefs(), autopilot: true, firstReportAcknowledged: true }

  it.each([
    ['home', lives],
    ['routine', runs],
    ['unread list', { botsUnread: true as const }]
  ])('%s: not the autopilot, not shelving', (_n, over) => {
    const plan = planCycle([judged(over)], prefs, NOW)
    expect(JSON.stringify(plan)).not.toContain(WT)
    const open = { fate: { fate: 'closed-unmerged' as const, signal: null, strong: false } }
    expect(
      shelveCandidate(judged(open), { prefs, driftedCwds: [], shelvedIds: new Set() })
    ).toBeNull()
    expect(
      shelveCandidate(judged({ ...open, ...over }), {
        prefs,
        driftedCwds: [],
        shelvedIds: new Set()
      })
    ).toBe('bot')
  })

  it('a merged PR does not release it, and archives nobody', () => {
    const b = judged({
      ...lives,
      fate: { fate: 'merged', signal: 'gh-merged', strong: true },
      item: reapItem(WT, { branch: 'feat/x' }),
      session: 'open-idle'
    })
    const tip = b.localTip as string
    const input: PrBindingInput = {
      bundles: [b],
      bindings: {
        [WT]: {
          path: WT,
          branch: 'feat/x',
          repoPath: b.item.repoPath,
          prNumber: 7,
          sessionId: 's',
          at: 1
        }
      },
      fateInputs: new Map([
        [
          b.item.id,
          {
            localTip: tip,
            facts: {
              pr: {
                number: 7,
                state: 'MERGED',
                headRefOid: tip,
                mergedAt: new Date(NOW).toISOString()
              }
            } as unknown as BranchFacts
          }
        ]
      ]),
      canonical: AS_GIVEN,
      scanStartedAt: () => NOW,
      now: NOW,
      persisting: true,
      switchOn: () => true,
      autopilotActive: true,
      shelvingActive: true,
      released: {},
      releasedFrom: {},
      openSessions: () => [{ sessionId: 's', busy: false, openCard: false, lastActivityAt: 1 }]
    }
    const out = applyPrBindings(input)
    expect(out.releases).toEqual([])
    expect(out.archives).toEqual([])
    expect(out.notices).toEqual([])
    const { bots: _b, ...free } = b
    void _b
    expect(applyPrBindings({ ...input, bundles: [free] }).releases).toHaveLength(1)
  })

  it('a bot that came after the scan stops an unconfirmed clean, before and in the middle of it', async () => {
    const b = bundle(WT, 'ready')
    const w = worldFor(b)
    const ops = createGcOps({ ...w, botsAt: async () => ({ ...lives, unread: false }) })
    expect(await ops.reprobe(b)).toEqual({ ok: false, reason: 'bot-home' })
    expect(await ops.recheck!(b)).toEqual({ ok: false, reason: 'bot-home' })
    const free = createGcOps({ ...worldFor(b), botsAt: async () => ({ bots: [], unread: false }) })
    expect(await free.reprobe(b)).toEqual({ ok: true })
  })
})

describe('the operator still can', () => {
  it('the pipeline and the screen take it once it is confirmed', async () => {
    const b = judged(lives)
    expect(refusalOf(b, { removeVolumes: false })).not.toBeNull()
    expect(refusalOf(b, { removeVolumes: false, confirmReview: true })).toBeNull()
    expect(bundleRemovability(b, NOW)).toEqual({ ok: true })
    const w = worldFor(b)
    const ops = createForcedGcOps({ ...w, botsAt: async () => ({ ...lives, unread: false }) })
    expect(await ops.reprobe(b)).toEqual({ ok: true })
    expect(await ops.recheck(b)).toEqual({ ok: true })
  })

  const eve = { id: 'b2', name: 'Eve', notes: false }
  it.each<[string, Partial<WorktreeBundle>, { bots: BotInside[]; unread: boolean }]>([
    ['a bot where there was none', {}, { bots: [eve], unread: false }],
    ['another bot beside the named one', lives, { bots: [...lives.bots, eve], unread: false }],
    [
      'another bot of the same name',
      lives,
      { bots: [{ ...lives.bots[0]!, id: 'b9' }], unread: false }
    ],
    ['a home where only a routine was named', runs, { bots: lives.bots, unread: false }],
    ['a list that no longer reads', {}, { bots: [], unread: true }]
  ])('a confirmed clean refuses %s, at every look', async (_n, named, now) => {
    const b = judged({ fate: closed, ...named })
    const trash = vi.fn(async () => undefined)
    const w = worldFor(b)
    const deps = { ...w, executor: { ...w.executor, trash } }
    const ops = createForcedGcOps({ ...deps, botsAt: async () => now })
    const no = { ok: false, reason: 'changed-since-confirm' }
    expect(await ops.reprobe(b)).toEqual(no)
    expect(await ops.recheck(b)).toEqual(no)
    await expect(ops.cleanGit(b)).rejects.toThrow('changed-since-confirm')
    expect(trash).not.toHaveBeenCalled()
  })

  it('a bot made while the folder is being archived still stops the trash, confirmed or not', async () => {
    for (const make of [createForcedGcOps, createGcOps]) {
      const b = bundle(WT, 'ready')
      let now: { bots: BotInside[]; unread: boolean } = { bots: [], unread: false }
      const trash = vi.fn(async () => undefined)
      const w = worldFor(b)
      const archiveWip = async (_r: string, ref: string): Promise<string> => {
        now = { ...lives, unread: false }
        return ref
      }
      const executor = { ...w.executor, trash, archiveWip, measureBytes: async () => 1 }
      const ops = make({ ...w, executor, botsAt: async () => now })
      await expect(ops.cleanGit(b)).rejects.toMatchObject({
        step: 'trash',
        message: make === createGcOps ? 'bot-home' : 'changed-since-confirm'
      })
      expect(trash).not.toHaveBeenCalled()
    }
  })

  it('a confirm that did not name the bot does not count, whatever else the verdict said', () => {
    const locked = judged({ locked: true })
    const withBot = judged({ locked: true, ...lives })
    expect(withBot.reason?.code).toBe('locked')
    expect(bundleChangedSince(withBot, expectedOf(locked))).toBe('bot')
    expect(bundleChangedSince(withBot, expectedOf(withBot))).toBeNull()
    expect(bundleChangedSince(locked, expectedOf(withBot))).toBeNull()
  })

  it('a confirm for one state never serves another, though the names are the same', () => {
    const st = (over: Partial<WorktreeBundle>): WorktreeBundle => judged({ locked: true, ...over })
    const twin = { bots: [...lives.bots, { ...lives.bots[0]!, id: 'b9' }] }
    expect(bundleChangedSince(st(lives), expectedOf(st(runs)))).toBe('bot')
    expect(bundleChangedSince(st(twin), expectedOf(st(lives)))).toBe('bot')
    expect(bundleChangedSince(st({ botsUnread: true }), expectedOf(st({})))).toBe('bot')
    // Less than was named is no change, and neither is a new name of the same bot.
    expect(bundleChangedSince(st(runs), expectedOf(st(lives)))).toBeNull()
    expect(bundleChangedSince(st({}), expectedOf(st({ botsUnread: true })))).toBeNull()
    const renamed = { bots: [{ ...lives.bots[0]!, name: 'Ida' }] }
    expect(bundleChangedSince(st(renamed), expectedOf(st(lives)))).toBeNull()
  })

  it('the named bots get through the parser of `gc:clean`, and a damaged list refuses the item', () => {
    const b = judged({ ...lives, botsUnread: true })
    const seen = expectedOf(b)
    const parse = (over: Record<string, unknown>): GcExpected | undefined =>
      parseOptions({ expected: { [b.item.id]: { ...seen, ...over } } }).expected?.[b.item.id]
    expect(parse({})).toEqual(seen)
    expect(seen).toMatchObject({ bots: [{ id: 'b1', notes: true }], botsUnread: true })
    for (const bots of ['Ada', ['Ada'], [{ id: 'b1' }], [{ id: 7, notes: true }], [null]])
      expect(parse({ bots })).toBeUndefined()
    expect(parse({ botsUnread: 'yes' })).toBeUndefined()
  })
})
