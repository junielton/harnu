/**
 * Missions v4 S-27 / S-40 (AC-5a.2, AC-70) — the git half of `rebase_stack`, against REAL repositories
 * (a mocked git would only prove the mock), reached the only way it is reachable now: through
 * `rebaseStackV4`, the leader's rebase of one step's own linked worktree. (This file was
 * `steward-rebase.test.ts`, which drove the v3 handler's git half; that handler left with S-40.)
 * What is pinned:
 *
 *  - it runs `git rebase --onto` in the step's linked worktree;
 *  - on a conflict it aborts, leaves the tree exactly as it was and refuses `REBASE_CONFLICT`;
 *  - PUSH BEHAVIOUR: `rebase_stack` NEVER pushes. It rewrites the local branch only; publishing the
 *    rewritten branch is the leader's move. So no remote ref moves, for this branch or any other.
 *
 * The leader-and-ownership rules (who may ask, which worktree counts as the step's own) are pinned by
 * `rebase-stack-leader.test.ts`; this file holds the git mechanics.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { rebaseStackV4, type RebaseV4Result } from '../src/main/missions/rebase'
import type { MissionV4 } from '../src/main/missions/model'
import { realTmpdir } from './helpers/tmp'

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null'
}

// `rebaseStack` inherits `process.env`; CI has no global git identity, so a rebase replay would
// fail with GIT_FAILED there. Give the process the same identity the fixture uses.
for (const key of [
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL'
] as const) {
  process.env[key] = ENV[key]
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim()
}

function commitFile(cwd: string, file: string, body: string, msg: string): string {
  writeFileSync(join(cwd, file), body)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', msg)
  return git(cwd, 'rev-parse', 'HEAD')
}

interface Fixture {
  origin: string
  main: string
  /** A linked worktree on branch `step-1`, two commits ahead of the initial main. */
  wt: string
}

function fixture(): Fixture {
  const base = realpathSync(mkdtempSync(join(realTmpdir(), 'harnu-rebase-')))
  const origin = join(base, 'origin.git')
  const main = join(base, 'main')
  const wt = join(base, 'wt-step-1')
  git(base, 'init', '-q', '--bare', '-b', 'main', origin)
  git(base, 'init', '-q', '-b', 'main', main)
  git(main, 'remote', 'add', 'origin', origin)
  commitFile(main, 'base.txt', 'base\n', 'base')
  git(main, 'push', '-q', 'origin', 'main')
  git(main, 'worktree', 'add', '-q', '-b', 'step-1', wt)
  commitFile(wt, 'one.txt', 'one\n', 'step one')
  commitFile(wt, 'two.txt', 'two\n', 'step two')
  git(wt, 'push', '-q', 'origin', 'step-1')
  return { origin, main, wt }
}

const LEADER = '11111111-2222-4333-8444-555555555555'

/** A one-step mission whose step links `worktree`, led by LEADER. */
function missionLinking(worktree: string): MissionV4 {
  return {
    schemaVersion: 4,
    id: 'mnt-0badc0de',
    title: 'A stack',
    doneWhen: 'the stack landed',
    status: 'open',
    milestones: [],
    steps: [
      {
        id: 'stp-1',
        title: 'Step one',
        acs: [],
        links: [{ kind: 'worktree', ref: worktree }],
        blockers: []
      }
    ],
    sessions: [{ id: LEADER, role: 'leads', from: '2026-11-15T08:00:00.000Z', to: null }],
    links: [],
    blockers: []
  } as MissionV4
}

/** `rebase_stack` as the leader, for the step that links `worktree` (the repo root is the main checkout). */
function rebaseStack(input: {
  worktree: string
  onto: string
  from?: string
}): Promise<RebaseV4Result> {
  return rebaseStackV4(
    {
      root: fx.main,
      record: missionLinking(input.worktree),
      actor: { kind: 'session', sessionId: LEADER },
      onto: input.onto,
      ...(input.from !== undefined ? { from: input.from } : {})
    },
    { executedIn: async () => undefined, otherOpenMissions: async () => [] }
  )
}

const refs = (cwd: string): string => git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)')

