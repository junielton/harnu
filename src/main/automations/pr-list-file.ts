/**
 * T83: `<userData>/pr-lists/<hash>.json`, the last PR list of each repo, so the PR stack opens on it
 * right after a launch, marked with its age, while GitHub is asked. One file per repo root, at most
 * {@link PR_LISTS_MAX}. It follows every good read of the shared reader and writes a repo at most once
 * every {@link PR_LIST_SAVE_MS}: a list is a few hundred KB, and automations can read one a minute.
 *
 * Only a screen shows it. It is never handed to the reader, whose last read is what the automations
 * compare the next one with: an old list there would start runs for things that happened long ago.
 *
 * Anything it cannot trust is "nothing saved". Electron-free on purpose.
 */

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile } from '../mcp/atomic-write'
import type { GithubReader, PrSnapshot } from './github-reader'
import { parsePrRecords } from './github-reader-core'

const VERSION = 1

/** A repo's list is written at most this often; the newest read waits its turn. */
export const PR_LIST_SAVE_MS = 5 * 60_000

/** Lists kept; the one saved longest ago leaves first. */
export const PR_LISTS_MAX = 30

export interface PrListFilesDeps {
  /** The folder the lists live in. Read per call: `userData` is not known at import. */
  dir(): string
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
}

export interface PrListFiles {
  /** The saved list of `repo` (a repo root), or `null`. */
  read(repo: string): Promise<PrSnapshot | null>
  save(repo: string, list: PrSnapshot): Promise<void>
  /** Save what `reader` reads from now on. Returns the stop. */
  follow(reader: Pick<GithubReader, 'onRead'>): () => void
}

export function createPrListFiles(deps: PrListFilesDeps): PrListFiles {
  const fileOf = (repo: string): string =>
    join(deps.dir(), `${createHash('sha256').update(repo).digest('hex').slice(0, 32)}.json`)

  async function read(repo: string): Promise<PrSnapshot | null> {
    try {
      const v: unknown = JSON.parse(await fs.readFile(fileOf(repo), 'utf8'))
      if (!v || typeof v !== 'object') return null
      const { version, repo: of, at, prs } = v as Record<string, unknown>
      if (version !== VERSION || of !== repo || !Array.isArray(prs)) return null
      if (typeof at !== 'number' || !Number.isFinite(at) || at > deps.now()) return null
      return { at, prs: parsePrRecords(prs) }
    } catch {
      return null
    }
  }

  /** Drop the lists past {@link PR_LISTS_MAX}, oldest first. */
  async function prune(): Promise<void> {
    const names = (await fs.readdir(deps.dir())).filter((n) => /^[0-9a-f]{32}\.json$/.test(n))
    if (names.length <= PR_LISTS_MAX) return
    const aged = await Promise.all(
      names.map(async (n) => {
        const file = join(deps.dir(), n)
        return { file, at: (await fs.stat(file)).mtimeMs }
      })
    )
    aged.sort((a, b) => b.at - a.at)
    for (const { file } of aged.slice(PR_LISTS_MAX)) await fs.rm(file, { force: true })
  }

  async function save(repo: string, list: PrSnapshot): Promise<void> {
    await fs.mkdir(deps.dir(), { recursive: true, mode: 0o700 })
    const body = JSON.stringify({ version: VERSION, repo, at: list.at, prs: list.prs })
    await atomicWriteFile(fileOf(repo), body, 0o600)
    await prune()
  }

  function follow(reader: Pick<GithubReader, 'onRead'>): () => void {
    /** Per repo: when it was last written, and the newer list that waits for its turn. */
    const state = new Map<string, { savedAt: number; waiting: PrSnapshot | null }>()
    const write = (repo: string, list: PrSnapshot): void => {
      state.set(repo, { savedAt: deps.now(), waiting: null })
      save(repo, list).catch((err) => console.warn('[pr-lists] could not save a PR list', err))
    }
    return reader.onRead((e) => {
      if (e.kind !== 'prs' || e.read.status !== 'ok' || !e.read.current) return
      const { repo } = e
      const s = state.get(repo)
      const wait = s ? s.savedAt + PR_LIST_SAVE_MS - deps.now() : 0
      if (!s || wait <= 0) return write(repo, e.read.current)
      if (!s.waiting) {
        deps.setTimeout(() => {
          const due = state.get(repo)?.waiting
          if (due) write(repo, due)
        }, wait)
      }
      s.waiting = e.read.current
    })
  }

  return { read, save, follow }
}
