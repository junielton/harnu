import { describe, it, expect } from 'vitest'
import {
  sortFolders,
  sortTopLevelByLabel,
  type FolderSortMode
} from '../src/renderer/src/components/folder-sort'
import {
  groupByParentDir,
  groupByRepo,
  isFolderGroup,
  type FolderGroup
} from '../src/renderer/src/stores/folder-zones'

/**
 * Unit net for the folder sort (folder-sort spec §3/§10). Mirrors
 * `session-sort.test.ts`: pure + stable, new array, and the anti-jump
 * regression that pins the reported bug (a background session bumping its
 * folder to the top under `recent` but NOT under `name`).
 */

type TestFolder = {
  alias: string
  sessions: Array<{ modified: string; fileMtime: number }>
}

function folder(alias: string, sessions: TestFolder['sessions'] = []): TestFolder {
  return { alias, sessions }
}

function s(modified: string, fileMtime = 0): { modified: string; fileMtime: number } {
  return { modified, fileMtime }
}

function aliases(folders: TestFolder[], mode: Exclude<FolderSortMode, 'manual'>): string[] {
  return sortFolders(folders, mode).map((f) => f.alias)
}

describe('sortFolders — recent', () => {
  it('orders by most-recent session activity, newest first', () => {
    const folders = [
      folder('old', [s('2026-06-01T00:00:00.000Z')]),
      folder('new', [s('2026-06-20T00:00:00.000Z')]),
      folder('mid', [s('2026-06-10T00:00:00.000Z')])
    ]
    expect(aliases(folders, 'recent')).toEqual(['new', 'mid', 'old'])
  })

  it('uses the MAX session activity within a folder', () => {
    const folders = [
      folder('a', [s('2026-06-01T00:00:00.000Z'), s('2026-06-15T00:00:00.000Z')]),
      folder('b', [s('2026-06-10T00:00:00.000Z')])
    ]
    expect(aliases(folders, 'recent')).toEqual(['a', 'b'])
  })

  it('falls back to fileMtime when modified is unparseable', () => {
    const folders = [
      folder('parsed', [s('2026-06-05T00:00:00.000Z')]),
      folder('mtime', [s('not-a-date', Date.parse('2026-06-20T00:00:00.000Z'))])
    ]
    expect(aliases(folders, 'recent')).toEqual(['mtime', 'parsed'])
  })

  it('sinks a folder with no sessions (-Infinity) to the end but keeps it', () => {
    const folders = [folder('empty', []), folder('has', [s('2026-06-10T00:00:00.000Z')])]
    expect(aliases(folders, 'recent')).toEqual(['has', 'empty'])
  })
})

describe('sortFolders — name', () => {
  it('orders case-insensitively A→Z by alias', () => {
    const folders = [folder('zeta'), folder('Alpha'), folder('beta')]
    expect(aliases(folders, 'name')).toEqual(['Alpha', 'beta', 'zeta'])
  })

  it('ignores session activity entirely', () => {
    const folders = [
      folder('b', [s('2026-06-20T00:00:00.000Z')]),
      folder('a', [s('2026-06-01T00:00:00.000Z')])
    ]
    expect(aliases(folders, 'name')).toEqual(['a', 'b'])
  })
})

describe('sortFolders — purity & stability', () => {
  it('returns a new array and never mutates the input', () => {
    const input = [folder('b'), folder('a')]
    const snapshot = input.map((f) => f.alias)
    const out = sortFolders(input, 'name')
    expect(out).not.toBe(input)
    expect(input.map((f) => f.alias)).toEqual(snapshot)
  })

  it('keeps input order for equal keys (stable)', () => {
    const folders = [
      folder('dup', [s('2026-06-10T00:00:00.000Z')]),
      folder('dup', [s('2026-06-10T00:00:00.000Z')])
    ]
    const out = sortFolders(folders, 'recent')
    // Same key → first input element stays first (referential identity check).
    expect(out[0]).toBe(folders[0])
    expect(out[1]).toBe(folders[1])
  })
})

