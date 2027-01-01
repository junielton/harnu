/**
 * The verbs' side of the store (spec "What gets recorded"). The id comes first and the recording last: a
 * verb asks for the id before it opens anything, sends it with the open so the tab stores it, and records
 * after its own effect. Nothing here can fail a verb, and the answer waits for the record only so long: an
 * error goes to the audit log.
 */
import { promises as fs } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { artifactKindOfFile, isArtifactTarget } from '../../shared/artifact-rule'
import type { ArtifactVia } from '../../shared/artifacts'
import { canonicalSessionId } from '../../shared/session-id'
import { mainCheckoutRoot, repoRoot } from '../data-dir'
import {
  BINARY_SNIFF_BYTES,
  MAX_MARKDOWN_BYTES,
  imageMimeType,
  looksBinary
} from '../markdown-core'
import { MAX_PAGE_HTML_BYTES, isInsideFolder } from '../browser/page-url'
import { appendAudit } from '../mcp/audit-log'
import { createArtifactStore, mayRecord, type ArtifactSource } from './store'

export interface ArtifactAsk {
  /** The folder the call was made in. */
  folder: string
  via: ArtifactVia
  /** The proven opener, else the declared id, else `null`. */
  sessionId: string | null
  /** The title main shows for that session, or `null`. */
  sessionName: string | null
}

export interface ArtifactShow {
  /** Sent with the open. Absent: this is not recorded. */
  artifactId?: string
  /** Write the record. Never throws; resolves to the id it was written under, or `null`. */
  record(): Promise<string | null>
}

export const NOT_RECORDED: ArtifactShow = { record: async () => null }

/**
 * For a verb whose service calls `record()` itself: the hook it takes, and the field its answer adds once the
 * record is there.
 */
export function trackedArtifact<A extends unknown[]>(
  prepare: (...args: A) => Promise<ArtifactShow>
): {
  prepare: (...args: A) => Promise<ArtifactShow>
  answer: () => Promise<{ artifactId?: string }>
} {
  let written: Promise<string | null> = Promise.resolve(null)
  return {
    async prepare(...args: A) {
      const show = await prepare(...args)
      return { ...show, record: () => (written = show.record()) }
    },
    answer: () => answerOf(written)
  }
}

/** How long an answer waits for the record. A store on a slow disk must not hold the verb. */
const ANSWER_WAIT_MS = 2000

/**
 * What an answer says of the record: nothing when there is none, or when it is not there in time. The
 * recording goes on either way.
 */
export async function answerOf(written: Promise<string | null>): Promise<{ artifactId?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((done) => (timer = setTimeout(done, ANSWER_WAIT_MS, null)))
  const artifactId = await Promise.race([written, late])
  clearTimeout(timer)
  return artifactId ? { artifactId } : {}
}

const pending = new Set<Promise<unknown>>()

/** Every recording already started has ended. */
export async function recordingIdle(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending])
}

function failed(ask: ArtifactAsk, err: unknown): void {
  appendAudit({
    ts: Date.now(),
    tool: ask.via,
    folder: ask.folder,
    verdict: 'allow',
    disclosedPayloadSummary: err instanceof Error ? err.message.slice(0, 200) : String(err),
    result: 'artifact-record-failed'
  })
}

export async function prepareArtifact(
  ask: ArtifactAsk,
  target: ArtifactSource
): Promise<ArtifactShow> {
  try {
    if ('file' in target && !(await mayRecord(ask.folder, target.file))) return NOT_RECORDED
    const store = createArtifactStore(ask.folder)
    const artifactId = await store.reserveId(target)
    return {
      artifactId,
      record() {
        const run = store
          .record({
            worktree: ask.folder,
            via: ask.via,
            sessionId: ask.sessionId ? canonicalSessionId(ask.sessionId) : null,
            sessionName: ask.sessionName,
            target,
            id: artifactId
          })
          .then((written) => written?.id ?? null)
          .catch((err: unknown) => {
            failed(ask, err)
            return null
          })
          .finally(() => pending.delete(run))
        pending.add(run)
        return run
      }
    }
  } catch (err) {
    failed(ask, err)
    return NOT_RECORDED
  }
}

/** A file of the store that is not part of a snapshot: the index and the records themselves. */
function isStoreBookkeeping(file: string): boolean {
  const parts = file.split(sep)
  const at = parts.lastIndexOf('artifacts')
  return at > 0 && parts[at - 1] === '.harnu' && parts[at + 2] !== 'files'
}

/** A file under a data dir of this repo or one of its worktrees. */
function isArtifactOfRepo(folder: string, file: string): boolean {
  if (!isArtifactTarget({ type: 'file', path: file })) return false
  if (isStoreBookkeeping(file)) return false
  if (mainCheckoutRoot(folder) === null) return isInsideFolder(resolve(folder), file)
  return repoRoot(dirname(file)) === repoRoot(folder)
}

/** The pane's size limits: a page in the live panel has its own, everything in the viewer the viewer's. */
export const fitsPane = (bytes: number, pane: 'panel' | 'viewer'): boolean =>
  bytes <= (pane === 'panel' ? MAX_PAGE_HTML_BYTES : MAX_MARKDOWN_BYTES)

/** Would the operator see it? */
async function isShown(file: string): Promise<boolean> {
  const st = await fs.stat(file).catch(() => null)
  if (!st?.isFile()) return false
  if (artifactKindOfFile(file) === 'page') return fitsPane(st.size, 'panel')
  if (!fitsPane(st.size, 'viewer')) return false
  return viewerCanRead(file)
}

/** An image, or a text file: the viewer pane shows it, whatever its size. */
export async function viewerCanRead(file: string): Promise<boolean> {
  if (imageMimeType(file) !== null) return true
  const handle = await fs.open(file, 'r')
  try {
    const head = Buffer.alloc(BINARY_SNIFF_BYTES)
    const { bytesRead } = await handle.read(head, 0, BINARY_SNIFF_BYTES, 0)
    return !looksBinary(head.subarray(0, bytesRead))
  } finally {
    await handle.close()
  }
}

/**
 * `open_file` renders this file instead of showing its text: an `.html` artifact of the repo (D-3). Asked apart
 * from the recording, so a page whose recording fails is still a page.
 */
export async function isArtifactPage(folder: string, file: string): Promise<boolean> {
  try {
    if (artifactKindOfFile(file) !== 'page') return false
    return isArtifactOfRepo(folder, file) && (await isShown(file))
  } catch {
    return false
  }
}

/** `open_file`: only a deliverable is recorded, never a source file the agent wanted read. */
export async function prepareOpenedFile(ask: ArtifactAsk, file: string): Promise<ArtifactShow> {
  try {
    if (!isArtifactOfRepo(ask.folder, file) || !(await isShown(file))) return NOT_RECORDED
  } catch (err) {
    failed(ask, err)
    return NOT_RECORDED
  }
  return prepareArtifact(ask, { file })
}
