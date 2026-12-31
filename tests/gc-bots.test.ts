// Cleanup and bots (Automations P8): a worktree a bot lives in, or that one of its routines is set to
// run in, is never removed or shelved by Harnu on its own. The operator still can, once told.

import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import * as path from 'node:path'
import {
  AS_GIVEN,
  bucketOf,
  buildBundles,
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
    expect(inside(store({ bots: [ada] }))).toEqual([{ name: 'Ada', notes: true }])
    expect(inside(store({ bots: [{ ...ada, folder: `${WT}/app` }] }))).toHaveLength(1)
    expect(inside(store({ bots: [{ ...ada, folder: '/link', real: WT }] }))).toHaveLength(1)
  })

  it('the one a routine of it is set to run in, where its notes are not', () => {
    const general = { ...ada, home: 'general' as const, folder: '/home/u/Harnu/bots/ada' }
    const s = store({ bots: [general], automations: [{ ownerBot: 'b1', folders: ['/x', WT] }] })
    expect(inside(s)).toEqual([{ name: 'Ada', notes: false }])
    const linked = store({
      bots: [general],
      automations: [{ ownerBot: 'b1', folders: ['/link'], realFolders: { '/link': WT } }]
    })
    expect(inside(linked)).toEqual([{ name: 'Ada', notes: false }])
  })

  it('names a bot once, with its notes, when it lives there and its routine runs there', () => {
    const s = store({ bots: [ada], automations: [{ ownerBot: 'b1', folders: [WT] }] })
    expect(inside(s)).toEqual([{ name: 'Ada', notes: true }])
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
      expect((await botsAt(path.join(root, 'wt'))).bots).toEqual([{ name: 'Ada', notes: true }])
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
const lives = { bots: [{ name: 'Ada', notes: true }] }
const runs = { bots: [{ name: 'Ada', notes: false }] }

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
    expect(after[0]!.bots).toEqual([{ name: 'Ada', notes: true }])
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
  const prefs = { ...defaultGcPrefs(), autopilot: true, firstReportAcknowledged: true }

  it.each([
    ['home', lives],
    ['routine', runs],
    ['unread list', { botsUnread: true as const }]
  ])('%s: not the autopilot, not shelving', (_n, over) => {
    const plan = planCycle([judged(over)], prefs, NOW)
    expect(JSON.stringify(plan)).not.toContain(WT)
    const open = { fate: { fate: 'closed-unmerged' as const, signal: null, strong: false } }
    expect(shelveCandidate(judged(open), { prefs, driftedCwds: [] })).toBeNull()
    expect(shelveCandidate(judged({ ...open, ...over }), { prefs, driftedCwds: [] })).toBe('bot')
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
    const ops = createGcOps({ ...w, botHold: async () => 'bot-home' })
    expect(await ops.reprobe(b)).toEqual({ ok: false, reason: 'bot-home' })
    expect(await ops.recheck!(b)).toEqual({ ok: false, reason: 'bot-home' })
    const free = createGcOps({ ...worldFor(b), botHold: async () => null })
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
    const ops = createForcedGcOps({ ...w, botHold: async () => 'bot-home' })
    expect(await ops.reprobe(b)).toEqual({ ok: true })
  })

  it('a confirm that did not name the bot does not count, whatever else the verdict said', () => {
    const locked = judged({ locked: true })
    const withBot = judged({ locked: true, ...lives })
    expect(withBot.reason?.code).toBe('locked')
    expect(bundleChangedSince(withBot, expectedOf(locked))).toBe('bot')
    expect(bundleChangedSince(withBot, expectedOf(withBot))).toBeNull()
    expect(bundleChangedSince(locked, expectedOf(withBot))).toBeNull()
  })

  it('the named bots get through the parser of `gc:clean`, and a damaged list refuses the item', () => {
    const b = judged(lives)
    const parse = (bots: unknown): GcExpected | undefined =>
      parseOptions({ expected: { [b.item.id]: { ...expectedOf(b), bots } } }).expected?.[b.item.id]
    expect(parse(['Ada'])).toEqual(expectedOf(b))
    expect(bundleChangedSince(b, parse(['Ada'])!)).toBeNull()
    expect(parse('Ada')).toBeUndefined()
  })
})
