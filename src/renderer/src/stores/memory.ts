import { defineStore } from 'pinia'
import { ref } from 'vue'
import type {
  ConsolidationView,
  GlobalListResult,
  InjectionRecord,
  Lane,
  MemoryPaneData,
  SessionDigestsResult,
  WaitingRepo
} from '../../../preload'

/** What main lists of the global memory: what waits and what was accepted. */
export type GlobalList = Extract<GlobalListResult, { ok: true }>['data']

/** Where a lesson came from, as a person reads it: main names an unknown repository in English. */
export function originName(label: string, t: (key: string) => string): string {
  return label === 'another repo' ? t('memoryPane.global.anotherRepo') : label
}

/** What the pane and the folder menu show about boot injection (memory U2). */
export interface HandoffInjectionState {
  enabled: boolean
  /** Harnu's per-session hooks are off, so no session is given anything. */
  hooksOff: boolean
  last: InjectionRecord | null
}

/**
 * Project-memory data cache (T79 S3). A thin shared cache over the confined
 * `memory:read` IPC so BOTH the folder-hover cue (`FolderPreview`) and the
 * Memory pane (`MemoryPane`) read a repo's memory without re-probing on every
 * hover — keeping the read OFF the sidebar hot path (the T52 precedent: probe on
 * open, cache, degrade to nothing on failure).
 *
 * Keyed by the folder path the UI addresses (main resolves it to the repo's
 * shared `.harnu/memory/`). A short TTL means a pane that stays open picks up a
 * hand-edited memory on its next explicit reload / re-hover; the pane's reload
 * button forces a bypass.
 */

/** The lines that bound a typed handoff's Notes block; the renderer would print them as text. */
const NOTES_MARKER = /^<!-- harnu:notes:(?:begin|end) -->[ \t]*(?:\r?\n|$)/gm

/**
 * A page as the pane renders it: a typed handoff without the machine data around what a person
 * reads (its frontmatter block and its two Notes marker lines); any other page as it was written.
 */
export function pageProse(page: string): string {
  const block = /^---\r?\n(?:(?!---).*\r?\n)*---[ \t]*(?:\r?\n|$)/.exec(page)?.[0]
  if (!block || !/^kind: handoff[ \t]*\r?$/m.test(block)) return page
  return page
    .slice(block.length)
    .replace(/^(?:\r?\n)+/, '')
    .replace(NOTES_MARKER, '')
}

/** How long a cached read stays fresh before the next `load` re-probes. */
const TTL_MS = 15_000

