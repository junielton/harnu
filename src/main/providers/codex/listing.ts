/**
 * The past sessions of Codex CLI (T545 F5): what `thread/list` and `thread/read` say. Codex keeps them
 * in its own store, and only an app-server reads it.
 *
 * A running session's server answers when there is one. With none, a server is started for the question
 * and let go of, so its answer stands for {@link REUSE_MS}: the host asks every 30 seconds.
 */
import type { SessionSummary } from '../../../shared/agent-adapter'
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
import { CODEX_PROVIDER_ID } from './provider-id'
import { CodexRpcError } from './rpc-client'

/** Ask one Codex app-server something. Rejects when it cannot answer. */
export type CodexAsk = <T>(method: string, params: unknown) => Promise<T>

export interface CodexListingDeps {
  /** A running session's server, if any. */
  running(): CodexAsk | undefined
  /** Start a server, run `use` against it, and let go of it, whatever happens. */
  borrow<T>(use: (ask: CodexAsk) => Promise<T>): Promise<T>
  now?: () => number
}

export interface CodexListing {
  /** Newest first, at most `limit`. Throws when Codex could not say, never "none" instead. */
  list(o: { limit?: number; cwd?: string; fresh?: boolean }): Promise<SessionSummary[]>
  /** `unknown` when nobody could say. */
  exists(threadId: string): Promise<boolean | 'unknown'>
  /** What the last answer said may no longer hold. */
  forget(): void
}

/** How long an answer stands when a server has to be started to ask again (the operator's choice). */
const REUSE_MS = 10 * 60_000
/** Questions in a row that may fail before the next one waits as long as an answer stands. */
const MAX_FAILURES = 3
const PAGE = 100
const DEFAULT_LIMIT = 200
const TITLE_MAX = 120
/** What Codex 0.180.0 says of a thread that is on no disk. The code alone also means other things. */
const NO_SUCH_THREAD = /^thread not loaded: /

interface ListedThread {
  id?: unknown
  cwd?: unknown
  name?: unknown
  preview?: unknown
  updatedAt?: unknown
  ephemeral?: unknown
  gitInfo?: { branch?: unknown } | null
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '')

function titleOf(t: ListedThread): string {
  const line = (text(t.name).trim() || text(t.preview))
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  return Array.from(line ?? '')
    .slice(0, TITLE_MAX)
    .join('')
}

/** One listed thread as a row, or null for one Harnu could not show or open. */
function summaryOf(t: ListedThread | null): SessionSummary | null {
  if (!t || !text(t.id) || !text(t.cwd) || t.ephemeral === true) return null
  if (typeof t.updatedAt !== 'number' || !Number.isFinite(t.updatedAt)) return null
  const title = titleOf(t)
  const branch = text(t.gitInfo?.branch)
  return {
    nativeId: text(t.id),
    cwd: text(t.cwd),
    ...(title ? { title } : {}),
    ...(branch ? { branch } : {}),
    modifiedAt: t.updatedAt * 1000,
    resumable: true
  }
}

async function readAll(ask: CodexAsk, limit: number, cwd?: string): Promise<SessionSummary[]> {
  const found: SessionSummary[] = []
  let cursor: string | undefined
  while (found.length < limit) {
    const page = await ask<{ data?: unknown; nextCursor?: unknown }>('thread/list', {
      // Codex counts a session Harnu started as `vscode`. Empty `modelProviders` means every one.
      sourceKinds: ['cli', 'vscode', 'appServer'],
      modelProviders: [],
      sortKey: 'updated_at',
      limit: PAGE,
      ...(cwd !== undefined ? { cwd } : {}),
      ...(cursor !== undefined ? { cursor } : {})
    })
    if (!Array.isArray(page?.data)) throw new Error('Codex CLI answered with no list of sessions.')
    const threads = page.data as Array<ListedThread | null>
    withOwner(adapterOwner(CODEX_PROVIDER_ID, 'list'), 'job', () => {
      for (const t of threads) {
        const row = summaryOf(t)
        if (row) found.push(row)
      }
    })
    const next = text(page.nextCursor)
    if (!next || next === cursor) break
    cursor = next
  }
  return found.slice(0, limit)
}

export function createCodexListing(deps: CodexListingDeps): CodexListing {
  const now = deps.now ?? Date.now
  let last: { rows: SessionSummary[]; limit: number; at: number } | null = null
  let failures = 0
  let failedAt = 0
  /** Counts `forget`, so an answer that was on its way then is not kept. */
  let generation = 0

  /** A clock set back makes a time stand for nothing. */
  const recent = (at: number): boolean => now() >= at && now() - at < REUSE_MS

  async function borrowList(limit: number, fresh: boolean): Promise<SessionSummary[]> {
    if (!fresh) {
      if (last && last.limit >= limit && recent(last.at)) return last.rows.slice(0, limit)
      if (failures >= MAX_FAILURES && recent(failedAt)) {
        throw new Error('Codex CLI could not list its sessions; Harnu asks again later.')
      }
    }
    const born = generation
    try {
      const rows = await deps.borrow((ask) => readAll(ask, limit))
      failures = 0
      if (born === generation) last = { rows, limit, at: now() }
      return rows
    } catch (err) {
      failures++
      failedAt = now()
      throw err
    }
  }

  return {
    async list({ limit = DEFAULT_LIMIT, cwd, fresh = false }) {
      const ask = deps.running()
      if (ask) return readAll(ask, limit, cwd)
      const rows = await borrowList(limit, fresh)
      return cwd === undefined ? rows : rows.filter((r) => r.cwd === cwd)
    },
    async exists(threadId) {
      const read = async (ask: CodexAsk): Promise<boolean> => {
        try {
          await ask('thread/read', { threadId })
          return true
        } catch (err) {
          if (err instanceof CodexRpcError && err.code === 'RPC_ERROR') {
            if (NO_SUCH_THREAD.test(err.message)) return false
          }
          throw err
        }
      }
      try {
        const ask = deps.running()
        return await (ask ? read(ask) : deps.borrow(read))
      } catch {
        return 'unknown'
      }
    },
    forget() {
      generation++
      last = null
      failures = 0
    }
  }
}
