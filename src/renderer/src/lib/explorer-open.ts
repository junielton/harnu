/**
 * A file opened from the Explorer (T3): a canvas opens as a canvas tab, any other file as a file tab once its read
 * succeeds (a refused read is reported instead). `preview` is a single click in the tree, the group's preview tab;
 * `pin` a normal tab.
 *
 * Each click starts its own read, and reads resolve in any order (a big file or an image is slower). So every open is
 * tied to the folder's latest request: a preview whose read resolves after a later click in the same folder is dropped,
 * instead of replacing the file the operator clicked last
 * (docs/lessons/code-patterns/010-tie-each-run-of-an-async-action-to-its-own-request.md). A pinned open replaces
 * nothing, so it always lands.
 */
import type { ExplorerEntry } from '../../../preload'
import { hasCanvasSuffix } from './canvas-suffix'

export type ExplorerOpenHow = 'preview' | 'pin'

export interface ExplorerOpenDeps {
  read(path: string): Promise<{ ok: true } | { ok: false; code: string }>
  openFile(folder: string, path: string, how: ExplorerOpenHow): void
  openCanvas(folder: string, path: string, how: ExplorerOpenHow): void
  refuse(code: string): void
}

export function createExplorerOpener(
  deps: ExplorerOpenDeps
): (folder: string, entry: ExplorerEntry, how: ExplorerOpenHow) => void {
  const latest = new Map<string, number>()
  return (folder, entry, how) => {
    if (entry.isDir) return
    const request = (latest.get(folder) ?? 0) + 1
    latest.set(folder, request)
    if (hasCanvasSuffix(entry.path)) {
      deps.openCanvas(folder, entry.path, how)
      return
    }
    void deps.read(entry.path).then((res) => {
      if (how === 'preview' && latest.get(folder) !== request) return
      if (res.ok) deps.openFile(folder, entry.path, how)
      else deps.refuse(res.code)
    })
  }
}
