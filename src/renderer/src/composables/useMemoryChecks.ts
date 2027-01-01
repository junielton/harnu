import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import type { CheckRow } from '../../../preload'

/**
 * What of a repository's memory needs a look (memory safe store S-10), for one Memory pane: the
 * pane counts the entries on its "review" tab and the checks line lists them. It is asked when the
 * pane reads the memory and when Harnu writes to it, never on a timer.
 */

/** Whether git is installed is a fact of the computer: once heard, every line is drawn for it. */
const gitMissing = ref(false)

/** A row across two answers. The count of the flags behind a fifth one changes; the row does not. */
export const checkKey = (row: CheckRow): string =>
  `${row.entries.map((e) => e.id).join(' ')} ${row.flag.kind} ${row.flag.detail.replace(/ \(and \d+ more\)$/, '')}`

export interface MemoryChecks {
  status: Ref<'checking' | 'ready' | 'failed'>
  /** What needs a look, without what is being dismissed. */
  rows: Ref<CheckRow[]>
  /** How many entries those rows flag. */
  count: Ref<number>
  /** The rows whose Dismiss could not be written, by {@link checkKey}. */
  refused: Ref<Set<string>>
  gitMissing: Ref<boolean>
  /** Whether a write to the memory at `dir` can change what is listed. Unknown says it can. */
  concerns(dir: string | undefined): boolean
  load(): Promise<void>
  dismiss(row: CheckRow): Promise<boolean>
}

export function useMemoryChecks(folder: () => string): MemoryChecks {
  const status = ref<'checking' | 'ready' | 'failed'>('checking')
  const listed = ref<CheckRow[]>([])
  /** Dismissed here, and not yet listed without them. */
  const leaving = ref(new Set<string>())
  /** The rows whose Dismiss could not be written. */
  const refused = ref(new Set<string>())
  let alive = true
  /** This repository's memory and the global one, once an answer has named them. */
  let dirs: string[] | undefined
  let running: { at: string; again: boolean; done: Promise<void> } | null = null

  const rows = computed(() => listed.value.filter((r) => !leaving.value.has(checkKey(r))))
  /** Entries, not flags: one with two flags is one. */
  const count = computed(() => new Set(rows.value.flatMap((r) => r.entryIds)).size)

  /** An answer for another folder, or one that comes after the pane closed, is dropped. */
  const stale = (at: string): boolean => !alive || at !== folder()

  async function ask(at: string): Promise<void> {
    let res: Awaited<ReturnType<typeof window.api.memoryChecks>> | null = null
    try {
      res = await window.api.memoryChecks(at)
    } catch {
      // No answer reads as a failed check.
    }
    if (stale(at)) return
    listed.value = res?.ok ? res.data.rows : []
    if (res?.ok) {
      gitMissing.value = res.data.gitMissing
      dirs = res.data.dirs
    }
    status.value = res?.ok ? 'ready' : 'failed'
  }

  /** Asked while it is being asked, it is asked once more afterwards. */
  function load(): Promise<void> {
    const at = folder()
    if (!at) return Promise.resolve()
    if (running?.at === at) {
      running.again = true
      return running.done
    }
    if (status.value === 'failed') status.value = 'checking'
    const run = { at, again: false, done: Promise.resolve() }
    running = run
    run.done = (async () => {
      try {
        do {
          run.again = false
          await ask(at)
        } while (run.again && !stale(at))
      } finally {
        if (running === run) running = null
      }
    })()
    return run.done
  }

  const changed = (set: typeof leaving, key: string, held: boolean): void => {
    const next = new Set(set.value)
    if (held) next.add(key)
    else next.delete(key)
    set.value = next
  }

  /** The row leaves at once, and comes back if the write failed. False says it did. */
  async function dismiss(row: CheckRow): Promise<boolean> {
    const at = folder()
    const key = checkKey(row)
    if (leaving.value.has(key)) return true
    changed(leaving, key, true)
    changed(refused, key, false)
    // A plain copy: a reactive object does not cross to main.
    const res = await window.api.memoryChecksDismiss(at, { ...row.flag }).catch(() => null)
    if (stale(at)) return true
    if (res?.ok) await load()
    else changed(refused, key, true)
    changed(leaving, key, false)
    return !!res?.ok
  }

  const concerns = (dir: string | undefined): boolean => !dir || !dirs || dirs.includes(dir)

  watch(folder, () => {
    dirs = undefined
    status.value = 'checking'
    listed.value = []
    leaving.value = new Set()
    refused.value = new Set()
  })
  onScopeDispose(() => (alive = false))

  return { status, rows, count, refused, gitMissing, concerns, load, dismiss }
}

/**
 * Brings the decision `id` into view on the rendered `decisions` page: the block its `> entry:`
 * stamp closes starts after the stamp of the one before.
 */
export function revealEntry(body: HTMLElement, id: string): void {
  const stamp = [...body.querySelectorAll('blockquote')].find((q) =>
    q.textContent?.includes(`entry: ${id}`)
  )
  if (!stamp) return
  const ends = (el: Element): boolean =>
    el.tagName === 'BLOCKQUOTE' && !!el.textContent?.includes('provenance:')
  let first: Element = stamp
  while (first.previousElementSibling && !ends(first.previousElementSibling)) {
    first = first.previousElementSibling
  }
  // The first entry of a page follows its heading and guidance, which are not part of it.
  if (!first.previousElementSibling) {
    while (first !== stamp && /^(H1|BLOCKQUOTE)$/.test(first.tagName)) {
      first = first.nextElementSibling!
    }
  }
  first.scrollIntoView?.({ block: 'start' })
}
