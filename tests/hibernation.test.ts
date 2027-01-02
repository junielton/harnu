import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { dataDirReady, setLazyDataDirMigration } from '../src/main/data-dir'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { join } from 'node:path'
import {
  markHibernated,
  clearHibernated,
  isHibernated,
  hibernatedKeys,
  resetHibernation,
  markParking,
  isParking,
  clearParking,
  recordPark,
  recordWake,
  parkHistory
} from '../src/main/hibernation'
import {
  missionOwnersWithLiveChildren,
  openMissionLeaders,
  refreshOpenMissionLeaders,
  coldMissionRoots
} from '../src/main/hibernation'
import { mainCheckoutRoot } from '../src/main/data-dir'
import {
  evaluateFleet,
  explainFleet,
  type LiveSession,
  type Policy
} from '../src/main/fleet-policy'
import yaml from 'js-yaml'
import {
  reportedUnreadableMissionFiles,
  resetUnreadableMissionFiles
} from '../src/main/missions/store'
import { realTmpdir } from './helpers/tmp'

/** What a v3 mission file holds, as far as these cases read it (the frozen reader parses the whole). */
type StepLink = { kind: 'session' | 'worktree' | 'card' | 'pr'; ref: string }
type Mission = Record<string, unknown> & {
  id: string
  slug: string
  owner: { sessionId: string; folder: string }
  status: string
  steps: Array<Record<string, unknown>>
}

/** A v3 mission file: frontmatter, then the Log (the way a v3 Harnu wrote it). */
const buildMissionFileContent = (m: Mission, log = ''): string =>
  `---\n${yaml.dump(m, { lineWidth: -1, noRefs: true, skipInvalid: true })}---\n${log}`
const missionsDir = (folder: string): string => join(folder, '.harnu', 'missions')
const missionFilePath = (folder: string, id: string, slug: string): string =>
  join(missionsDir(folder), `${id}-${slug}.md`)

describe('hibernation registry', () => {
  beforeEach(() => resetHibernation())

  it('an unknown key is not hibernated', () => {
    expect(isHibernated('nope')).toBe(false)
    expect(hibernatedKeys()).toEqual(new Set())
  })

  it('mark then read', () => {
    markHibernated('a')
    expect(isHibernated('a')).toBe(true)
    expect(hibernatedKeys()).toEqual(new Set(['a']))
  })

  it('marking twice is idempotent', () => {
    markHibernated('a')
    markHibernated('a')
    expect(hibernatedKeys()).toEqual(new Set(['a']))
  })

  // The wake invariant (spec §5.1): `pty:create` clears the flag, so a session with a live
  // PTY can never remain flagged as parked. Self-healing — no reconciliation pass needed.
  it('clear removes the flag (the wake path)', () => {
    markHibernated('a')
    clearHibernated('a')
    expect(isHibernated('a')).toBe(false)
    expect(hibernatedKeys()).toEqual(new Set())
  })

  it('clearing an unknown key is a no-op, not a throw', () => {
    expect(() => clearHibernated('ghost')).not.toThrow()
    expect(hibernatedKeys()).toEqual(new Set())
  })

  it('tracks several keys independently', () => {
    markHibernated('a')
    markHibernated('b')
    clearHibernated('a')
    expect(hibernatedKeys()).toEqual(new Set(['b']))
  })

  it('hibernatedKeys returns a COPY — mutating it cannot corrupt the registry', () => {
    markHibernated('a')
    const snapshot = hibernatedKeys() as Set<string>
    snapshot.add('smuggled')
    expect(isHibernated('smuggled')).toBe(false)
    expect(hibernatedKeys()).toEqual(new Set(['a']))
  })
})

