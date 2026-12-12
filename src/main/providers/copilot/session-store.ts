/**
 * Copilot CLI's sessions on disk (T545 D1, A4): `$COPILOT_HOME/session-state/<id>/` holds
 * `workspace.yaml` (id, cwd, name, branch, timestamps) and `events.jsonl` (the event log, whose
 * first line is `session.start` with `data.context.cwd`). Read-only, async, and never a state: a
 * listing says what sessions exist, not what they are doing (spec §9).
 */
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SessionSummary } from '../../../shared/agent-adapter'
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
import { COPILOT_PROVIDER_ID } from './provider-id'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The most of `events.jsonl` a listing reads: enough for `session.start`, never the whole log. */
const EVENTS_HEAD_BYTES = 4096

export const LIST_LIMIT_DEFAULT = 200
/** Sessions summarized at once: a large store must not open every session's files together. */
export const LIST_CONCURRENCY = 16

/** `fn` over `items`, at most `limit` at once, results in input order. */
async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

export interface WorkspaceYaml {
  id?: string
  cwd?: string
  name?: string
  branch?: string
  updatedAt?: number
}

function unquote(raw: string): string {
  const v = raw.trim()
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'"))
    return v.slice(1, -1).replace(/''/g, "'")
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string
    } catch {
      return v.slice(1, -1)
    }
  }
  return v
}

/** Top-level scalars of `workspace.yaml` only, tolerant; no YAML dependency. */
export function readWorkspaceYaml(text: string): WorkspaceYaml {
  const out: WorkspaceYaml = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^([a-z_]+):[ \t]+(.+)$/.exec(line)
    if (!m) continue
    const value = unquote(m[2])
    if (value === '') continue
    switch (m[1]) {
      case 'id':
        out.id = value
        break
      case 'cwd':
        out.cwd = value
        break
      case 'name':
        out.name = value
        break
      case 'branch':
        out.branch = value
        break
      case 'updated_at': {
        const t = Date.parse(value)
        if (Number.isFinite(t)) out.updatedAt = t
        break
      }
    }
  }
  return out
}

/** `data.context.cwd` of the log's first line, from at most its first 4 KiB. */
async function cwdFromEvents(path: string): Promise<string | undefined> {
  const h = await open(path, 'r')
  try {
    const buf = Buffer.alloc(EVENTS_HEAD_BYTES)
    const { bytesRead } = await h.read(buf, 0, EVENTS_HEAD_BYTES, 0)
    const first = buf.subarray(0, bytesRead).toString('utf8').split('\n')[0]
    const ev = JSON.parse(first) as { type?: unknown; data?: { context?: { cwd?: unknown } } }
    const cwd = ev.type === 'session.start' ? ev.data?.context?.cwd : undefined
    return typeof cwd === 'string' && cwd !== '' ? cwd : undefined
  } catch {
    return undefined
  } finally {
    await h.close()
  }
}

const isMissing = (err: unknown): boolean =>
  (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ||
  (err as NodeJS.ErrnoException | null)?.code === 'ENOTDIR'

async function summarize(root: string, id: string): Promise<SessionSummary | null> {
  const dir = join(root, id)
  const events = join(dir, 'events.jsonl')
  const [yamlText, eventsStat, dirStat] = await Promise.all([
    readFile(join(dir, 'workspace.yaml'), 'utf8').catch(() => null),
    stat(events).catch(() => null),
    stat(dir).catch(() => null)
  ])
  if (!dirStat?.isDirectory()) return null
  const yaml = yamlText !== null ? readWorkspaceYaml(yamlText) : {}
  const cwd = yaml.cwd ?? (eventsStat ? await cwdFromEvents(events) : undefined)
  if (cwd === undefined) return null
  return {
    nativeId: id,
    cwd,
    ...(yaml.name !== undefined ? { title: yaml.name } : {}),
    ...(yaml.branch !== undefined ? { branch: yaml.branch } : {}),
    modifiedAt: Math.round((eventsStat ?? dirStat).mtimeMs),
    resumable: eventsStat !== null
  }
}

const cursorOf = (s: SessionSummary): string => `${s.modifiedAt}:${s.nativeId}`

/** Newest first, then by id; a cursor is the last `modifiedAt:id` of the previous page. */
function before(s: SessionSummary, cursor: string): boolean {
  const i = cursor.indexOf(':')
  const at = Number(cursor.slice(0, i))
  const id = cursor.slice(i + 1)
  return s.modifiedAt < at || (s.modifiedAt === at && s.nativeId > id)
}

/**
 * One page of Copilot's sessions under `root` (`$COPILOT_HOME/session-state`). A missing root is
 * an empty page; a root Harnu cannot read throws, so a caller can tell "none" from "could not look".
 */
export async function listCopilotSessions(
  root: string,
  req: { cwd?: string; cursor?: string; limit?: number }
): Promise<{ sessions: SessionSummary[]; cursor: string }> {
  let names: string[]
  try {
    names = await readdir(root)
  } catch (err) {
    if (isMissing(err)) return { sessions: [], cursor: '' }
    throw err
  }
  const summaries = await mapBounded(
    names.filter((n) => UUID_RE.test(n)),
    LIST_CONCURRENCY,
    (n) => summarize(root, n)
  )
  // T545 D8: the sort over the whole store is the listing's one synchronous segment (P9).
  return withOwner(adapterOwner(COPILOT_PROVIDER_ID, 'list'), 'job', () => {
    const all = summaries
      .filter((s): s is SessionSummary => s !== null)
      .filter((s) => req.cwd === undefined || s.cwd === req.cwd)
      .sort((a, b) => b.modifiedAt - a.modifiedAt || a.nativeId.localeCompare(b.nativeId))
    const after = req.cursor ? all.filter((s) => before(s, req.cursor as string)) : all
    const page = after.slice(0, Math.max(1, req.limit ?? LIST_LIMIT_DEFAULT))
    return { sessions: page, cursor: page.length > 0 ? cursorOf(page[page.length - 1]) : '' }
  })
}

/** Whether Copilot has a resumable session `id` under `root`; `unknown` when the root cannot be read. */
export async function copilotSessionExists(root: string, id: string): Promise<boolean | 'unknown'> {
  if (!UUID_RE.test(id)) return false
  try {
    await readdir(root)
  } catch (err) {
    return isMissing(err) ? false : 'unknown'
  }
  try {
    return (await stat(join(root, id, 'events.jsonl'))).isFile()
  } catch (err) {
    return isMissing(err) ? false : 'unknown'
  }
}
