import { describe, it, expect } from 'vitest'
import { resolveWorktreeRemovalPlan } from '../src/main/worktree-core'

/**
 * BUG-38 (folded into BUG-56) — `removeWorktree` used to throw a raw git error
 * when the worktree directory was already gone (e.g. deleted by Reaper, or by
 * `rm -rf` outside Harnu), because its pre-flight `isWorktreeDirty` probe runs
 * `git status --porcelain` against a path that no longer exists. Pure decision
 * logic extracted per ADR-0001 (thin `*-ipc.ts` shells stay untested; the
 * branching lives here instead).
 */
describe('resolveWorktreeRemovalPlan (BUG-38 — gone-directory removal)', () => {
  it('runs the normal dirty/unpushed pre-flight when the directory exists and force is off', () => {
    expect(resolveWorktreeRemovalPlan({ dirExists: true, force: false })).toEqual({
      runPreflight: true,
      effectiveForce: false,
      readBranch: true,
      runGit: true,
      gitFailureIsFatal: true
    })
  })

  it('skips the pre-flight and forces removal when the directory is already gone', () => {
    expect(resolveWorktreeRemovalPlan({ dirExists: false, force: false })).toEqual({
      runPreflight: false,
      effectiveForce: true,
      readBranch: false,
      runGit: true,
      gitFailureIsFatal: false
    })
  })

  it('skips the pre-flight when the caller already passed force, directory present', () => {
    expect(resolveWorktreeRemovalPlan({ dirExists: true, force: true })).toEqual({
      runPreflight: false,
      effectiveForce: true,
      readBranch: true,
      runGit: true,
      gitFailureIsFatal: true
    })
  })

  it('a gone directory stays forced and branch-less even when force was already true', () => {
    expect(resolveWorktreeRemovalPlan({ dirExists: false, force: true })).toEqual({
      runPreflight: false,
      effectiveForce: true,
      readBranch: false,
      runGit: true,
      gitFailureIsFatal: false
    })
  })

  it('skips git when the folder is gone and git would run from that same gone folder', () => {
    // The sidebar's Remove worktree passes the worktree as its own repo path: with the
    // folder deleted, `git -C <folder>` cannot even start, so the folder just leaves the sidebar.
    expect(
      resolveWorktreeRemovalPlan({ dirExists: false, force: false, repoExists: false })
    ).toMatchObject({ runGit: false, gitFailureIsFatal: false })
  })

  it('still runs git, best-effort, when the folder is gone but the repo is reachable', () => {
    expect(
      resolveWorktreeRemovalPlan({ dirExists: false, force: false, repoExists: true })
    ).toMatchObject({ runGit: true, effectiveForce: true, gitFailureIsFatal: false })
  })

  it('a present folder always runs git and fails loudly on a git error', () => {
    expect(
      resolveWorktreeRemovalPlan({ dirExists: true, force: false, repoExists: true })
    ).toMatchObject({ runGit: true, gitFailureIsFatal: true })
  })
})
