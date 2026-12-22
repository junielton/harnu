// The one answer to "does something Harnu runs still sit in this folder?" (BUG-13): a folder stays
// listed while a Harnu process runs in it or under it, so every door that takes a folder out of the
// sidebar asks here. `pty.ts` is the source and registers itself, so this module loads no node-pty
// and its callers stay testable without it.

import { insideAny, spellingsOf } from './gc/shelve-spellings'

/** A session or a terminal Harnu runs, or is still starting. */
export interface RunningProcess {
  kind: 'session' | 'terminal'
  id: string
  /** The folder it was asked to start in, and the one it actually runs in. */
  folders: string[]
}

let source: () => RunningProcess[] = () => []

export function setRunningProcessSource(fn: () => RunningProcess[]): void {
  source = fn
}

/** What runs in `folder` or under it, comparing every spelling of each path (symlinks). */
export async function runningIn(folder: string): Promise<RunningProcess[]> {
  const all = source()
  if (all.length === 0) return []
  const roots = await spellingsOf(folder)
  const out: RunningProcess[] = []
  for (const p of all) {
    const forms = (await Promise.all(p.folders.map(spellingsOf))).flat()
    if (insideAny(forms, roots)) out.push(p)
  }
  return out
}