let fx: Fixture
beforeEach(() => {
  fx = fixture()
})

describe('AC-5a.2 — rebase_stack runs git rebase --onto in the step worktree', () => {
  it('replays the branch on top of the new base and reports before/after', async () => {
    const newBase = commitFile(fx.main, 'other.txt', 'other\n', 'main moved')
    const before = git(fx.wt, 'rev-parse', 'HEAD')
    const res = await rebaseStack({ worktree: fx.wt, onto: 'main' })
    expect(res.ok).toBe(true)
    if (!res.ok) throw new Error('unreachable')
    expect(res.ack).toMatchObject({
      op: 'rebase_stack',
      stepId: 'stp-1',
      branch: 'step-1',
      before,
      rebased: true,
      pushed: false
    })
    expect(res.ack.after).not.toBe(before)
    expect(git(fx.wt, 'rev-parse', 'HEAD')).toBe(res.ack.after)
    // main's new commit is now an ancestor of the branch, and both step commits survive.
    expect(git(fx.wt, 'merge-base', '--is-ancestor', newBase, 'HEAD') ?? '').toBe('')
    expect(git(fx.wt, 'log', '--format=%s', '-3')).toBe('step two\nstep one\nmain moved')
    expect(git(fx.wt, 'status', '--porcelain')).toBe('')
  })

  it('with `from`, drops a squash-merged parent: git rebase --onto <onto> <from>', async () => {
    // step-1 is the parent (already on the branch); step-2 stacks a commit on top of it.
    const parentTip = git(fx.wt, 'rev-parse', 'HEAD')
    commitFile(fx.wt, 'three.txt', 'three\n', 'step three (child)')
    // The parent lands on main as ONE squashed commit, so its two commits are "duplicates".
    writeFileSync(join(fx.main, 'one.txt'), 'one\n')
    writeFileSync(join(fx.main, 'two.txt'), 'two\n')
    git(fx.main, 'add', '.')
    git(fx.main, 'commit', '-q', '-m', 'squash: steps one and two')
    const res = await rebaseStack({ worktree: fx.wt, onto: 'main', from: parentTip })
    expect(res.ok).toBe(true)
    expect(git(fx.wt, 'log', '--format=%s', '-3')).toBe(
      'step three (child)\nsquash: steps one and two\nbase'
    )
  })

  it('is a no-op when the branch is already on the new base', async () => {
    const before = git(fx.wt, 'rev-parse', 'HEAD')
    const res = await rebaseStack({ worktree: fx.wt, onto: 'main' })
    expect(res.ok).toBe(true)
    if (!res.ok) throw new Error('unreachable')
    expect(res.ack).toMatchObject({ rebased: false, before, after: before })
  })
})

