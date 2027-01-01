import { ipcMain } from 'electron'
import { constants, lstatSync, promises as fs, readlinkSync } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { checkMarkdownReadAllowed, markdownKnownRoots } from './markdown-read'
import { dataDirReady } from './data-dir'
import { isPathWithinRoot } from './settings'
import { physical } from './canvas-export-target'
import {
  CANVAS_SUFFIX,
  MAX_CANVAS_BYTES,
  hasCanvasSuffix,
  parseCanvasDocument,
  type CanvasDenyCode,
  type CanvasDocument
} from './canvas-core'

/**
 * Confined canvas READER (T218 U1). Mirrors `markdown-read.ts` exactly — same
 * known-folder roots, same size cap, same `{ ok, … }` envelope, same
 * "machine-readable code, never a clamp" discipline — and adds the two things a
 * canvas needs on top: the SUFFIX gate (§4.1) and schema validation (§4.3),
 * so nothing above this ever receives a half-understood document.
 *
 * **Containment** reuses the reader's own already-tested helpers
 * (`checkMarkdownReadAllowed` → `isPathAllowed` → `isPathWithinRoot`), so `..`
 * traversal, absolute re-roots and false-positive prefixes (`harnu-secrets/`)
 * are all rejected without a bespoke check, and the roots are the SAME dynamic
 * set the sidebar, the markdown viewer and the MCP gate use.
 *
 * **What this deliberately does NOT gate: the directory.** §4.2 confines the
 * `draw_canvas` VERB to `.harnu/out/canvas/` or `docs/canvas/`; that is a rule
 * about what an agent may write, and it belongs to U5. The reader must stay
 * broader, because the operator can open ANY `*.capycanvas.json` in a known
 * folder from the Explorer pane's eye icon (§6.3), including one they saved
 * into the repo themselves. Narrowing it here would break that path.
 */

export interface CanvasReadOk {
  ok: true
  /** The resolved absolute path actually read (relative `base` inputs are resolved here). */
  path: string
  /** The validated, label-normalized document (§4.3, §4.5). */
  doc: CanvasDocument
  /** {@link canvasAssetsId} of the board: what a copy made on it says about its images. */
  assets: string
}
export interface CanvasReadErr {
  ok: false
  code: CanvasDenyCode
  /** Short human-readable reason (English fallback; the renderer localizes by `code`). */
  error: string
  /** {@link CanvasValidateErr.plain} and {@link CanvasValidateErr.id}, for a file that is no board. */
  plain?: string
  id?: string
}
export type CanvasReadResult = CanvasReadOk | CanvasReadErr

/** English fallbacks for the codes this shell raises itself; validation codes
 *  arrive from the pure core with their own actionable message. */
const DENY_MESSAGE: Record<string, string> = {
  'invalid-path': `not a canvas file (expected a path ending in ${CANVAS_SUFFIX})`,
  'outside-roots': 'refusing to read outside the known Harnu folders',
  'not-found': 'canvas file not found',
  'too-large': 'canvas file is too large to open',
  'read-failed': 'failed to read canvas file'
}

function deny(code: CanvasDenyCode, error?: string): CanvasReadErr {
  return { ok: false, code, error: error ?? DENY_MESSAGE[code] ?? code }
}

/**
 * Pure gate for an ALREADY-RESOLVED absolute path: it must be inside the known
 * Harnu roots AND carry a canvas suffix (`.harnucanvas.json`, or the legacy `.capycanvas.json`). Exported for unit tests
 * (containment: `..`, absolute re-root, false-positive prefix; suffix: a plain
 * `.json` is not a canvas). Refuses with a code — it never rewrites the path
 * into an allowed one.
 */
export function checkCanvasPathAllowed(
  resolvedPath: string,
  roots: string[]
): { ok: true } | { ok: false; code: Extract<CanvasDenyCode, 'invalid-path' | 'outside-roots'> } {
  if (!hasCanvasSuffix(resolvedPath)) return { ok: false, code: 'invalid-path' }
  const gate = checkMarkdownReadAllowed(resolvedPath, roots)
  if (!gate.ok) return { ok: false, code: 'outside-roots' }
  return { ok: true }
}

// A pipe swapped in for the file must not hang the open.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)
/** Opens tried before a file that keeps changing under its name is given up. */
const OPEN_TRIES = 3

