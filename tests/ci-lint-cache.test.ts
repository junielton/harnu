import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import { parseWorktrees, seedCache } from '../scripts/ci/lint-core.mjs'

const FILE = 'node_modules/.cache/eslint/cache.json'

it('reads every worktree path, spaces included', () => {
  const listing =
    'worktree /repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /repo/my tree\nHEAD def\ndetached\n'
  expect(parseWorktrees(listing)).toEqual(['/repo', '/repo/my tree'])
})

describe('seedCache', () => {
  let base: string
  beforeEach(() => {
    base = mkRealTmp('harnu-lint-')
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  const cacheOf = (root: string, hash: string): string =>
    JSON.stringify({ [join(root, 'src/a.ts')]: hash })
  const read = (root: string): string => readFileSync(join(root, FILE), 'utf8')

  /** A worktree with `packages` installed and, given a hash, a cache written `ageMinutes` ago. */
  const worktree = (name: string, packages: string, hash?: string, ageMinutes = 0): string => {
    const root = join(base, name)
    mkdirSync(join(root, 'node_modules'), { recursive: true })
    writeFileSync(join(root, 'node_modules/.package-lock.json'), packages)
    if (hash !== undefined) {
      mkdirSync(dirname(join(root, FILE)), { recursive: true })
      writeFileSync(join(root, FILE), cacheOf(root, hash))
      const at = new Date(Date.now() - ageMinutes * 60_000)
      utimesSync(join(root, FILE), at, at)
    }
    return root
  }

  it('takes the newest sibling cache and points its paths at this worktree', () => {
    const root = worktree('new', 'v1')
    const old = worktree('old', 'v1', 'old', 60)
    const recent = worktree('recent', 'v1', 'recent', 1)
    expect(seedCache(root, [root, old, recent], FILE)).toBe('recent')
    expect(read(root)).toBe(cacheOf(root, 'recent'))
  })

  it('never uses a sibling with other packages installed', () => {
    const root = worktree('new', 'v1')
    const other = worktree('other', 'v2', 'theirs')
    expect(seedCache(root, [root, other], FILE)).toBeNull()
    expect(existsSync(join(root, FILE))).toBe(false)
  })

  it('keeps the cache a worktree already has', () => {
    const root = worktree('new', 'v1', 'mine', 60)
    const other = worktree('other', 'v1', 'theirs')
    expect(seedCache(root, [root, other], FILE)).toBeNull()
    expect(read(root)).toBe(cacheOf(root, 'mine'))
  })

  it('replaces a cache that came with a copied node_modules', () => {
    const root = worktree('new', 'v1', 'x')
    const main = worktree('main', 'v1', 'theirs')
    writeFileSync(join(root, FILE), cacheOf(main, 'theirs'))
    expect(seedCache(root, [main, root], FILE)).toBe('main')
    expect(read(root)).toBe(cacheOf(root, 'theirs'))
  })

  it('starts cold when no sibling has a cache, or a listed worktree is gone', () => {
    const root = worktree('new', 'v1')
    expect(seedCache(root, [root, worktree('bare', 'v1'), join(base, 'gone')], FILE)).toBeNull()
  })
})
