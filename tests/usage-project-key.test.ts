import { describe, it, expect } from 'vitest'
import {
  resolveProjectKeys,
  buildProjectCostRollup,
  OTHERS_PROJECT_KEY,
  type CostBucket,
  type FolderFacts
} from '../src/main/usage-cost-core'

/**
 * BUG-8: the Usage Dashboard groups a repo's main checkout, its worktrees and its
 * subfolders under one project; gone folders it cannot place go to Others.
 */

function keysOf(entries: Array<[string, FolderFacts]>): Map<string, string> {
  return resolveProjectKeys(new Map(entries))
}

const REPO = '/home/u/Repositories/harnu'

describe('resolveProjectKeys', () => {
  it('a folder the git probe resolved takes its repo root', () => {
    const keys = keysOf([
      [REPO, { exists: true, repoRoot: REPO }],
      [`${REPO}/.claude/worktrees/card-x`, { exists: true, repoRoot: REPO }]
    ])
    expect(keys.get(REPO)).toBe(REPO)
    expect(keys.get(`${REPO}/.claude/worktrees/card-x`)).toBe(REPO)
  })

  it('a gone .claude/worktrees folder is cut at the marker', () => {
    const keys = keysOf([[`${REPO}/.claude/worktrees/gone-branch`, { exists: false }]])
    expect(keys.get(`${REPO}/.claude/worktrees/gone-branch`)).toBe(REPO)
  })

  it('cuts Windows-style worktree paths too', () => {
    const keys = keysOf([['C:\\code\\harnu\\.claude\\worktrees\\x', { exists: false }]])
    expect(keys.get('C:\\code\\harnu\\.claude\\worktrees\\x')).toBe('C:\\code\\harnu')
  })

  it('a shared worktree folder outside the repo resolves through git while it exists', () => {
    const keys = keysOf([
      ['/home/u/Workspace/org/worktrees/PROJ-231', { exists: true, repoRoot: '/home/u/org/www' }]
    ])
    expect(keys.get('/home/u/Workspace/org/worktrees/PROJ-231')).toBe('/home/u/org/www')
  })

  it('a gone shared worktree folder goes to Others', () => {
    const keys = keysOf([
      ['/home/u/org/www', { exists: true, repoRoot: '/home/u/org/www' }],
      ['/home/u/Workspace/org/worktrees/PROJ-231', { exists: false }]
    ])
    expect(keys.get('/home/u/Workspace/org/worktrees/PROJ-231')).toBe(OTHERS_PROJECT_KEY)
  })

  it('a gone orca workspace folder matches the one known repo with that name', () => {
    const keys = keysOf([
      [REPO, { exists: true, repoRoot: REPO }],
      ['/home/u/orca/workspaces/harnu/feat-a', { exists: false }],
      ['/home/u/orca/workspaces/portal/feat-b', { exists: false }]
    ])
    expect(keys.get('/home/u/orca/workspaces/harnu/feat-a')).toBe(REPO)
    expect(keys.get('/home/u/orca/workspaces/portal/feat-b')).toBe(OTHERS_PROJECT_KEY)
  })

  it('an orca folder whose name two known repos share goes to Others', () => {
    const keys = keysOf([
      ['/a/harnu', { exists: true, repoRoot: '/a/harnu' }],
      ['/b/harnu', { exists: true, repoRoot: '/b/harnu' }],
      ['/home/u/orca/workspaces/harnu/x', { exists: false }]
    ])
    expect(keys.get('/home/u/orca/workspaces/harnu/x')).toBe(OTHERS_PROJECT_KEY)
  })

  it('an existing orca workspace resolves through git', () => {
    const keys = keysOf([['/home/u/orca/workspaces/harnu/x', { exists: true, repoRoot: REPO }]])
    expect(keys.get('/home/u/orca/workspaces/harnu/x')).toBe(REPO)
  })

  it('a gone sibling folder is never matched by name prefix: it goes to Others', () => {
    const keys = keysOf([
      [REPO, { exists: true, repoRoot: REPO }],
      [`${REPO}-browser-pane-overflow`, { exists: false }]
    ])
    expect(keys.get(`${REPO}-browser-pane-overflow`)).toBe(OTHERS_PROJECT_KEY)
  })

  it('a gone subfolder of a known repo takes that repo (longest root wins)', () => {
    const keys = keysOf([
      [REPO, { exists: true, repoRoot: REPO }],
      [`${REPO}/packages/inner`, { exists: true, repoRoot: `${REPO}/packages/inner` }],
      [`${REPO}/src/main`, { exists: false }],
      [`${REPO}/packages/inner/lib`, { exists: false }]
    ])
    expect(keys.get(`${REPO}/src/main`)).toBe(REPO)
    expect(keys.get(`${REPO}/packages/inner/lib`)).toBe(`${REPO}/packages/inner`)
  })

  it('a gone subfolder of a gone worktree takes the cut root', () => {
    const keys = keysOf([
      [`${REPO}/.claude/worktrees/a`, { exists: false }],
      [`${REPO}/docs`, { exists: false }]
    ])
    expect(keys.get(`${REPO}/docs`)).toBe(REPO)
  })

  it('an existing folder with no git is its own project, and never a root for others', () => {
    const keys = keysOf([
      ['/home/u', { exists: true }],
      ['/home/u/scratch/gone', { exists: false }]
    ])
    expect(keys.get('/home/u')).toBe('/home/u')
    expect(keys.get('/home/u/scratch/gone')).toBe(OTHERS_PROJECT_KEY)
  })

  it('a gone folder with nothing to go on goes to Others', () => {
    expect(keysOf([['/tmp/whatever', { exists: false }]]).get('/tmp/whatever')).toBe(
      OTHERS_PROJECT_KEY
    )
  })
})