/**
 * `file` opened, when what was opened is what `judge` accepts, else `null`. The open file is judged,
 * not the name: a name can be swapped for a link between any two calls.
 */
async function openJudged(
  file: string,
  judge?: (real: string) => boolean
): Promise<FileHandle | null> {
  for (let attempt = 0; attempt < OPEN_TRIES; attempt++) {
    const handle = await fs.open(file, OPEN_FLAGS)
    if (!judge) return handle
    try {
      // Linux says where the open file is; elsewhere the name is followed, then compared.
      const real = await fs.readlink(`/proc/self/fd/${handle.fd}`).catch(() => fs.realpath(file))
      const [opened, named] = await Promise.all([handle.stat(), fs.lstat(real)])
      if (opened.dev === named.dev && opened.ino === named.ino) {
        if (judge(real)) return handle
        await handle.close()
        return null
      }
    } catch {
      // Replaced under the open file: open it again.
    }
    await handle.close()
  }
  return null
}

/**
 * Read `rawPath` (optionally resolved against `base`) as a canvas document.
 * The FINAL resolved path is what gets confined, so a malicious `base` cannot
 * escape the roots. Order is deliberate — cheap refusals first, bytes last:
 * suffix + containment → `stat` + size cap → read → parse → validate.
 * `extraRoots` are folders this one read may also open, beside the known ones: `read_canvas` names
 * the project's main folder there, and checks with {@link isBoardOfDirs} that the file is a board
 * of it. Never pass a value that came from a caller.
 * With `judge`, the file is read only when the one that was opened, by where it really is, passes.
 */
export async function readCanvasFile(
  rawPath: string,
  base?: string,
  extraRoots: readonly string[] = [],
  judge?: (real: string) => boolean
): Promise<CanvasReadResult> {
  if (typeof rawPath !== 'string' || rawPath.length === 0)
    return deny('invalid-path', 'invalid path')
  const resolved =
    typeof base === 'string' && base.length > 0 ? resolve(base, rawPath) : resolve(rawPath)

  const roots = await markdownKnownRoots()
  const gate = checkCanvasPathAllowed(resolved, [...roots, ...extraRoots])
  if (!gate.ok) return deny(gate.code)

  // A board saved before the data-dir rename lives in the repo's legacy dir until its
  // first-use copy lands. Wait for that copy (single-flight, no-op once done) for every
  // known root holding this file, so the pane never reports `not-found` for a board that
  // is merely still being brought across.
  await Promise.all(roots.filter((r) => isPathWithinRoot(resolved, r)).map((r) => dataDirReady(r)))

  try {
    if (!(await fs.stat(resolved)).isFile()) return deny('not-found')
  } catch {
    return deny('not-found')
  }

  let handle: FileHandle | null
  try {
    handle = await openJudged(resolved, judge)
  } catch {
    return deny('read-failed')
  }
  if (!handle) return deny('outside-roots')

  let text: string
  try {
    // One open file from here on: its size and its text are the same file's.
    const stat = await handle.stat()
    if (!stat.isFile()) return deny('not-found')
    // §4.7: exceeding a cap is a refusal, never a truncation — a partial canvas
    // read as if it were whole is exactly the "confidently wrong" failure mode.
    if (stat.size > MAX_CANVAS_BYTES) {
      return deny('too-large', `canvas file is ${stat.size} bytes; the cap is ${MAX_CANVAS_BYTES}`)
    }
    text = await handle.readFile('utf8')
  } catch {
    return deny('read-failed')
  } finally {
    await handle.close()
  }

  const parsed = parseCanvasDocument(text)
  if (!parsed.ok) return parsed
  return { ok: true, path: resolved, doc: parsed.doc, assets: await canvasAssetsId(resolved) }
}

/** More links than this in one path are a loop. */
const MAX_LINK_HOPS = 40

/**
 * Where `full` leads, as {@link physical} answers it, and also through a link whose target is not
 * there. Without that, a link out that leads nowhere reads like a board that is simply missing, and
 * the difference between the two answers tells whether a file outside exists.
 */
export function leadsTo(full: string): string {
  let cur = resolve(full)
  for (let hop = 0; hop < MAX_LINK_HOPS; hop++) {
    const real = physical(cur)
    const next = followDangling(real)
    if (next === null) return real
    cur = next
  }
  return cur
}