describe('sortFolders — anti-jump regression (the reported bug)', () => {
  it('recent reorders when a session is bumped; name does not', () => {
    const top = folder('top', [s('2026-06-20T00:00:00.000Z')])
    const bottom = folder('bottom', [s('2026-06-01T00:00:00.000Z')])
    const folders = [top, bottom]

    // Baseline: `recent` floats the most active; `name` is alphabetical.
    expect(aliases(folders, 'recent')).toEqual(['top', 'bottom'])
    expect(aliases(folders, 'name')).toEqual(['bottom', 'top'])

    // A background session in `bottom` emits output → its activity jumps to now.
    bottom.sessions[0].modified = '2026-06-25T00:00:00.000Z'

    // `recent` now reshuffles `bottom` to the top (the visible "jump").
    expect(aliases(folders, 'recent')).toEqual(['bottom', 'top'])
    // `name` is unaffected — the whole point of the feature.
    expect(aliases(folders, 'name')).toEqual(['bottom', 'top'])
  })
})

/**
 * Name mode orders the top-level list by the label each row SHOWS. A group
 * header shows `group.label` (group alias, main worktree alias or the parent
 * dir name), which can differ from the alias of the member it was sorted by.
 */
describe('sortTopLevelByLabel', () => {
  type GroupFolder = {
    path: string
    pinned: boolean
    alias: string
    repoId?: string
    isMainWorktree?: boolean
    sessions: Array<{
      sessionId: string
      status: 'idle'
      modified: string
      fileMtime: number
    }>
  }

  function gf(alias: string, path: string, over: Partial<GroupFolder> = {}): GroupFolder {
    return { path, pinned: true, alias, sessions: [], ...over }
  }

  function shown(nodes: Array<GroupFolder | FolderGroup<GroupFolder>>): string[] {
    return nodes.map((n) => (isFolderGroup(n) ? n.label : n.alias))
  }

  it('places a repo group by its label, not by the member alias it was first sorted by', () => {
    // Sorted by alias: alpha, Beta, ... — the group lands where "alpha" sits.
    const alpha = gf('alpha', '/w/alpha', { repoId: '/w/zeta/.git', isMainWorktree: false })
    const zeta = gf('Zeta', '/w/zeta', { repoId: '/w/zeta/.git', isMainWorktree: true })
    const beta = gf('Beta', '/w/beta')
    const byAlias = sortFolders([alpha, zeta, beta], 'name')
    const grouped = groupByRepo(byAlias, undefined, { 'repo:/w/zeta/.git': 'Zeta' })
    expect(shown(grouped)).toEqual(['Zeta', 'Beta'])

    expect(shown(sortTopLevelByLabel(grouped, 'name'))).toEqual(['Beta', 'Zeta'])
  })

  it('places a parent-dir group by its group alias', () => {
    const a = gf('a', '/w/org/a')
    const b = gf('b', '/w/org/b')
    const mid = gf('Mid', '/w/mid')
    const grouped = groupByParentDir([a, b, mid], undefined, { 'path:/w/org': 'Zulu Systems' })
    expect(shown(grouped)).toEqual(['Zulu Systems', 'Mid'])

    expect(shown(sortTopLevelByLabel(grouped, 'name'))).toEqual(['Mid', 'Zulu Systems'])
  })

  it('compares case-insensitively and keeps input order for equal labels', () => {
    const nodes = [gf('b', '/w/1'), gf('B', '/w/2'), gf('A', '/w/3')]
    expect(sortTopLevelByLabel(nodes, 'name').map((n) => n.path)).toEqual(['/w/3', '/w/1', '/w/2'])
  })

  it('leaves recent mode untouched (same array content and order)', () => {
    const alpha = gf('alpha', '/w/alpha', { repoId: '/w/zeta/.git', isMainWorktree: false })
    const zeta = gf('Zeta', '/w/zeta', { repoId: '/w/zeta/.git', isMainWorktree: true })
    const beta = gf('Beta', '/w/beta')
    const grouped = groupByRepo([alpha, zeta, beta], undefined, { 'repo:/w/zeta/.git': 'Zeta' })
    expect(sortTopLevelByLabel(grouped, 'recent')).toEqual(grouped)
  })

  it('takes a label getter, for rows whose shown label is derived elsewhere', () => {
    const rows = [{ label: 'zed' }, { label: 'Ant' }]
    expect(sortTopLevelByLabel(rows, 'name', (r) => r.label).map((r) => r.label)).toEqual([
      'Ant',
      'zed'
    ])
  })

  it('returns a new array and never mutates the input', () => {
    const nodes = [gf('b', '/w/b'), gf('a', '/w/a')]
    const out = sortTopLevelByLabel(nodes, 'name')
    expect(out).not.toBe(nodes)
    expect(nodes.map((n) => n.alias)).toEqual(['b', 'a'])
  })
})