// BUG-70 §3.1 — park provenance tag, keyed by ptyId (survives the index
// removal `hibernateSession` does before `onExit` fires).
describe('park-provenance tagging (markParking/isParking/clearParking)', () => {
  beforeEach(() => resetHibernation())

  it('an untagged ptyId is not parking', () => {
    expect(isParking('pty-1')).toBe(false)
  })

  it('markParking then isParking round-trips', () => {
    markParking('pty-1')
    expect(isParking('pty-1')).toBe(true)
  })

  it('clearParking drops the tag', () => {
    markParking('pty-1')
    clearParking('pty-1')
    expect(isParking('pty-1')).toBe(false)
  })

  it('clearing an unknown ptyId is a no-op, not a throw', () => {
    expect(() => clearParking('ghost')).not.toThrow()
  })

  it('marking twice is idempotent', () => {
    markParking('pty-1')
    markParking('pty-1')
    expect(isParking('pty-1')).toBe(true)
    clearParking('pty-1')
    expect(isParking('pty-1')).toBe(false)
  })

  it('tracks several ptyIds independently', () => {
    markParking('pty-1')
    markParking('pty-2')
    clearParking('pty-1')
    expect(isParking('pty-1')).toBe(false)
    expect(isParking('pty-2')).toBe(true)
  })
})

// BUG-70 §4 — the park ledger. Replaces `clearHibernated`'s silent erase with a
// bounded record of when a session was parked and when/how it woke.
describe('park ledger (recordPark/recordWake/parkHistory)', () => {
  beforeEach(() => resetHibernation())

  it('starts empty', () => {
    expect(parkHistory()).toEqual([])
  })

  it('recordPark appends an open entry (wokenAt null)', () => {
    recordPark('s1', 1000)
    expect(parkHistory()).toEqual([
      { sessionKey: 's1', parkedAt: 1000, wokenAt: null, wakeGesture: null }
    ])
  })

  it('recordWake closes the most recent open entry for that session', () => {
    recordPark('s1', 1000)
    recordWake('s1', 2000, 'select')
    expect(parkHistory()).toEqual([
      { sessionKey: 's1', parkedAt: 1000, wokenAt: 2000, wakeGesture: 'select' }
    ])
  })

  it('recordWake for a session with no open park entry is a no-op, not a throw', () => {
    expect(() => recordWake('never-parked', 2000, 'unknown')).not.toThrow()
    expect(parkHistory()).toEqual([])
  })

  it('records a second park/wake cycle for the same session as a distinct entry', () => {
    recordPark('s1', 1000)
    recordWake('s1', 1500, 'restart')
    recordPark('s1', 2000)
    recordWake('s1', 2500, 'notification-click')
    expect(parkHistory()).toEqual([
      { sessionKey: 's1', parkedAt: 1000, wokenAt: 1500, wakeGesture: 'restart' },
      { sessionKey: 's1', parkedAt: 2000, wokenAt: 2500, wakeGesture: 'notification-click' }
    ])
  })

  it('is bounded to 200 entries — the oldest falls off first (a ring)', () => {
    for (let i = 0; i < 205; i++) recordPark(`s${i}`, i)
    const history = parkHistory()
    expect(history).toHaveLength(200)
    expect(history[0].sessionKey).toBe('s5')
    expect(history[history.length - 1].sessionKey).toBe('s204')
  })

  it("T215: records 'peer-message' — an AGENT, not a human, un-parked it", () => {
    // BUG-70 built the ledger precisely so a wake stops being an untraceable
    // flag flip. It is the ONLY place the agent/human distinction can be read
    // back, so an agent-driven wake must be legible here rather than folded
    // into 'unknown'.
    recordPark('s1', 1000)
    recordWake('s1', 2000, 'peer-message')
    expect(parkHistory()).toEqual([
      { sessionKey: 's1', parkedAt: 1000, wokenAt: 2000, wakeGesture: 'peer-message' }
    ])
  })

  it("T215: a 'peer-message' wake of a session that was NEVER parked records nothing", () => {
    // Every `pty:create` calls `recordWake` unconditionally (the self-healing
    // clear), so a brand-new agent session must not fabricate ledger history.
    recordWake('never-parked', 2000, 'peer-message')
    expect(parkHistory()).toEqual([])
  })

  it('resetHibernation clears the ledger and the parking tags (test-only)', () => {
    recordPark('s1', 1000)
    markParking('pty-1')
    resetHibernation()
    expect(parkHistory()).toEqual([])
    expect(isParking('pty-1')).toBe(false)
  })
})