/** `real` with its first link that `realpath` could not follow replaced by its target, else null. */
function followDangling(real: string): string | null {
  const below: string[] = []
  for (let cur = real; dirname(cur) !== cur; cur = dirname(cur)) {
    try {
      if (lstatSync(cur).isSymbolicLink()) {
        return join(resolve(dirname(cur), readlinkSync(cur)), ...below)
      }
      return null
    } catch {
      below.unshift(basename(cur))
    }
  }
  return null
}

/**
 * Is `file` really a board kept in one of `dirs` under `root`? Links are followed on both sides, so
 * a link that leads out of a canvas folder, or a canvas folder that is itself such a link, is not.
 */
export function isBoardOfDirs(root: string, file: string, dirs: readonly string[]): boolean {
  const real = leadsTo(file)
  const realRoot = physical(root)
  return hasCanvasSuffix(real) && dirs.some((d) => isPathWithinRoot(real, join(realRoot, d)))
}

/**
 * The main checkout of the linked worktree at `folder`, or `undefined`. Unlike `mainCheckoutRoot`,
 * which follows whatever a `.git` file says, both sides must agree as git itself keeps them: the
 * worktree's git folder is directly under `<common dir>/worktrees/`, and the `gitdir` file in there
 * points back at the `.git` of `folder`. A hand-written `.git` cannot do that without writing inside
 * the repository it names. A worktree that was moved and not repaired (`git worktree repair`) has
 * no main folder by this rule, and neither has a submodule or a subfolder of a worktree.
 */
export async function verifiedMainFolder(folder: string): Promise<string | undefined> {
  const same = (a: string, b: string): boolean => relative(a, b) === ''
  const record = async (base: string, file: string, prefix = ''): Promise<string> => {
    const text = (await fs.readFile(file, 'utf8')).trim()
    if (!text.startsWith(prefix)) throw new Error('not a git record')
    return fs.realpath(resolve(base, text.slice(prefix.length).trim()))
  }
  try {
    const top = await fs.realpath(folder)
    const dotGit = join(top, '.git')
    if (!(await fs.lstat(dotGit)).isFile()) return undefined
    const gitDir = await record(top, dotGit, 'gitdir:')
    const common = await record(gitDir, join(gitDir, 'commondir'))
    if (!same(dirname(gitDir), join(common, 'worktrees'))) return undefined
    if (!same(await record(gitDir, join(gitDir, 'gitdir')), dotGit)) return undefined
    return basename(common) === '.git' ? dirname(common) : undefined
  } catch {
    return undefined
  }
}

/** How many folders under a canvas folder a board is still looked for in. */
const BOARD_SCAN_DEPTH = 4

/**
 * The board files in `dirs` under `root` and {@link BOARD_SCAN_DEPTH} levels below, with when each
 * changed. A link found inside them is not followed. With `ownOnly`, a canvas folder that is itself
 * a link out of `root` is not read either.
 */
export async function listBoardFiles(
  root: string,
  dirs: readonly string[],
  ownOnly = false
): Promise<{ path: string; changedMs: number }[]> {
  const found: { path: string; changedMs: number }[] = []
  const walk = async (dir: string, below: number): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (below > 0) await walk(full, below - 1)
      } else if (entry.isFile() && hasCanvasSuffix(full)) {
        const stat = await fs.stat(full).catch(() => null)
        if (stat) found.push({ path: full, changedMs: stat.mtimeMs })
      }
    }
  }
  for (const dir of dirs) {
    const top = join(root, dir)
    if (ownOnly && physical(top) !== join(physical(root), dir)) continue
    await walk(top, BOARD_SCAN_DEPTH)
  }
  return found
}

/**
 * The `assets/` folder of a board as a clipboard names it: the SHA256 of its real path, never the
 * path. Two boards of one folder answer alike, whether or not `assets/` exists yet.
 */
export async function canvasAssetsId(canvasPath: string): Promise<string> {
  const folder = dirname(resolve(canvasPath))
  const real = await fs.realpath(folder).catch(() => folder)
  return createHash('sha256').update(join(real, 'assets')).digest('hex')
}

export function registerCanvasReadHandlers(): void {
  ipcMain.handle(
    'canvas:read',
    (_e, args: { path: string; base?: string }): Promise<CanvasReadResult> => {
      const { path, base } = args ?? ({} as { path: string; base?: string })
      return readCanvasFile(path, base)
    }
  )
}
