/**
 * T3 — a file opened from the Explorer (review of PR #446): each click starts its own read, so a slow read must not
 * land after a later click and replace the file the operator clicked last
 * (docs/lessons/code-patterns/010-tie-each-run-of-an-async-action-to-its-own-request.md).
 */
import { describe, expect, it, vi } from 'vitest'
import { createExplorerOpener, type ExplorerOpenDeps } from '../src/renderer/src/lib/explorer-open'

type Read = Awaited<ReturnType<ExplorerOpenDeps['read']>>

function setup() {
  const pending = new Map<string, (r: Read) => void>()
  const deps = {
    read: vi.fn((path: string) => new Promise<Read>((resolve) => pending.set(path, resolve))),
    openFile: vi.fn(),
    openCanvas: vi.fn(),
    refuse: vi.fn()
  }
  const open = createExplorerOpener(deps)
  const resolve = async (path: string, r: Read = { ok: true }): Promise<void> => {
    pending.get(path)!(r)
    await Promise.resolve()
    await Promise.resolve()
  }
  return { deps, open, resolve }
}

const entry = (path: string, isDir = false) => ({ path, isDir }) as never

describe('createExplorerOpener', () => {
  it('drops a preview read that resolves after a later click', async () => {
    const { deps, open, resolve } = setup()
    open('/w', entry('/w/big.png'), 'preview')
    open('/w', entry('/w/small.md'), 'preview')
    await resolve('/w/small.md')
    await resolve('/w/big.png')
    expect(deps.openFile.mock.calls).toEqual([['/w', '/w/small.md', 'preview']])
  })

  it('a canvas click also supersedes a pending preview read', async () => {
    const { deps, open, resolve } = setup()
    open('/w', entry('/w/a.md'), 'preview')
    open('/w', entry('/w/b.harnucanvas.json'), 'preview')
    await resolve('/w/a.md')
    expect(deps.openCanvas.mock.calls).toEqual([['/w', '/w/b.harnucanvas.json', 'preview']])
    expect(deps.openFile).not.toHaveBeenCalled()
  })

  it('a pinned open still lands after a later click, since it replaces nothing', async () => {
    const { deps, open, resolve } = setup()
    open('/w', entry('/w/a.md'), 'pin')
    open('/w', entry('/w/b.md'), 'preview')
    await resolve('/w/b.md')
    await resolve('/w/a.md')
    expect(deps.openFile.mock.calls).toEqual([
      ['/w', '/w/b.md', 'preview'],
      ['/w', '/w/a.md', 'pin']
    ])
  })

  it('keeps each folder apart', async () => {
    const { deps, open, resolve } = setup()
    open('/w', entry('/w/a.md'), 'preview')
    open('/v', entry('/v/b.md'), 'preview')
    await resolve('/w/a.md')
    expect(deps.openFile).toHaveBeenCalledWith('/w', '/w/a.md', 'preview')
  })

  it('reports a refused read of the latest click, and ignores directories', async () => {
    const { deps, open, resolve } = setup()
    open('/w', entry('/w/dir', true), 'preview')
    expect(deps.read).not.toHaveBeenCalled()
    open('/w', entry('/w/a.bin'), 'preview')
    await resolve('/w/a.bin', { ok: false, code: 'binary' })
    expect(deps.refuse).toHaveBeenCalledWith('binary')
    expect(deps.openFile).not.toHaveBeenCalled()
  })
})