function bucket(over: Partial<CostBucket>): CostBucket {
  return {
    day: '2026-12-01',
    model: 'claude-opus-4-8',
    tierLabel: 'opus',
    estimated: false,
    projectPath: '/p',
    sessionId: 's',
    isSubagent: false,
    requestCount: 1,
    tokens: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    webSearchRequests: 0,
    costUsd: 1,
    ...over
  }
}

describe('buildProjectCostRollup with project keys', () => {
  const buckets = [
    bucket({ projectPath: REPO, sessionId: 'a', costUsd: 1 }),
    bucket({ projectPath: `${REPO}/.claude/worktrees/x`, sessionId: 'b', costUsd: 2 }),
    bucket({ projectPath: '/gone/one', sessionId: 'c', costUsd: 50 }),
    bucket({ projectPath: '/gone/two', sessionId: 'd', costUsd: 7 }),
    bucket({ projectPath: '/gone/two', sessionId: 'e', costUsd: 3 }),
    bucket({ projectPath: '/other', sessionId: 'f', costUsd: 5 })
  ]
  const keys = keysOf([
    [REPO, { exists: true, repoRoot: REPO }],
    [`${REPO}/.claude/worktrees/x`, { exists: false }],
    ['/gone/one', { exists: false }],
    ['/gone/two', { exists: false }],
    ['/other', { exists: true }]
  ])
  const rows = buildProjectCostRollup(buckets, (f) => keys.get(f) ?? f)

  it('folds a repo and its worktrees into one row', () => {
    const repo = rows.find((r) => r.projectPath === REPO)
    expect(repo?.costUsd).toBe(3)
    expect(repo?.sessionCount).toBe(2)
  })

  it('puts Others last even when it is the most expensive', () => {
    expect(rows.map((r) => r.projectPath)).toEqual(['/other', REPO, OTHERS_PROJECT_KEY])
    const others = rows[rows.length - 1]
    expect(others.others).toBe(true)
    expect(others.costUsd).toBe(60)
    expect(others.sessionCount).toBe(3)
  })

  it('lists each unresolved folder under Others, most expensive first', () => {
    const others = rows[rows.length - 1]
    expect(others.folders?.map((f) => [f.projectPath, f.costUsd, f.sessionCount])).toEqual([
      ['/gone/one', 50, 1],
      ['/gone/two', 10, 2]
    ])
  })

  it('without a key function every folder stays its own project (no Others)', () => {
    const plain = buildProjectCostRollup(buckets)
    expect(plain).toHaveLength(5)
    expect(plain.some((r) => r.others)).toBe(false)
  })
})
