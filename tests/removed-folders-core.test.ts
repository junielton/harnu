import { describe, expect, it } from 'vitest'
import {
  candidateRoots,
  goneRoots,
  withoutRemovedFolders
} from '../src/main/gc/removed-folders-core'

/** T24: the pure half of keeping removed folders out of the sidebar's folder list. */

const P = 'linux'
const WT = '/ws/trees/PROJ-231-wave-1'

describe('removed folders core', () => {
  it('probes only recorded roots that hold a listed folder, once each', () => {
    expect(candidateRoots([WT, `${WT}/`, '/ws/trees/other'], [`${WT}/api`, '/ws/www'], P)).toEqual([
      WT
    ])
    expect(candidateRoots([], [WT], P)).toEqual([])
    expect(candidateRoots([WT], [], P)).toEqual([])
    // A sibling whose name only starts the same is not inside.
    expect(candidateRoots([WT], [`${WT}-b`], P)).toEqual([])
  })

  it('a root is gone only when confirmed missing and not shelved', () => {
    const ex = new Map([
      [WT, 'missing' as const],
      ['/ws/trees/b', 'unknown' as const],
      ['/ws/trees/c', 'exists' as const],
      ['/ws/trees/d', 'missing' as const]
    ])
    expect(
      goneRoots([WT, '/ws/trees/b', '/ws/trees/c', '/ws/trees/d'], ex, ['/ws/trees/d'], P)
    ).toEqual([WT])
    // A root inside a shelved worktree is kept too.
    expect(goneRoots([`${WT}/api`], new Map([[`${WT}/api`, 'missing' as const]]), [WT], P)).toEqual(
      []
    )
  })

  it('drops the root and every folder under it, and keeps the array when nothing drops', () => {
    const list = [{ path: WT }, { path: `${WT}/api` }, { path: '/ws/www' }]
    expect(withoutRemovedFolders(list, [WT], P).map((f) => f.path)).toEqual(['/ws/www'])
    expect(withoutRemovedFolders(list, [], P)).toBe(list)
    expect(withoutRemovedFolders(list, ['/elsewhere'], P)).toBe(list)
    // darwin folds case, as its default filesystem does.
    expect(withoutRemovedFolders([{ path: '/WS/Trees/X' }], ['/ws/trees/x'], 'darwin')).toEqual([])
  })

  it('a root that only contains a shelved worktree is gone, and only the shelved rows stay', () => {
    const inner = `${WT}/.claude/worktrees/y`
    const gone = goneRoots([WT], new Map([[WT, 'missing' as const]]), [inner], P)
    expect(gone).toEqual([WT])
    const list = [WT, `${WT}/api`, inner, `${inner}/api`, `${inner}-2`].map((p) => ({ path: p }))
    expect(withoutRemovedFolders(list, gone, P, [inner]).map((f) => f.path)).toEqual([
      inner,
      `${inner}/api`
    ])
  })

  it('compares the spellings it is given, for a root and for a row', () => {
    const viaLink = '/link/PROJ-231-wave-1'
    const spellings = new Map([[viaLink, [viaLink, WT]]])
    const ex = new Map([[viaLink, 'missing' as const]])
    expect(goneRoots([viaLink], ex, [WT], P)).toEqual([viaLink])
    expect(goneRoots([viaLink], ex, [WT], P, spellings)).toEqual([])
    const list = [{ path: viaLink }]
    expect(withoutRemovedFolders(list, ['/link'], P, [WT])).toEqual([])
    expect(withoutRemovedFolders(list, ['/link'], P, [WT], spellings)).toBe(list)
  })

  it('a hollow root is gone, and the rows the shell says to keep stay', () => {
    const gone = goneRoots([WT], new Map([[WT, 'hollow' as const]]), [], P)
    expect(gone).toEqual([WT])
    const list = [WT, `${WT}/api`, `${WT}/y`].map((p) => ({ path: p }))
    expect(withoutRemovedFolders(list, gone, P, [], undefined, new Set([`${WT}/y`]))).toEqual([
      { path: `${WT}/y` }
    ])
  })
})