// ---- T363: mission-owner exemption (plan Slice S2, design.md §8 / §13 Resolved B) ----------

describe('hibernation — mission owners with live children (T363)', () => {
  const NOW = 1_700_000_000_000
  const MIN = 60_000
  const POLICY: Policy = { maxLive: 2, lruIdleMs: 15 * MIN, hardIdleMs: 60 * MIN }

  const OWNER = '8f2c1e4a-1111-4222-8333-944455556666'
  const CHILD = '2c9d0f1e-aaaa-4bbb-8ccc-ddddeeeeffff'
  const BYSTANDER = '5b6a7c8d-2222-4333-8444-a55566667777'

  let repo: string

  beforeEach(async () => {
    repo = await mkdtemp(join(realTmpdir(), 'harnu-t363-'))
    await mkdir(join(repo, '.git'), { recursive: true })
  })

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true })
  })

  function mission(over: Partial<Mission> = {}, childLinks: StepLink[] = []): Mission {
    return {
      id: 'mnt-0a1b2c3d',
      slug: 'mission-progress-rollout',
      folder: repo,
      owner: { sessionId: OWNER, folder: repo },
      status: 'active',
      declaredEnd: { kind: 'code', target: 'PR merging the slice', evidence: 'green gates' },
      steps: [
        {
          id: 'stp-1',
          ordinal: 1,
          kind: 'fixed-start',
          title: 'Scope confirmed',
          verification: 'existence',
          proof: 'verified',
          links: [{ kind: 'card', ref: 'T363-mission-progress-s2' }],
          blockers: []
        },
        {
          id: 'stp-2',
          ordinal: 2,
          kind: 'custom',
          title: 'Build the slice',
          verification: 'verifier',
          proof: 'unproven',
          links: childLinks,
          blockers: []
        },
        {
          id: 'stp-3',
          ordinal: 3,
          kind: 'fixed-end',
          title: 'Delivered and verified',
          verification: 'verifier',
          proof: 'unproven',
          links: [],
          blockers: []
        }
      ],
      blockers: [],
      openQuestions: [],
      createdAt: '2026-09-28T09:00:00.000Z',
      updatedAt: '2026-09-28T09:00:00.000Z',
      provenance: { author: 'agent', at: '2026-09-28T09:00:00.000Z' },
      ...over
    }
  }

  async function writeMission(m: Mission, root = repo): Promise<void> {
    await mkdir(missionsDir(root), { recursive: true })
    await writeFile(missionFilePath(root, m.id, m.slug), buildMissionFileContent(m))
  }

  /** A cold, parkable session in `cwd` — a valid victim unless something exempts it. */
  function cold(sessionKey: string, idleMin: number, cwd: string): LiveSession & { cwd: string } {
    return {
      sessionKey,
      cwd,
      kind: 'claude-resume',
      taskState: 'idle',
      lastFocusedAt: NOW - idleMin * MIN,
      lastActivityAt: NOW - idleMin * MIN,
      isSelected: false,
      hasPendingApproval: false
    }
  }

  /**
   * What `pty.ts#fleetSnapshot` does: read the missions, stamp the owners. The sweep answers from the
   * snapshot the last refresh left (BUG-278: it does no file I/O), so the refresh the previous sweep
   * started runs first, awaited here.
   */
  async function stamp(fleet: (LiveSession & { cwd: string })[]): Promise<LiveSession[]> {
    await refreshOpenMissionLeaders(fleet.map((s) => mainCheckoutRoot(s.cwd)))
    const owners = missionOwnersWithLiveChildren(fleet)
    return fleet.map((s) => ({ ...s, ownsLiveMission: owners.has(s.sessionKey) }))
  }

  it('a session owning an active mission with a live linked child is never selected for hibernation, even when idle past the cap', async () => {
    await writeMission(mission({}, [{ kind: 'session', ref: CHILD }]))
    // The owner is the coldest session by far — past `hardIdleMs` — and the fleet is at
    // the cap, so without the exemption it is the first victim of BOTH triggers.
    const fleet = await stamp([cold(OWNER, 600, repo), cold(CHILD, 1, repo)])

    expect(evaluateFleet(fleet, NOW, POLICY, 'cap')).toEqual([])
    expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual([])
    const why = explainFleet(fleet, NOW, POLICY).find((e) => e.sessionKey === OWNER)
    expect(why).toMatchObject({ reason: 'mission-owner', sweepRank: null })
  })

  it('a leader of another client, recorded by its address, is not parked either (review of #759)', async () => {
    const native = '019a0b1c-2d3e-7f40-8a5b-6c7d8e9f0a1b'
    const led = mission({}, [{ kind: 'session', ref: CHILD }])
    await writeMission({ ...led, owner: { ...led.owner, sessionId: `codex:${native}` } })
    // The live fleet knows it by its row: the bare id of a session that was opened again.
    const owners = missionOwnersWithLiveChildren(
      await stamp([cold(native, 600, repo), cold(CHILD, 1, repo)]).then((fleet) =>
        fleet.map((s) => ({ ...s, cwd: repo }))
      )
    )
    expect([...owners]).toEqual([native])
  })

  it('the exemption composes with the working rule — it does not replace it', async () => {
    await writeMission(mission({}, [{ kind: 'session', ref: CHILD }]))
    // A bystander that claims `working` but has been silent past `hardIdleMs` is still
    // swept exactly as before; only the owner is pinned.
    const bystander = { ...cold(BYSTANDER, 90, repo), taskState: 'working' as const }
    const fleet = await stamp([cold(OWNER, 600, repo), cold(CHILD, 1, repo), bystander])

    expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual([BYSTANDER])
  })

  // Missions v4 S-23 (AC-62): the leader of an open mission is never parked, whether or not a session of
  // its own still runs under it. These three used to say "eligible"; the rule is no longer "has a live child".
  it('a leader whose linked children all finished (no live PTY) is still never parked', async () => {
    await writeMission(mission({}, [{ kind: 'session', ref: CHILD }]))
    const fleet = await stamp([cold(OWNER, 600, repo), cold(BYSTANDER, 1, repo)])

    expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual([])
    expect(evaluateFleet(fleet, NOW, POLICY, 'cap')).toEqual([])
  })

  it('a leader of an active mission with no session ever linked is never parked', async () => {
    await writeMission(
      mission({}, [
        { kind: 'worktree', ref: '/tmp/wt' },
        { kind: 'card', ref: 'T363' },
        { kind: 'pr', ref: 'owner/repo#1' }
      ])
    )
    const fleet = await stamp([cold(OWNER, 600, repo), cold(CHILD, 1, repo)])

    expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual([])
  })

  it('a leader that links only ITSELF is never parked either', async () => {
    await writeMission(mission({}, [{ kind: 'session', ref: OWNER }]))
    const fleet = await stamp([cold(OWNER, 600, repo)])

    expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual([])
  })

  it('Mission v3 §3.4: a legacy draft mission reads active, so it pins its owner like one', async () => {
    await writeMission(mission({ status: 'draft' }, [{ kind: 'session', ref: CHILD }]))
    const fleet = await stamp([cold(OWNER, 600, repo), cold(CHILD, 1, repo)])

    expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual([])
  })

  // A stored `stale` or `delivered` mission is OPEN in v4 (delivered is "ready to close"), so its leader
  // is pinned; only a closed mission frees it. (C2-02 said the delivered leader was not exempt: that was
  // the v3 rule, and AC-62 supersedes it, "ready to close included".)
  it('a closed mission does not pin its owner, even with a live child', async () => {
    await writeMission(mission({ status: 'closed' }, [{ kind: 'session', ref: CHILD }]))
    const fleet = await stamp([cold(OWNER, 600, repo), cold(CHILD, 1, repo)])

    expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual([OWNER])
  })

  it.each(['stale', 'delivered'] as const)(
    'a %s mission pins its leader (open in v4)',
    async (status) => {
      await writeMission(mission({ status }, [{ kind: 'session', ref: CHILD }]))
      const fleet = await stamp([cold(OWNER, 600, repo), cold(CHILD, 1, repo)])

      expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual([])
    }
  )

  it('only the OWNER is pinned — the live child itself stays eligible', async () => {
    await writeMission(mission({}, [{ kind: 'session', ref: CHILD }]))
    const fleet = await stamp([cold(OWNER, 600, repo), cold(CHILD, 120, repo)])

    expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual([CHILD])
  })

  it("reads the MAIN checkout's missions when the owner runs in a linked worktree", async () => {
    await writeMission(mission({}, [{ kind: 'session', ref: CHILD }]))
    // `git worktree add` layout: `<wt>/.git` is a FILE naming `<repo>/.git/worktrees/<name>`,
    // whose `commondir` points back at `<repo>/.git`.
    const wtGitDir = join(repo, '.git', 'worktrees', 'owner-wt')
    await mkdir(wtGitDir, { recursive: true })
    await writeFile(join(wtGitDir, 'commondir'), '../..\n')
    const wt = await mkdtemp(join(realTmpdir(), 'harnu-t363-wt-'))
    try {
      await writeFile(join(wt, '.git'), `gitdir: ${wtGitDir}\n`)
      const fleet = await stamp([cold(OWNER, 600, wt), cold(CHILD, 1, join(wt, 'src'))])

      expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual([])
    } finally {
      await rm(wt, { recursive: true, force: true })
    }
  })

  it('fails open: a malformed mission file, or no missions dir at all, exempts nobody', async () => {
    const fleetWithoutMissions = await stamp([cold(OWNER, 600, repo), cold(CHILD, 1, repo)])
    expect(evaluateFleet(fleetWithoutMissions, NOW, POLICY, 'sweep')).toEqual([OWNER])

    await mkdir(missionsDir(repo), { recursive: true })
    await writeFile(join(missionsDir(repo), 'mnt-deadbeef-broken.md'), '---\nstatus: [\n---\n')
    const fleet = await stamp([cold(OWNER, 600, repo), cold(CHILD, 1, repo)])
    expect(evaluateFleet(fleet, NOW, POLICY, 'sweep')).toEqual([OWNER])
  })

  it('openMissionLeaders names the leaders of the repo, and nobody else', async () => {
    await writeMission(mission({}, [{ kind: 'session', ref: CHILD }]))
    await refreshOpenMissionLeaders([repo])
    expect(openMissionLeaders([repo])).toEqual(new Set([OWNER]))
    expect(openMissionLeaders([])).toEqual(new Set())
  })

  it('AC-3e: while the mission snapshot of a repo is still cold, the sweep parks nobody there; once it is loaded, the exemption is exact again', async () => {
    // The sweep answers from a snapshot, and a repo the boot pass never saw has its legacy `.capy/`
    // copied lazily and asynchronously, so the very first read of it has no snapshot to answer from.
    // "A leader is never parked while its mission is open" must hold for that sweep too: until the
    // first load of the repo has finished, every session of it is treated as a possible leader and is
    // parked for no mission reason. It must end by itself once the copy has landed and the load ran.
    setLazyDataDirMigration(true)
    try {
      const m = mission({}, [{ kind: 'session', ref: CHILD }])
      const legacyFile = missionFilePath(repo, m.id, m.slug).replace('.harnu', '.capy')
      await mkdir(dirname(legacyFile), { recursive: true })
      await writeFile(legacyFile, buildMissionFileContent(m))

      const sessions = [cold(OWNER, 600, repo), cold(CHILD, 1, repo)]
      const first = missionOwnersWithLiveChildren(sessions) // first sweep: not copied, not loaded
      expect(first.has(OWNER)).toBe(true) // the leader is never parked on a cold snapshot
      const stamped = sessions.map((s) => ({ ...s, ownsLiveMission: first.has(s.sessionKey) }))
      expect(evaluateFleet(stamped, NOW, POLICY, 'sweep')).toEqual([])
      expect(evaluateFleet(stamped, NOW, POLICY, 'cap')).toEqual([])

      await dataDirReady(repo)
      await refreshOpenMissionLeaders([repo]) // what the first sweep started, finished
      const next = missionOwnersWithLiveChildren(sessions) // next sweep: loaded, exact
      expect(next.has(OWNER)).toBe(true)
      expect(next.has(CHILD)).toBe(false) // the cold exemption is over: only the leader is pinned
    } finally {
      setLazyDataDirMigration(false)
    }
  })

  it('a repo whose load failed is not cold forever: it reads as having no missions, as before', async () => {
    const gone = join(repo, 'does', 'not', 'exist')
    expect(coldMissionRoots([gone])).toEqual([gone])
    await refreshOpenMissionLeaders([gone])
    expect(coldMissionRoots([gone])).toEqual([])
  })
})