export const useMemoryStore = defineStore('memory', () => {
  /**
   * Folder path → last-read bundle. Replace the ref (`cache.value = new Map(...)`)
   * on write so Vue reactivity fires for template consumers (same discipline as
   * `byWorktree` in the helpers store).
   */
  const cache = ref<Map<string, MemoryPaneData>>(new Map())

  // Non-reactive bookkeeping (freshness stamps + in-flight dedup) — never drives
  // a template, so it stays off the reactive graph.
  const stamps = new Map<string, number>()
  const inflight = new Map<string, Promise<MemoryPaneData | null>>()

  /** Synchronous cache peek — the value already loaded for `folder`, or `null`. */
  function peek(folder: string): MemoryPaneData | null {
    return cache.value.get(folder) ?? null
  }

  /**
   * Load (or return the cached) memory bundle for `folder`. A fresh cache hit
   * (within {@link TTL_MS}) returns immediately; concurrent callers share one
   * in-flight request. `force` bypasses both — the pane's reload button uses it
   * to pick up hand-edits. A denied/failed read resolves to `null` (the UI shows
   * an empty/steer state) and is NOT cached, so the next attempt retries.
   */
  async function load(folder: string, opts?: { force?: boolean }): Promise<MemoryPaneData | null> {
    if (!folder) return null
    if (!opts?.force) {
      const cached = cache.value.get(folder)
      const at = stamps.get(folder) ?? 0
      if (cached && Date.now() - at < TTL_MS) return cached
      const pending = inflight.get(folder)
      if (pending) return pending
    }

    const req = (async (): Promise<MemoryPaneData | null> => {
      try {
        const res = await window.api.memoryRead(folder)
        if (res.ok) {
          const next = new Map(cache.value)
          next.set(folder, res.data)
          cache.value = next
          stamps.set(folder, Date.now())
          return res.data
        }
        return null
      } catch {
        return null
      } finally {
        inflight.delete(folder)
      }
    })()

    inflight.set(folder, req)
    return req
  }

  /** Drop a folder's cached bundle so the next `load` re-probes (e.g. on write). */
  function invalidate(folder: string): void {
    stamps.delete(folder)
    inflight.delete(folder)
    if (!cache.value.has(folder)) return
    const next = new Map(cache.value)
    next.delete(folder)
    cache.value = next
  }

  const injections = ref<Map<string, HandoffInjectionState>>(new Map())

  function keepInjection(folder: string, state: HandoffInjectionState): void {
    injections.value = new Map(injections.value).set(folder, state)
  }

  /** The last state read for `folder`, or `null`. */
  function peekInjection(folder: string): HandoffInjectionState | null {
    return injections.value.get(folder) ?? null
  }

  /** Never cached: a session started a moment ago has to show. Null when it cannot be read. */
  async function loadInjection(folder: string): Promise<HandoffInjectionState | null> {
    if (!folder) return null
    try {
      const [setting, newest, hooks] = await Promise.all([
        window.api.memoryHandoffInjectionGet(folder),
        window.api.memoryLastInjection(folder),
        window.api.hooksStatus()
      ])
      if (!setting.ok || !newest.ok) return null
      const state = {
        enabled: setting.enabled,
        hooksOff: hooks.injectPerSession === false,
        last: newest.last
      }
      keepInjection(folder, state)
      return state
    } catch {
      return null
    }
  }

  async function setInjectionEnabled(folder: string, enabled: boolean): Promise<void> {
    const res = await window.api.memoryHandoffInjectionSet(folder, enabled)
    if (!res.ok) return
    const before = peekInjection(folder)
    keepInjection(folder, {
      hooksOff: before?.hooksOff ?? false,
      last: before?.last ?? null,
      enabled: res.enabled
    })
  }

  /** Folder path → whether its sessions leave a digest, as last read. */
  const digestSwitches = ref<Map<string, boolean>>(new Map())
  /** The switch file, while it cannot be read: capture is then stopped for every folder. */
  const digestsUnreadable = ref<string | null>(null)

  /** Keeps what an answer of the digest switch says; returns the folder's value, when it has one. */
  function keepDigests(folder: string, res: SessionDigestsResult): boolean | null {
    if (res.ok) {
      digestsUnreadable.value = null
      digestSwitches.value = new Map(digestSwitches.value).set(folder, res.enabled)
      return res.enabled
    }
    if (res.code === 'switch-unreadable') {
      digestsUnreadable.value = res.file
      // No value read before may still be shown: none of them holds now.
      digestSwitches.value = new Map()
    }
    return null
  }

  /** The last value read for `folder`, or `null`. */
  function peekSessionDigests(folder: string): boolean | null {
    return digestSwitches.value.get(folder) ?? null
  }

  async function loadSessionDigests(folder: string): Promise<boolean | null> {
    if (!folder) return null
    try {
      return keepDigests(folder, await window.api.memorySessionDigestsGet(folder))
    } catch {
      return null
    }
  }

  /** Reads again each folder's switch held here: the default they may follow changed. */
  async function reloadSessionDigests(): Promise<void> {
    await Promise.all([...digestSwitches.value.keys()].map(loadSessionDigests))
  }

  async function setSessionDigestsEnabled(folder: string, enabled: boolean): Promise<void> {
    keepDigests(folder, await window.api.memorySessionDigestsSet(folder, enabled))
  }

  // Memory U3: folder → what its consolidation last did. Not cached by TTL: it changes on its own
  // as the runner ticks, and reading it is cheap enough to ask every time the pane does.
  const views = ref<Map<string, ConsolidationView>>(new Map())

  /** The consolidation view last read for `folder`, or `null` when there is none to show. */
  function consolidation(folder: string): ConsolidationView | null {
    return views.value.get(folder) ?? null
  }

  async function loadConsolidation(folder: string): Promise<void> {
    if (!folder) return
    let res: Awaited<ReturnType<typeof window.api.memoryConsolidationView>> | null = null
    try {
      res = await window.api.memoryConsolidationView(folder)
    } catch {
      // No view: the pane shows the folder as not consolidating.
    }
    const next = new Map(views.value)
    if (res?.ok) next.set(folder, res.data)
    else next.delete(folder)
    views.value = next
  }

  // Memory U3 S-5: folder → the proposals its lane lists.
  const lanes = ref<Map<string, Lane>>(new Map())

  function lane(folder: string): Lane | null {
    return lanes.value.get(folder) ?? null
  }

  async function loadLane(folder: string): Promise<void> {
    if (!folder) return
    let res: Awaited<ReturnType<typeof window.api.memoryProposals>> | null = null
    try {
      res = await window.api.memoryProposals(folder)
    } catch {
      // No answer: the lane keeps what it last listed.
    }
    if (!res?.ok) return
    lanes.value = new Map(lanes.value).set(folder, res.data)
  }

  /** Repositories with proposals waiting: one "Needs you" row each. */
  const waiting = ref<WaitingRepo[]>([])

  async function loadWaiting(): Promise<void> {
    const res = await window.api.memoryProposalsWaiting?.().catch(() => null)
    waiting.value = res?.ok ? res.data : []
  }

  // Memory U4: the global memory, the same for every project. The pane's number, the "review" tab
  // and Needs you all read this one list.
  const globalList = ref<GlobalList | null>(null)
  /** The last read of the global memory failed: what it holds is not known. */
  const globalFailed = ref(false)

  async function loadGlobal(): Promise<void> {
    let res: GlobalListResult | null = null
    try {
      res = await window.api.memoryGlobalList()
    } catch {
      // No answer is a read that failed.
    }
    globalFailed.value = !res?.ok
    if (res?.ok) globalList.value = res.data
  }

  /** How many wait for a yes in this folder's pane: its own proposals and the lessons for every project. */
  function waitingCount(folder: string): number {
    return (lane(folder)?.parked.length ?? 0) + (globalList.value?.pending.length ?? 0)
  }

  /** The repository folder whose pane was asked to show "review", until a pane takes it. */
  const proposedAsked = ref<string | null>(null)

  return {
    cache,
    peek,
    load,
    invalidate,
    peekInjection,
    loadInjection,
    setInjectionEnabled,
    peekSessionDigests,
    digestsUnreadable,
    loadSessionDigests,
    reloadSessionDigests,
    setSessionDigestsEnabled,
    consolidation,
    loadConsolidation,
    lane,
    loadLane,
    waiting,
    loadWaiting,
    globalList,
    globalFailed,
    loadGlobal,
    waitingCount,
    proposedAsked
  }
})
