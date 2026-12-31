/**
 * The verbs' side of the store (spec "What gets recorded"). The id comes first and the recording last: a
 * verb asks for the id before it opens anything, sends it with the open so the tab stores it, and records
 * after its own effect. Nothing here can fail a verb, and the verb does not wait for the copy: an error
 * goes to the audit log.
 */
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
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
import { secretFileReason } from '../browser/upload-plan'
import { markdownKnownRoots } from '../markdown-read'
import { appendAudit } from '../mcp/audit-log'
import { isFolderDenied } from '../mcp/permission-core'
import { readUserProjects } from '../user-projects'
import { checkoutOf, createArtifactStore, isStorePath, type ArtifactSource } from './store'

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
  /** Start the recording. Returns at once and never throws. */
  record(): void
}

export const NOT_RECORDED: ArtifactShow = { record: () => {} }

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

const realOf = (path: string): Promise<string> => fs.realpath(path).catch(() => resolve(path))

/**
 * May `file` be copied? A secret never is. A link that takes the file elsewhere is followed only into a folder
 * Harnu knows and the operator has not blocked, and never to a secret or into a store.
 */
async function mayCopy(file: string): Promise<boolean> {
  if (secretFileReason(basename(file))) return false
  const checkout = (await checkoutOf(dirname(file))) ?? dirname(file)
  const real = await fs.realpath(file)
  if (real === join(await realOf(checkout), relative(checkout, resolve(file)))) return true
  if (secretFileReason(basename(real)) || isStorePath(real)) return false
  const [roots, projects] = await Promise.all([markdownKnownRoots(), readUserProjects()])
  const known = await Promise.all(roots.map(realOf))
  if (!known.some((root) => isInsideFolder(root, real))) return false
  const denied = await Promise.all(
    projects.projects.filter((p) => p.agentDenied === true).map((p) => realOf(p.path))
  )
  return !isFolderDenied(dirname(real), denied, homedir())
}

export async function prepareArtifact(
  ask: ArtifactAsk,
  target: ArtifactSource
): Promise<ArtifactShow> {
  try {
    if ('file' in target && !(await mayCopy(target.file))) return NOT_RECORDED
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
          .catch((err: unknown) => failed(ask, err))
          .finally(() => pending.delete(run))
        pending.add(run)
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

/** Would the operator see it? A page follows the live panel's cap, the rest the viewer's. */
async function isShown(file: string): Promise<boolean> {
  const st = await fs.stat(file).catch(() => null)
  if (!st?.isFile()) return false
  if (artifactKindOfFile(file) === 'page') return st.size <= MAX_PAGE_HTML_BYTES
  if (st.size > MAX_MARKDOWN_BYTES) return false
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