describe('AC-5a.2 — a conflict aborts and leaves the tree as it was', () => {
  it('refuses REBASE_CONFLICT naming the files, with HEAD, index and worktree untouched and no rebase left running', async () => {
    commitFile(fx.wt, 'clash.txt', 'branch side\n', 'branch edits clash')
    commitFile(fx.main, 'clash.txt', 'main side\n', 'main edits clash')
    const head = git(fx.wt, 'rev-parse', 'HEAD')
    const branchRefs = refs(fx.wt)
    const res = await rebaseStack({ worktree: fx.wt, onto: 'main' })
    expect(res.ok).toBe(false)
    if (res.ok) throw new Error('unreachable')
    // The refusal names the branch, the conflicting files and where HEAD was left.
    expect(res.error).toMatch(/^REBASE_CONFLICT: /)
    expect(res.error).toContain('step-1')
    expect(res.error).toContain(`conflicted in clash.txt.`)
    expect(res.error).toContain(`HEAD ${head}`)
    expect(git(fx.wt, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(fx.wt, 'symbolic-ref', '--short', 'HEAD')).toBe('step-1')
    expect(git(fx.wt, 'status', '--porcelain')).toBe('')
    expect(refs(fx.wt)).toBe(branchRefs)
    const gitDir = git(fx.wt, 'rev-parse', '--absolute-git-dir')
    expect(existsSync(join(gitDir, 'rebase-merge'))).toBe(false)
    expect(existsSync(join(gitDir, 'rebase-apply'))).toBe(false)
  })
})

describe('AC-5a.2 — never pushes', () => {
  it('moves no remote ref: not this branch, not main, not any other', async () => {
    commitFile(fx.main, 'other.txt', 'other\n', 'main moved')
    git(fx.main, 'push', '-q', 'origin', 'main')
    git(fx.main, 'branch', 'someone-elses')
    git(fx.main, 'push', '-q', 'origin', 'someone-elses')
    const remoteBefore = git(fx.origin, 'for-each-ref', '--format=%(refname) %(objectname)')
    const res = await rebaseStack({ worktree: fx.wt, onto: 'origin/main' })
    expect(res.ok).toBe(true)
    if (!res.ok) throw new Error('unreachable')
    expect(res.ack).toMatchObject({ rebased: true, pushed: false })
    expect(git(fx.origin, 'for-each-ref', '--format=%(refname) %(objectname)')).toBe(remoteBefore)
    // The local branch moved on, the remote one did not: the owner publishes the rewrite.
    expect(git(fx.wt, 'rev-parse', 'HEAD')).not.toBe(git(fx.origin, 'rev-parse', 'step-1'))
  })

  it('touches no other local branch either', async () => {
    commitFile(fx.main, 'other.txt', 'other\n', 'main moved')
    git(fx.main, 'branch', 'bystander', 'step-1')
    const bystander = git(fx.main, 'rev-parse', 'bystander')
    const mainTip = git(fx.main, 'rev-parse', 'main')
    await rebaseStack({ worktree: fx.wt, onto: 'main' })
    expect(git(fx.main, 'rev-parse', 'bystander')).toBe(bystander)
    expect(git(fx.main, 'rev-parse', 'main')).toBe(mainTip)
  })
})

describe('AC-5a.2 — refusals that change nothing', () => {
  it('REBASE_DIRTY: a worktree with uncommitted work is left alone', async () => {
    commitFile(fx.main, 'other.txt', 'other\n', 'main moved')
    writeFileSync(join(fx.wt, 'one.txt'), 'edited, uncommitted\n')
    const head = git(fx.wt, 'rev-parse', 'HEAD')
    const res = await rebaseStack({ worktree: fx.wt, onto: 'main' })
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/^REBASE_DIRTY: /) })
    expect(git(fx.wt, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(fx.wt, 'status', '--porcelain')).toBe('M one.txt')
  })

  it('BAD_ONTO: an option-shaped or unknown ref never reaches git rebase', async () => {
    const head = git(fx.wt, 'rev-parse', 'HEAD')
    for (const onto of ['--exec=touch /tmp/pwned', '-i', 'no-such-ref', '', 'main; rm -rf /']) {
      const res = await rebaseStack({ worktree: fx.wt, onto })
      expect(res, onto).toMatchObject({ ok: false, error: expect.stringMatching(/^BAD_ONTO: /) })
    }
    const res = await rebaseStack({ worktree: fx.wt, onto: 'main', from: '--abort' })
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/^BAD_ONTO: /) })
    expect(git(fx.wt, 'rev-parse', 'HEAD')).toBe(head)
  })

  it('NO_STEP_WORKTREE: a step that links the main checkout has no worktree to rebase, and main is never rebased', async () => {
    const mainHead = git(fx.main, 'rev-parse', 'HEAD')
    const res = await rebaseStack({ worktree: fx.main, onto: 'main' })
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/^NO_STEP_WORKTREE: /) })
    expect(git(fx.main, 'rev-parse', 'HEAD')).toBe(mainHead)
  })

  it('DETACHED_HEAD: no branch to rewrite', async () => {
    git(fx.wt, 'checkout', '-q', '--detach')
    const res = await rebaseStack({ worktree: fx.wt, onto: 'main' })
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/^DETACHED_HEAD: /) })
  })

  it('NO_STEP_WORKTREE: a linked path that is not a git checkout is no worktree', async () => {
    const res = await rebaseStack({ worktree: realTmpdir(), onto: 'main' })
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/^NO_STEP_WORKTREE: /) })
  })
})