// ---- Missions v4 S-40 (Decision 12): an unreadable mission file is named, never skipped silently ------------

describe('hibernation — an unreadable mission file is named to the app (S-40)', () => {
  const BAD_V4 = 'mnt-0badc0de-broken.md'
  let repo: string

  beforeEach(async () => {
    resetUnreadableMissionFiles()
    repo = await mkdtemp(join(realTmpdir(), 'harnu-s40-hib-'))
    await mkdir(join(repo, '.git'), { recursive: true })
    await mkdir(join(repo, '.harnu', 'missions-v4'), { recursive: true })
  })
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true })
  })

  /** One sweep: the refresh the last sweep started runs first, then the sweep answers from it. */
  const sweep = async (): Promise<Set<string>> => {
    await refreshOpenMissionLeaders([repo])
    return openMissionLeaders([repo])
  }

  it('fails open as before (nobody is exempted by a file it cannot read) but names the file, once', async () => {
    await writeFile(join(repo, '.harnu', 'missions-v4', BAD_V4), '{ this is not a mission record')
    expect((await sweep()).size).toBe(0)
    expect(reportedUnreadableMissionFiles()).toEqual([BAD_V4])
    // Every sweep reports its whole set: the same file is still one name, not one per sweep.
    await sweep()
    await sweep()
    expect(reportedUnreadableMissionFiles()).toEqual([BAD_V4])
  })

  it('stops naming the file once it reads again, so a later failure is news again', async () => {
    const file = join(repo, '.harnu', 'missions-v4', BAD_V4)
    await writeFile(file, '{ this is not a mission record')
    await sweep()
    expect(reportedUnreadableMissionFiles()).toEqual([BAD_V4])
    await rm(file)
    await sweep()
    expect(reportedUnreadableMissionFiles()).toEqual([])
    await writeFile(file, '{ broken again')
    await sweep()
    expect(reportedUnreadableMissionFiles()).toEqual([BAD_V4])
  })

  it('names a v3 mission file it cannot parse too', async () => {
    await mkdir(join(repo, '.harnu', 'missions'), { recursive: true })
    await writeFile(
      join(repo, '.harnu', 'missions', 'mnt-0badc0df-old-and-broken.md'),
      'no frontmatter'
    )
    await sweep()
    expect(reportedUnreadableMissionFiles()).toContain('mnt-0badc0df-old-and-broken.md')
  })
})
