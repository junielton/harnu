/**
 * Pure input validators for every MCP tool the router dispatches (T10).
 *
 * Each tool's raw arguments are UNTRUSTED MCP input. These zod 4 backed parsers
 * are the structural gate that sits in front of the router: they pin shapes,
 * require absolute paths (and refuse `..` traversal), resolve documented
 * defaults, and — for `create_session` — delegate the `bootOverride` to the T9
 * RCE sanitizer so a forbidden boot field is rejected here too.
 *
 * Framework-free + side-effect-free per ADR-0001 (pure-core / thin-shell): the
 * only import is `node:path` for `isAbsolute`, so the accept/reject decision is
 * deterministic and lands in the coverage surface. The shell (the MCP router)
 * feeds raw args in and acts on the verdict.
 *
 * The uniform contract is {@link ParseResult}: `{ ok: true, value }` with
 * defaults resolved, or `{ ok: false, error: 'BAD_ARGS', detail }` on any
 * malformed input — `detail` is a human-readable summary of the zod issues (or
 * the sanitizer's rejection message), never raw input echoed back.
 */

import * as path from 'node:path'
import { z } from 'zod'
import { compileUrlPattern } from '../browser/wait-for'
import { WATCHES_MAX, WATCH_MAX_CHARS } from './memory-entries'
import { DEVICE_PRESET_NAMES, type DevicePresetName } from '../../shared/browser-emulation'
import { sanitizeAgentBootOverride, type AgentBootOverride } from './agent-boot'
import { SAFE_GRANT_VERBS, toolByName, WorkerDealPatchSchema, type McpOp } from './tool-catalog'
import { MESSAGE_MAX_CHARS } from '../messaging-socket'
import { MAX_KEYS, MAX_KEY_NAME_CHARS } from '../terminal-keys'
import { IDLE_MAX_MS, IDLE_MIN_MS, TIMEOUT_MAX_MS, TIMEOUT_MIN_MS } from '../terminal-wait'
import { SPEAK_MAX_CHARS } from '../speech-text'
import {
  LIST_LIMIT_MAX,
  lintSecrets,
  MEMORY_ENTRY_MAX_CHARS,
  parseMemoryPage,
  validateEntry
} from './memory-core'
import { EVIDENCE_MAX, TYPED_TITLE_MAX } from './memory-pages-core'
import { MAX_CANVAS_IMAGES_PER_CALL, MAX_CANVAS_OPS_PER_CALL } from './canvas-ops'
import { isDayList } from '../automations/times-core'
import { isProjectPath } from '../automations/events-core'
import { GITHUB_LOGIN_RE } from '../automations/github-reader-core'
import { COLUMN_ORDER } from '../roadmap-core'
import {
  EVALUATED_CONDITION_KINDS,
  RUNNABLE_TRIGGER_KINDS,
  automationRuleRefusal,
  kindRefusal
} from '../automations/rules-core'
import type { Condition, Trigger } from '../automations/types'
import {
  CARD_BODY_MAX_CHARS,
  CARD_COMPLEXITIES,
  CARD_KINDS,
  CARD_SUBSTRATES,
  isCardMoveTarget,
  type CardComplexity,
  type CardKind,
  type CardMoveTarget,
  type CardSubstrate
} from '../roadmap-core'

/** Uniform parse outcome: a typed value on success, a `BAD_ARGS` reason on failure. */
export type ParseResult<T> =
  { ok: true; value: T } | { ok: false; error: 'BAD_ARGS'; detail: string }

/** Validated args for the `create_session` tool. */
export interface CreateSessionArgs {
  /** Absolute path of the folder to launch in. */
  folder: string
  /** Whether to start fresh (`new`) or fork an existing session (`fork`). */
  kind: 'new' | 'fork'
  /** Required when `kind === 'fork'`: the source session to fork from. */
  forkSourceId?: string
  /** Capacity knobs only — already passed through the T9 RCE sanitizer. */
  bootOverride?: AgentBootOverride
}

/** Validated args for the `spawn_terminal` tool (defaults resolved). */
export interface SpawnTerminalArgs {
  /** Absolute path of the worktree the terminal belongs to. */
  worktreePath: string
  /** Where to mount the terminal; defaults to `split`. */
  target: 'tab' | 'split'
  /** Absolute working directory; defaults to `worktreePath`. */
  cwd: string
  /** Terminal kind; defaults to `shell`. `claude` requires a `sessionId`. */
  kind: 'shell' | 'claude'
  /** Required when `kind === 'claude'`: the Claude session to attach. */
  sessionId?: string
  /** T474: the session the terminal is connected to — attribution only. */
  ownerSessionId?: string
}

/** Validated args for the `create_worktree` tool. */
export interface CreateWorktreeArgs {
  /** Absolute path inside the repo to branch from. */
  repoPath: string
  /** Name of the branch/worktree to create. */
  branch: string
  /** Optional base ref to branch from (defaults to the repo's current HEAD). */
  baseRef?: string
}

/** Validated args for the `list_worktrees` read tool. */
export interface ListWorktreesArgs {
  /** Absolute path of the repo to list worktrees for. */
  repoPath: string
}

/** Validated args for the `get_session` read tool. */
export interface GetSessionArgs {
  /** The Harnu session id to read. */
  id: string
}

/** Validated args for the `adopt_folder` mutation tool. */
export interface AdoptFolderArgs {
  /** Absolute path of the existing folder to pin into the sidebar. */
  folder: string
}

/** Validated args for the `plan_mission` tool (T44 S5 — bounded capability grant). */
export interface PlanMissionArgs {
  goal: string
  /** Absolute, traversal-free folder paths (containment vs known roots is checked in the shell). */
  folders: string[]
  /** Grantable verbs (⊂ SAFE_GRANT_VERBS). */
  verbs: McpOp[]
  /** Max auto-allowed mutations (bounded). */
  budget: number
  /** Minutes until the grant expires (bounded). */
  ttlMinutes: number
}

/**
 * Whether `p` contains a `..` traversal segment (split on either separator).
 * `/repo/../etc` traverses; `/repo/..foo` does not.
 */
function hasTraversal(p: string): boolean {
  return p.split(/[\\/]/).includes('..')
}

/**
 * A non-empty, absolute, traversal-free path. Used for every path-shaped MCP
 * argument so a relative path or a `..` escape can never reach the shell.
 */
const absolutePathSchema = z
  .string()
  .min(1, 'must be a non-empty string')
  .refine((p) => path.isAbsolute(p), 'must be an absolute path')
  .refine((p) => !hasTraversal(p), 'must not contain a ".." traversal segment')

/** Render a {@link z.ZodError} as a single human-readable `detail` line. */
function fromZod(error: z.ZodError): ParseResult<never> {
  const detail = error.issues
    .map((issue) => {
      const where = issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
      return `${where}${issue.message}`
    })
    .join('; ')
  return { ok: false, error: 'BAD_ARGS', detail }
}

const CreateSessionSchema = z
  .object({
    folder: absolutePathSchema,
    kind: z.enum(['new', 'fork']),
    forkSourceId: z.string().min(1).optional(),
    bootOverride: z.unknown().optional()
  })
  .refine((v) => v.kind !== 'fork' || (v.forkSourceId !== undefined && v.forkSourceId.length > 0), {
    message: 'fork requires a forkSourceId',
    path: ['forkSourceId']
  })

/**
 * Validate `create_session` args. Requires an absolute `folder` and a `kind` of
 * `new` | `fork` (fork additionally requires `forkSourceId`). Any `bootOverride`
 * is routed through {@link sanitizeAgentBootOverride} (T9), so a forbidden boot
 * field (e.g. `dangerouslySkipPermissions`, `extraArgs`, `agent`) is rejected
 * here as `BAD_ARGS`.
 *
 * @param input - the untrusted tool arguments.
 * @returns a {@link ParseResult} of {@link CreateSessionArgs}.
 */
export function parseCreateSession(input: unknown): ParseResult<CreateSessionArgs> {
  const parsed = CreateSessionSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, kind, forkSourceId, bootOverride: rawOverride } = parsed.data

  let bootOverride: AgentBootOverride | undefined
  if (rawOverride !== undefined) {
    try {
      bootOverride = sanitizeAgentBootOverride(rawOverride)
    } catch (err) {
      return { ok: false, error: 'BAD_ARGS', detail: (err as Error).message }
    }
  }

  const value: CreateSessionArgs = { folder, kind }
  if (forkSourceId !== undefined) value.forkSourceId = forkSourceId
  if (bootOverride !== undefined) value.bootOverride = bootOverride
  return { ok: true, value }
}

const SpawnTerminalSchema = z
  .object({
    worktreePath: absolutePathSchema,
    target: z.enum(['tab', 'split']).default('split'),
    cwd: absolutePathSchema.optional(),
    kind: z.enum(['shell', 'claude']).default('shell'),
    sessionId: z.string().min(1).optional(),
    ownerSessionId: z.string().min(1).optional()
  })
  .refine((v) => v.kind !== 'claude' || (v.sessionId !== undefined && v.sessionId.length > 0), {
    message: "kind 'claude' requires a sessionId",
    path: ['sessionId']
  })

/**
 * Validate `spawn_terminal` args. Requires an absolute `worktreePath`; resolves
 * `target` (default `split`), `cwd` (default `worktreePath`), and `kind`
 * (default `shell`). A `kind` of `claude` requires a `sessionId`.
 *
 * @param input - the untrusted tool arguments.
 * @returns a {@link ParseResult} of {@link SpawnTerminalArgs}.
 */
export function parseSpawnTerminal(input: unknown): ParseResult<SpawnTerminalArgs> {
  const parsed = SpawnTerminalSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { worktreePath, target, cwd, kind, sessionId, ownerSessionId } = parsed.data

  const value: SpawnTerminalArgs = {
    worktreePath,
    target,
    cwd: cwd ?? worktreePath,
    kind
  }
  if (sessionId !== undefined) value.sessionId = sessionId
  if (ownerSessionId !== undefined) value.ownerSessionId = ownerSessionId
  return { ok: true, value }
}

const CreateWorktreeSchema = z.object({
  repoPath: absolutePathSchema,
  branch: z.string().min(1),
  baseRef: z.string().min(1).optional()
})

/**
 * Validate `create_worktree` args. Requires an absolute `repoPath` and a
 * non-empty `branch`; `baseRef` is optional.
 *
 * @param input - the untrusted tool arguments.
 * @returns a {@link ParseResult} of {@link CreateWorktreeArgs}.
 */
export function parseCreateWorktree(input: unknown): ParseResult<CreateWorktreeArgs> {
  const parsed = CreateWorktreeSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { repoPath, branch, baseRef } = parsed.data

  const value: CreateWorktreeArgs = { repoPath, branch }
  if (baseRef !== undefined) value.baseRef = baseRef
  return { ok: true, value }
}

/** Hard caps on a mission grant (T44 S5 invariant 2 — bounded, no unbounded path). */
export const MAX_GRANT_BUDGET = 100
export const MAX_GRANT_TTL_MIN = 480 // 8h

const PlanMissionSchema = z.object({
  goal: z.string().min(1).max(500),
  folders: z.array(absolutePathSchema).min(1).max(32),
  verbs: z.array(z.enum(SAFE_GRANT_VERBS)).min(1),
  budget: z.number().int().min(1).max(MAX_GRANT_BUDGET),
  ttlMinutes: z.number().int().min(1).max(MAX_GRANT_TTL_MIN)
})

/**
 * Validate `plan_mission` args (T44 S5). Enforces the SCOPED + BOUNDED invariants
 * structurally: explicit non-empty folders (absolute, `..`-free — 1..32) + verbs
 * (⊂ SAFE_GRANT_VERBS, so reads and `plan_mission` itself are rejected), and a
 * budget/TTL capped to sane maxima (no unbounded / no wildcard). Folder
 * containment vs the live known roots is enforced in the shell (needs the policy).
 */
export function parsePlanMission(input: unknown): ParseResult<PlanMissionArgs> {
  const parsed = PlanMissionSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { goal, folders, verbs, budget, ttlMinutes } = parsed.data
  return { ok: true, value: { goal, folders: [...folders], verbs: [...verbs], budget, ttlMinutes } }
}

const ListWorktreesSchema = z.object({ repoPath: absolutePathSchema })

/**
 * Validate `list_worktrees` read args. Requires an absolute, traversal-free
 * `repoPath`.
 *
 * @param input - the untrusted tool arguments.
 * @returns a {@link ParseResult} of {@link ListWorktreesArgs}.
 */
export function parseListWorktrees(input: unknown): ParseResult<ListWorktreesArgs> {
  const parsed = ListWorktreesSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: { repoPath: parsed.data.repoPath } }
}

const AdoptFolderSchema = z.object({ folder: absolutePathSchema })

/**
 * Validate `adopt_folder` mutation args. Requires an absolute, traversal-free
 * `folder` (the containment gate re-checks it against the known roots).
 *
 * @param input - the untrusted tool arguments.
 * @returns a {@link ParseResult} of {@link AdoptFolderArgs}.
 */
export function parseAdoptFolder(input: unknown): ParseResult<AdoptFolderArgs> {
  const parsed = AdoptFolderSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: { folder: parsed.data.folder } }
}

const GetSessionSchema = z.object({ id: z.string().min(1) })

/**
 * Validate `get_session` read args. Requires a non-empty `id`.
 *
 * @param input - the untrusted tool arguments.
 * @returns a {@link ParseResult} of {@link GetSessionArgs}.
 */
export function parseGetSession(input: unknown): ParseResult<GetSessionArgs> {
  const parsed = GetSessionSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: { id: parsed.data.id } }
}

/** Validated args for the `memory_read` tool. */
export interface MemoryReadArgs {
  /** Absolute path of the folder/worktree whose repo memory to read. */
  folder: string
  /** Optional page id (in-layout, traversal-safe), or a list view (`cards` | `sessions`). Omitted → the tiered top. */
  page?: string
  /** U2 F-2: only with `page: 'cards'` — list only the cards with this status. */
  status?: string
  /** U2 F-2: only with a list view — rows per page (1..200). */
  limit?: number
  /** U2 F-2: only with a list view — the `nextCursor` of the previous answer (opaque). */
  cursor?: string
}

/** Validated args for the `memory_append` mutation tool. */
export interface MemoryAppendArgs {
  /** Absolute path of the folder/worktree whose repo memory to write. */
  folder: string
  /** Target page id (in-layout, appendable). */
  page: string
  /** Markdown body to append (or, for `hot`, the full replacement snapshot). */
  entry: string
  /** Campaign ch.6: the `e-<hex>` id of the `decisions` entry this one replaces. */
  supersedes?: string
  /** Campaign ch.6: repo paths / topics the entry is about (recalled when a new mission's scope overlaps). */
  watches?: string[]
  /** Campaign ch.6: the `mnt-<hex>` mission this entry is recorded for (`provenance.mission`). */
  mission?: string
  /** Memory U3, typed pages: the title the file is named after. */
  title?: string
  /** Memory U3, typed pages: 1..5 `[[<page id>]]` links. */
  evidence?: string[]
}

/** Validated args for the `memory_query` read tool. */
export interface MemoryQueryArgs {
  /** Absolute path of the folder/worktree whose repo memory to search. */
  folder: string
  /** Case-insensitive substring to grep for. */
  query: string
  /** Which memories are searched; absent means `all`. */
  scope?: 'repo' | 'global' | 'all'
}

const MemoryReadSchema = z.object({
  folder: absolutePathSchema,
  page: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(LIST_LIMIT_MAX).optional(),
  cursor: z.string().min(1).optional()
})

/** U2 F-2: the reserved list ids, handled before the page gate (they never name a file). */
const MEMORY_LIST_VIEWS: ReadonlySet<string> = new Set(['cards', 'sessions', 'learning', 'pages'])

/**
 * Validate `memory_read` args. Requires an absolute `folder`; a `page`, when
 * present, is either a list view (`cards` | `sessions` | `learning`, U2 F-2) or an in-layout
 * memory page ({@link parseMemoryPage} refuses `..`/absolute/foreign-dir
 * traversal at the gate). `limit` and `cursor` belong to a list view and
 * `status` to `cards` only: given anywhere else they are refused, so a caller
 * never believes a filter applied when it was ignored.
 */
export function parseMemoryRead(input: unknown): ParseResult<MemoryReadArgs> {
  const parsed = MemoryReadSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, page, status, limit, cursor } = parsed.data
  const listView = page !== undefined && MEMORY_LIST_VIEWS.has(page)
  // A `global/…` id has its own gate, which the handler runs and answers BAD_PAGE with.
  if (page !== undefined && !listView && !page.startsWith('global/')) {
    const pageResult = parseMemoryPage(page)
    if (!pageResult.ok) return { ok: false, error: 'BAD_ARGS', detail: pageResult.detail }
  }
  if (status !== undefined && page !== 'cards') {
    return { ok: false, error: 'BAD_ARGS', detail: "status is only accepted with page 'cards'" }
  }
  if (!listView && (limit !== undefined || cursor !== undefined)) {
    return {
      ok: false,
      error: 'BAD_ARGS',
      detail:
        "limit and cursor are only accepted with page 'cards', 'sessions', 'learning' or 'pages'"
    }
  }
  const value: MemoryReadArgs = { folder }
  if (page !== undefined) value.page = page
  if (status !== undefined) value.status = status
  if (limit !== undefined) value.limit = limit
  if (cursor !== undefined) value.cursor = cursor
  return { ok: true, value }
}

const MemoryAppendSchema = z.object({
  folder: absolutePathSchema,
  page: z.string().min(1),
  entry: z.string().min(1).max(MEMORY_ENTRY_MAX_CHARS),
  supersedes: z
    .string()
    .regex(/^e-[0-9a-f]{8}$/, 'supersedes is an entry id like e-1a2b3c4d')
    .optional(),
  watches: z.array(z.string().min(1).max(WATCH_MAX_CHARS)).max(WATCHES_MAX).optional(),
  mission: z
    .string()
    .regex(/^mnt-[0-9a-f]{8}$/, 'mission is a mission id like mnt-1a2b3c4d')
    .optional(),
  // Typed pages. The store's limits apply here too, so the operator is never asked to approve a
  // write that must fail; what each link is, the store checks (`BAD_ENTRY`).
  title: z
    .string()
    .refine(
      (t) => t.trim().length <= TYPED_TITLE_MAX,
      `a title is at most ${TYPED_TITLE_MAX} characters`
    )
    .optional(),
  evidence: z.array(z.string().max(300)).max(EVIDENCE_MAX).optional()
})

/**
 * Validate `memory_append` args. Requires an absolute `folder`, an in-layout
 * appendable `page`, and an `entry` that passes the caps + anti-secret lint —
 * ALL at the structural gate, so a malformed page or a secret-bearing entry is
 * `BAD_ARGS`-denied BEFORE any disclosure, park, or write (the detail names the
 * secret KIND, never the value). The provenance author is stamped server-side,
 * so it is deliberately not an input field.
 */
export function parseMemoryAppend(input: unknown): ParseResult<MemoryAppendArgs> {
  const parsed = MemoryAppendSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, page, entry, supersedes, watches, mission, title, evidence } = parsed.data
  const pageResult = parseMemoryPage(page)
  if (!pageResult.ok) return { ok: false, error: 'BAD_ARGS', detail: pageResult.detail }
  const entryCheck = validateEntry(pageResult.value, entry)
  if (!entryCheck.ok) return { ok: false, error: 'BAD_ARGS', detail: entryCheck.detail }
  // Entry ids and watches exist on `decisions` and typed pages only; hot is a replaced snapshot,
  // cards are bodies.
  const typed = pageResult.value.page.startsWith('pages/')
  if ((supersedes || watches) && !typed && pageResult.value.page !== 'decisions') {
    return {
      ok: false,
      error: 'BAD_ARGS',
      detail: 'supersedes and watches apply to the decisions page and to a typed page only'
    }
  }
  if ((title !== undefined || evidence !== undefined) && !typed) {
    return {
      ok: false,
      error: 'BAD_ARGS',
      detail: 'title and evidence apply to a typed page (pages/<kind>-<slug>) only'
    }
  }
  if (typed) {
    const secret = lintSecrets([title ?? '', ...(evidence ?? []), ...(watches ?? [])].join('\n'))
    if (!secret.ok) {
      return {
        ok: false,
        error: 'BAD_ARGS',
        detail: `the page looks like it contains a secret (${secret.kind}); memory is not a secret store`
      }
    }
  }
  return {
    ok: true,
    value: {
      folder,
      page,
      entry,
      ...(supersedes ? { supersedes } : {}),
      ...(watches ? { watches } : {}),
      ...(mission ? { mission } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(evidence !== undefined ? { evidence } : {})
    }
  }
}

const MemoryQuerySchema = z.object({
  folder: absolutePathSchema,
  query: z.string().min(1).max(500),
  scope: z.enum(['repo', 'global', 'all']).optional()
})

/** Validate `memory_query` args. Requires an absolute `folder` and a non-empty query. */
export function parseMemoryQuery(input: unknown): ParseResult<MemoryQueryArgs> {
  const parsed = MemoryQuerySchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, query, scope } = parsed.data
  return { ok: true, value: { folder, query, ...(scope ? { scope } : {}) } }
}

/** Validated args for `memory_promote`. */
export interface MemoryPromoteArgs {
  folder: string
  page: string
  note?: string
}

const MemoryPromoteSchema = z.object({
  folder: absolutePathSchema,
  page: z.string().min(1).max(200),
  note: z.string().max(500).optional()
})

/** Validate `memory_promote` args. The store reads the page and judges it. */
export function parseMemoryPromote(input: unknown): ParseResult<MemoryPromoteArgs> {
  const parsed = MemoryPromoteSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: parsed.data }
}

/** Validated args for the `open_file` mutation tool (T74 S4; broadened by
 * Cluster G to any text file, not just markdown). */
export interface OpenFileArgs {
  /** Absolute path of the known folder the file belongs to (gate anchor). */
  folder: string
  /** Absolute path of the file to open (containment-gated; binary/oversized
   * files are refused when the pane actually reads them, not here). */
  path: string
}

const OpenFileSchema = z.object({
  folder: absolutePathSchema,
  path: absolutePathSchema
})

/**
 * Validate `open_file` args (T74 S4). Requires an absolute, traversal-free
 * `folder` (the gate anchor the allowlist re-checks) AND an absolute,
 * traversal-free `path`. Cluster G retired the markdown-extension refine that
 * used to live here — ANY file can be named now; root-containment of `path` vs
 * the live known roots is still enforced in the shell's `runMutation` (needs
 * the live folder set), and a binary/oversized file is refused when the
 * viewer pane actually reads it (the same refusal a human's eye-icon click
 * would hit), not at this structural layer.
 */
export function parseOpenFile(input: unknown): ParseResult<OpenFileArgs> {
  const parsed = OpenFileSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: { folder: parsed.data.folder, path: parsed.data.path } }
}

/** Validated args for the `draw_canvas` mutation tool (T218 U5, spec §8.1). */
export interface DrawCanvasArgs {
  /** Absolute path of the known folder the canvas belongs to (gate anchor). */
  folder: string
  /** Canvas file; absent means the folder's default board (§4.2). */
  path?: string
  /**
   * 1..{@link MAX_CANVAS_OPS_PER_CALL} incremental ops, applied IN ORDER,
   * all-or-nothing. Passed through as raw `unknown[]`: the per-op shape,
   * shape-name, geometry, props and referential rules are the PURE applier's
   * (`canvas-ops.ts`), which needs the document to decide them and returns a
   * per-op, machine-readable refusal — a zod union here would answer the same
   * questions worse and in a second place. Empty only when `layout` is given.
   */
  ops: unknown[]
  /** Place every node of the board again, in this direction or the one Harnu picks (map S-3). */
  layout?: 'auto' | 'rows' | 'down'
  /** 0..{@link MAX_CANVAS_IMAGES_PER_CALL} absolute image sources to externalise (§4.6). */
  images?: string[]
  /** Open/reveal the pane so the operator sees the drawing; defaults to true. */
  open: boolean
}

const DrawCanvasShape = z.object({
  folder: absolutePathSchema,
  // NOT `absolutePathSchema`: §8.1 documents `path` as the canvas file, which a
  // caller may legitimately give relative to `folder`. Containment (rule 2 —
  // inside the folder, `.capycanvas.json`, under an allowed directory) is
  // decided on the RESOLVED path by `resolveCanvasWritePath`, so a `..` here is
  // refused there with `PATH_NOT_ALLOWED` rather than a structural BAD_ARGS
  // that could not explain which of the two directories it needed.
  path: z.string().min(1).optional(),
  ops: z.array(z.unknown()).max(MAX_CANVAS_OPS_PER_CALL).optional(),
  layout: z.enum(['auto', 'rows', 'down']).optional(),
  images: z.array(absolutePathSchema).max(MAX_CANVAS_IMAGES_PER_CALL).optional(),
  open: z.boolean().optional()
})

const DrawCanvasSchema = DrawCanvasShape.refine((v) => v.layout !== undefined || v.ops?.length, {
  message: 'at least one op is needed without "layout"',
  path: ['ops']
})

/**
 * Validate `draw_canvas` args (T218 U5). Requires an absolute, traversal-free
 * `folder` (the gate anchor) and a capped `ops` array, non-empty unless `layout` is given; `open`
 * defaults to TRUE (§8.1 — the drawing should be visible without a second
 * call). Every image source must be absolute and traversal-free here; the
 * source jail itself (`~/.claude/image-cache/` or inside the folder) is
 * `planCanvasAssets`, which needs the folder to decide it.
 */
export function parseDrawCanvas(input: unknown): ParseResult<DrawCanvasArgs> {
  const parsed = DrawCanvasSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, path: canvasPath, ops, layout, images, open } = parsed.data
  const value: DrawCanvasArgs = { folder, ops: [...(ops ?? [])], open: open ?? true }
  if (layout !== undefined) value.layout = layout
  if (canvasPath !== undefined) value.path = canvasPath
  if (images !== undefined) value.images = [...images]
  return { ok: true, value }
}

/** Validated args for the `view_canvas` read (canvas map S-4). */
export interface ViewCanvasArgs {
  /** Absolute path of the known folder the canvas belongs to (gate anchor). */
  folder: string
  /** As `draw_canvas` takes it; containment is decided by `resolveCanvasWritePath`. */
  path?: string
  /** Zoom on these nodes; an arrow's id stands for its two ends. */
  ids?: string[]
}

const ViewCanvasSchema = z.object({
  folder: absolutePathSchema,
  path: z.string().min(1).optional(),
  ids: z.array(z.string().min(1)).min(1).optional()
})

export function parseViewCanvas(input: unknown): ParseResult<ViewCanvasArgs> {
  const parsed = ViewCanvasSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as ViewCanvasArgs }
}

/** Validated args for the `notify` mutation tool (T116). */
export interface NotifyArgs {
  /** Absolute path of the known folder this notice is about (gate anchor). */
  folder: string
  title: string
  description?: string
  kind?: 'info' | 'success' | 'warning' | 'danger'
  /** The calling session's own id, if known — enables the deep-link back to it. */
  sessionId?: string
}

const NotifySchema = z.object({
  folder: absolutePathSchema,
  title: z
    .string()
    .min(1)
    .max(200)
    .refine((v) => !v.includes('\n'), 'title must be a single line'),
  description: z.string().max(2_000).optional(),
  kind: z.enum(['info', 'success', 'warning', 'danger']).optional(),
  sessionId: z.string().min(1).optional()
})

/**
 * Validate `notify` args (T116). Requires an absolute `folder` and a
 * single-line `title` (1..200 chars); `description`/`kind`/`sessionId` are
 * optional and, when present, structurally validated.
 */
export function parseNotify(input: unknown): ParseResult<NotifyArgs> {
  const parsed = NotifySchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, title, description, kind, sessionId } = parsed.data
  const value: NotifyArgs = { folder, title }
  if (description !== undefined) value.description = description
  if (kind !== undefined) value.kind = kind
  if (sessionId !== undefined) value.sessionId = sessionId
  return { ok: true, value }
}

/** Validated args for the `create_card` mutation tool (T96 §1.1). */
export interface CreateCardArgs {
  folder: string
  title: string
  body?: string
  kind?: CardKind
  complexity?: CardComplexity
  parent?: string
  deps?: string[]
  substrate?: CardSubstrate
  priority?: string
  spec?: string
}

const CreateCardSchema = z.object({
  folder: absolutePathSchema,
  title: z
    .string()
    .min(1)
    .max(200)
    .refine((v) => !v.includes('\n'), 'title must be a single line'),
  body: z.string().max(CARD_BODY_MAX_CHARS).optional(),
  kind: z.enum(CARD_KINDS).optional(),
  complexity: z.enum(CARD_COMPLEXITIES).optional(),
  parent: z.string().min(1).optional(),
  deps: z.array(z.string().min(1)).optional(),
  substrate: z.enum(CARD_SUBSTRATES).optional(),
  priority: z.string().min(1).optional(),
  spec: z.string().min(1).optional()
})

/**
 * Validate `create_card` args (T96 §1.1). Requires an absolute `folder` and a
 * single-line `title` (1..200 chars); every other field is optional and, when
 * present, structurally validated (kind/complexity/substrate against their
 * enums, body against the 16 KiB cap). `status` is deliberately NOT a field —
 * a card is always born `backlog`. Parent existence / one-level-deep and slug
 * collision are disk-dependent and checked by the shell, not here.
 */
export function parseCreateCard(input: unknown): ParseResult<CreateCardArgs> {
  const parsed = CreateCardSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, title, body, kind, complexity, parent, deps, substrate, priority, spec } =
    parsed.data
  const value: CreateCardArgs = { folder, title }
  if (body !== undefined) value.body = body
  if (kind !== undefined) value.kind = kind
  if (complexity !== undefined) value.complexity = complexity
  if (parent !== undefined) value.parent = parent
  if (deps !== undefined) value.deps = [...deps]
  if (substrate !== undefined) value.substrate = substrate
  if (priority !== undefined) value.priority = priority
  if (spec !== undefined) value.spec = spec
  return { ok: true, value }
}

/** Validated args for the `update_card` mutation tool (T96 §1.2, +S2 `replaceBody`). */
export interface UpdateCardArgs {
  folder: string
  slug: string
  set?: Record<string, unknown>
  appendBody?: string
  replaceBody?: string
}

const UpdateCardSchema = z
  .object({
    folder: absolutePathSchema,
    slug: z.string().min(1),
    set: z.record(z.string(), z.unknown()).optional(),
    appendBody: z.string().min(1).max(MEMORY_ENTRY_MAX_CHARS).optional(),
    // S2 (card-detail edit engine): full-body replace, capped like create_card's
    // initial body (16 KiB) since it can carry the whole document, not just one
    // appended entry (appendBody's smaller MEMORY_ENTRY_MAX_CHARS cap).
    replaceBody: z.string().max(CARD_BODY_MAX_CHARS).optional()
  })
  .refine((v) => v.set !== undefined || v.appendBody !== undefined || v.replaceBody !== undefined, {
    message: 'at least one of set/appendBody/replaceBody is required'
  })

/**
 * Validate `update_card` args (T96 §1.2, +S2 `replaceBody`). Requires an
 * absolute `folder` and a `slug`, plus at least one of
 * `set`/`appendBody`/`replaceBody`. `set`'s field-level shape (editable vs
 * controlled, per-field value shape, the `substrate`-lock) is disk-dependent
 * (needs the on-disk card) and is decided by the pure `planCardSet` in the
 * shell, NOT here — this gate only pins the outer shape.
 */
export function parseUpdateCard(input: unknown): ParseResult<UpdateCardArgs> {
  const parsed = UpdateCardSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, slug, set, appendBody, replaceBody } = parsed.data
  const value: UpdateCardArgs = { folder, slug }
  if (set !== undefined) value.set = set
  if (appendBody !== undefined) value.appendBody = appendBody
  if (replaceBody !== undefined) value.replaceBody = replaceBody
  return { ok: true, value }
}

/** Validated args for the `move_card` mutation tool (T96 §1.3). */
export interface MoveCardArgs {
  folder: string
  slug: string
  to: CardMoveTarget
}

const MoveCardSchema = z.object({
  folder: absolutePathSchema,
  slug: z.string().min(1),
  // Deliberately a loose string (not `z.enum(CARD_MOVE_TARGETS)`): `done` and
  // `in-progress` need their OWN steering message (DONE_IS_HUMAN /
  // IN_PROGRESS_IS_BOUND) instead of a generic "invalid enum" — see below.
  to: z.string().min(1)
})

/**
 * Validate `move_card` args (T96 §1.3). `to` is checked against
 * {@link CARD_MOVE_TARGETS} with a DIFFERENTIATED message for the two
 * structurally-forbidden values so the agent learns the right channel instead
 * of a bare "invalid enum": `done` steers to the operator's Close action,
 * `in-progress` steers to the fact that it only exists via a real dispatch
 * bind. Any other unrecognized value gets the plain enum-mismatch detail.
 */
export function parseMoveCard(input: unknown): ParseResult<MoveCardArgs> {
  const parsed = MoveCardSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, slug, to } = parsed.data
  if (to === 'done') {
    return {
      ok: false,
      error: 'BAD_ARGS',
      detail:
        'DONE_IS_HUMAN: move_card cannot target "done" — Review→Done is the operator\'s Close action on the board, never a verb write.'
    }
  }
  if (to === 'in-progress') {
    return {
      ok: false,
      error: 'BAD_ARGS',
      detail:
        'IN_PROGRESS_IS_BOUND: move_card cannot target "in-progress" — that column only exists via a real dispatch bind (a session attached to the card), never a direct write.'
    }
  }
  if (!isCardMoveTarget(to)) {
    return { ok: false, error: 'BAD_ARGS', detail: 'to must be one of backlog|ready|review' }
  }
  return { ok: true, value: { folder, slug, to } }
}

/** Validated args for `archive_card`/`delete_card` (T148) — folder+slug only. */
export interface CardSlugArgs {
  folder: string
  slug: string
}

const CardSlugSchema = z.object({
  folder: absolutePathSchema,
  slug: z.string().min(1)
})

/** Validate `archive_card` args (T148). */
export function parseArchiveCard(input: unknown): ParseResult<CardSlugArgs> {
  const parsed = CardSlugSchema.safeParse(input)
  return parsed.success ? { ok: true, value: parsed.data } : fromZod(parsed.error)
}

/** Validate `delete_card` args (T148) — same shape as `archive_card`. */
export function parseDeleteCard(input: unknown): ParseResult<CardSlugArgs> {
  return parseArchiveCard(input)
}

/** One card entry in a `submit_manifest` request (T104 §2.1). */
export interface ManifestCardArgs {
  slug: string
  substrate?: CardSubstrate
  model?: string
  effort?: string
  /** Missions v4 S-26: the card is the work of this step of this mission (both, or neither). */
  missionId?: string
  stepId?: string
}

/** Validated args for the `submit_manifest` mutation tool (T104 §2.1). */
export interface SubmitManifestArgs {
  folder: string
  cards: ManifestCardArgs[]
  note?: string
}

/** Bound on how many cards one manifest may declare (a lot, but not unbounded — no wildcard). */
export const MAX_MANIFEST_CARDS = 50

const ManifestCardSchema = z
  .object({
    slug: z.string().min(1),
    substrate: z.enum(CARD_SUBSTRATES).optional(),
    model: z.string().min(1).max(64).optional(),
    effort: z.string().min(1).max(32).optional(),
    missionId: z.string().min(1).optional(),
    stepId: z.string().min(1).optional()
  })
  .refine((c) => (c.missionId === undefined) === (c.stepId === undefined), {
    message: 'pass missionId and stepId together: a card is the work of one step of one mission'
  })

const SubmitManifestSchema = z.object({
  folder: absolutePathSchema,
  cards: z.array(ManifestCardSchema).min(1).max(MAX_MANIFEST_CARDS),
  note: z.string().max(2_000).optional()
})

/**
 * Validate `submit_manifest` args (T104 §2.1). Requires an absolute `folder`
 * and a non-empty, bounded (≤{@link MAX_MANIFEST_CARDS}) `cards` list — DECLARED
 * ORDER is preserved (the array order IS the drain order, §2.5), never
 * re-sorted here or downstream. Per-card `substrate`/`model`/`effort` are
 * OVERRIDES only (the shell resolves the routing-table default when absent);
 * `slug` existence / status / readiness are disk-dependent and checked by the
 * shell, not here.
 */
export function parseSubmitManifest(input: unknown): ParseResult<SubmitManifestArgs> {
  const parsed = SubmitManifestSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, cards, note } = parsed.data
  const value: SubmitManifestArgs = { folder, cards: cards.map((c) => ({ ...c })) }
  if (note !== undefined) value.note = note
  return { ok: true, value }
}

const GetFleetSchema = z.object({})

/** `get_fleet` takes no args; validated as an empty object. */
function parseGetFleet(input: unknown): ParseResult<unknown> {
  const parsed = GetFleetSchema.safeParse(input)
  return parsed.success ? { ok: true, value: {} } : fromZod(parsed.error)
}

/**
 * A global read: `buildPlanInput` passes `{}` to the gate for `get_approval`
 * (the approvalId is read from args in the shell, not gated by the folder
 * allowlist) — same empty-object shape as `get_fleet`.
 */
function parseGetApproval(input: unknown): ParseResult<unknown> {
  return parseGetFleet(input)
}

/** Validated args for the `speak` mutation tool (T238). */
export interface SpeakArgs {
  /** Absolute path of the known folder this utterance is about (gate anchor). */
  folder: string
  /** The utterance, ALREADY clamped by `translateSpeak` — see the schema below. */
  text: string
  /** The calling session's own id, if it gave one — drives the focus rule. */
  sessionId?: string
}

const SpeakSchema = z.object({
  folder: absolutePathSchema,
  // The cap is `.max`, i.e. STRUCTURAL — but it can never refuse a real call,
  // because `translateSpeak` clamps before this runs. That ordering is what makes
  // "truncate, never reject" true while still keeping an unbounded agent string
  // out of the audit ring and the confirm disclosure.
  text: z.string().min(1).max(SPEAK_MAX_CHARS),
  sessionId: z.string().min(1).optional()
})

/**
 * Validate `speak` args (T238). Requires an absolute `folder` and a non-empty
 * `text` within {@link SPEAK_MAX_CHARS}. An utterance that is empty once
 * normalised (whitespace, or a bare `-`) is `BAD_ARGS` — "say nothing" is a
 * malformed call, not a truncation.
 */
export function parseSpeak(input: unknown): ParseResult<SpeakArgs> {
  const parsed = SpeakSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, text, sessionId } = parsed.data
  const value: SpeakArgs = { folder, text }
  if (sessionId !== undefined) value.sessionId = sessionId
  return { ok: true, value }
}

/** Validated args for the `message_session` mutation tool (T215). */
export interface MessageSessionArgs {
  /** The Harnu session id of the recipient. */
  sessionId: string
  /** The message body (1..{@link MESSAGE_MAX_CHARS} chars). */
  message: string
  /**
   * The RECIPIENT's owning folder — the gate anchor, resolved upstream from
   * `sessionId`. Absent when the id resolved to no known folder, in which case
   * the base gate denies with `FOLDER_NOT_ALLOWED` before the handler runs.
   */
  folder?: string
}

const MessageSessionSchema = z.object({
  sessionId: z.string().min(1),
  message: z.string().min(1).max(MESSAGE_MAX_CHARS),
  folder: absolutePathSchema.optional()
})

/**
 * Validate `message_session` args (T215). Requires a non-empty `sessionId` and
 * a non-empty `message` within the {@link MESSAGE_MAX_CHARS} cap — the cap is
 * enforced HERE, structurally, so an over-cap body is `BAD_ARGS` before it can
 * reach the audit ring or a peer's inbox.
 */
export function parseMessageSession(input: unknown): ParseResult<MessageSessionArgs> {
  const parsed = MessageSessionSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { sessionId, message, folder } = parsed.data
  const value: MessageSessionArgs = { sessionId, message }
  if (folder !== undefined) value.folder = folder
  return { ok: true, value }
}

/** Scheduler worker mode — mirrors `scheduler-core.ts`'s `WorkerMode`. */
export type WorkerModeArg = 'observe' | 'act'

/** Scheduler worker effort — mirrors `scheduler-core.ts`'s `Effort`. */
export type WorkerEffortArg = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** Validated args for the `create_worker` mutation tool (T308). */
export interface CreateWorkerArgs {
  folder: string
  name: string
  prompt: string
  everyMinutes: number
  /** Resolved default: `observe` when the caller omitted `mode`. */
  mode: WorkerModeArg
  model?: string
  effort?: WorkerEffortArg
  /** T316 AC-5: seconds before a tick is killed. Left undefined ⇒ the shell's 300s default. */
  timeoutSeconds?: number
  /** BUG-166: opt an `observe` worker in to WebFetch. Kept when given so `forceConfirmFor` reads it. */
  allowNetwork?: boolean
}

const CreateWorkerSchema = z.object({
  folder: absolutePathSchema,
  name: z.string().min(1).max(200),
  prompt: z.string().min(1).max(8_000),
  everyMinutes: z.number().int().positive(),
  mode: z.enum(['observe', 'act']).optional(),
  model: z.string().min(1).max(64).optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  timeoutSeconds: z.number().int().positive().optional(),
  allowNetwork: z.boolean().optional()
})

/**
 * Validate `create_worker` args (T308). Requires an absolute `folder`, a
 * `name`, a `prompt` (≤8000 chars — the same order of magnitude as a memory
 * entry), and a positive integer `everyMinutes`. `mode` defaults to `observe`
 * HERE (not left `undefined`) so both `forceConfirmFor` (tool-catalog.ts) and
 * the handler read the same resolved value the caller may have omitted.
 */
export function parseCreateWorker(input: unknown): ParseResult<CreateWorkerArgs> {
  const parsed = CreateWorkerSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, name, prompt, everyMinutes, mode, model, effort, timeoutSeconds, allowNetwork } =
    parsed.data
  const value: CreateWorkerArgs = { folder, name, prompt, everyMinutes, mode: mode ?? 'observe' }
  if (model !== undefined) value.model = model
  if (effort !== undefined) value.effort = effort
  if (timeoutSeconds !== undefined) value.timeoutSeconds = timeoutSeconds
  if (allowNetwork !== undefined) value.allowNetwork = allowNetwork
  return { ok: true, value }
}

/** Validated args for the `list_workers` read tool (T308). */
export interface ListWorkersArgs {
  folder?: string
}

const ListWorkersSchema = z.object({ folder: absolutePathSchema.optional() })

/** Validate `list_workers` args (T308). `folder` is optional (an unscoped global list). */
export function parseListWorkers(input: unknown): ParseResult<ListWorkersArgs> {
  const parsed = ListWorkersSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const value: ListWorkersArgs = {}
  if (parsed.data.folder !== undefined) value.folder = parsed.data.folder
  return { ok: true, value }
}

/** Validated args for the `list_terminals` read tool (T474). */
export interface ListTerminalsArgs {
  folder?: string
  ownerSessionId?: string
}

const ListTerminalsSchema = z.object({
  folder: absolutePathSchema.optional(),
  ownerSessionId: z.string().min(1).optional()
})

/** Validate `list_terminals` args (T474): both filters are optional. */
export function parseListTerminals(input: unknown): ParseResult<ListTerminalsArgs> {
  const parsed = ListTerminalsSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const value: ListTerminalsArgs = {}
  if (parsed.data.folder !== undefined) value.folder = parsed.data.folder
  if (parsed.data.ownerSessionId !== undefined) value.ownerSessionId = parsed.data.ownerSessionId
  return { ok: true, value }
}

/** Validated args for the `read_terminal` read tool (T474 B3). */
export interface ReadTerminalArgs {
  folder?: string
  terminalId: string
  mode?: 'tail' | 'screen' | 'since'
  lines?: number
  since?: string
  maxChars?: number
}

const ReadTerminalSchema = z
  .object({
    folder: absolutePathSchema.optional(),
    terminalId: z.string().min(1),
    mode: z.enum(['tail', 'screen', 'since']).optional(),
    lines: z.number().int().min(1).max(500).optional(),
    since: z.string().min(1).optional(),
    maxChars: z.number().int().min(1).max(50000).optional()
  })
  .refine((v) => v.mode !== 'since' || v.since !== undefined, {
    message: "since is required when mode is 'since'",
    path: ['since']
  })

/** Validate `read_terminal` args (T474 B3): the cursor is mandatory for `mode: 'since'`. */
export function parseReadTerminal(input: unknown): ParseResult<ReadTerminalArgs> {
  const parsed = ReadTerminalSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: parsed.data as ReadTerminalArgs }
}

/** Validated args for the `send_terminal` verb (T482 B5). */
export interface SendTerminalArgs {
  folder?: string
  terminalId: string
  input?: string
  keys?: string[]
  paste?: boolean
  ownerSessionId?: string
  waitFor?: { pattern?: string; idleMs?: number; timeoutMs?: number }
}

/**
 * `waitFor` (T489 B8, spec §4.4). The bounds are structural (`BAD_ARGS`); the pattern's own
 * length and compilability are `checkWaitFor`'s, so they keep their code (`WAIT_PATTERN_INVALID`).
 */
const WaitForSchema = z
  .object({
    pattern: z.string().optional(),
    idleMs: z.number().int().min(IDLE_MIN_MS).max(IDLE_MAX_MS).optional(),
    timeoutMs: z.number().int().min(TIMEOUT_MIN_MS).max(TIMEOUT_MAX_MS).optional()
  })
  .strict()
  .refine((v) => v.pattern !== undefined || v.idleMs !== undefined || v.timeoutMs !== undefined, {
    message: 'waitFor needs at least one of pattern, idleMs, timeoutMs'
  })

const SendTerminalSchema = z
  .object({
    folder: absolutePathSchema.optional(),
    terminalId: z.string().min(1),
    input: z.string().optional(),
    keys: z.array(z.string().min(1).max(MAX_KEY_NAME_CHARS)).max(MAX_KEYS).optional(),
    paste: z.boolean().optional(),
    ownerSessionId: z.string().min(1).optional(),
    waitFor: WaitForSchema.optional()
  })
  .refine((v) => (v.input !== undefined && v.input.length > 0) || (v.keys?.length ?? 0) > 0, {
    message: 'send_terminal needs `input`, `keys`, or both',
    path: ['input']
  })

/**
 * Validate `send_terminal` args (T482 B5): structure only. What the typed CONTENT may contain
 * (control characters, size, key names) is `checkSendContent`'s, which `planToolCall` runs next so
 * each failure keeps its own code (`BAD_ARGS` / `INPUT_TOO_LARGE` / `KEY_UNKNOWN`).
 */
export function parseSendTerminal(input: unknown): ParseResult<SendTerminalArgs> {
  const parsed = SendTerminalSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: parsed.data as SendTerminalArgs }
}

/** Validated args for the `list_containers` read tool (T328). */
export type ListContainersArgs = ListWorkersArgs

/** Validate `list_containers` args (T328) — the same optional `{ folder }` shape as `list_workers`. */
export function parseListContainers(input: unknown): ParseResult<ListContainersArgs> {
  return parseListWorkers(input)
}

/** Validated args for the `list_cleanup` read tool (T445). */
export type ListCleanupArgs = ListWorkersArgs

/** Validate `list_cleanup` args (T445) — the same optional `{ folder }` shape as `list_workers`. */
export function parseListCleanup(input: unknown): ParseResult<ListCleanupArgs> {
  return parseListWorkers(input)
}

/** Validated args for the `release_worktree` mutation tool (T445): a folder or a listed id. */
export interface ReleaseWorktreeArgs {
  folder?: string
  id?: string
}

const ReleaseWorktreeSchema = z
  .object({ folder: absolutePathSchema.optional(), id: z.string().min(1).optional() })
  .refine((v) => (v.folder === undefined) !== (v.id === undefined), {
    message: 'pass exactly one of folder / id'
  })

/** Validate `release_worktree` args (T445). */
export function parseReleaseWorktree(input: unknown): ParseResult<ReleaseWorktreeArgs> {
  const parsed = ReleaseWorktreeSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const value: ReleaseWorktreeArgs = {}
  if (parsed.data.folder !== undefined) value.folder = parsed.data.folder
  if (parsed.data.id !== undefined) value.id = parsed.data.id
  return { ok: true, value }
}

/** Validated args for the `archive_session` mutation tool (T655): 1..100 session ids. */
export interface ArchiveSessionArgs {
  sessionIds: string[]
  unarchive?: boolean
}

const ArchiveSessionSchema = z.object({
  sessionIds: z.array(z.string().min(1)).min(1).max(100),
  unarchive: z.boolean().optional()
})

/** Validate `archive_session` args (T655). */
export function parseArchiveSession(input: unknown): ParseResult<ArchiveSessionArgs> {
  const parsed = ArchiveSessionSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const value: ArchiveSessionArgs = { sessionIds: parsed.data.sessionIds }
  if (parsed.data.unarchive !== undefined) value.unarchive = parsed.data.unarchive
  return { ok: true, value }
}

/** Validated args for the `hide_folder` mutation tool (T661): 1..100 absolute folder paths. */
export interface HideFolderArgs {
  folders: string[]
  unhide?: boolean
}

const HideFolderSchema = z.object({
  folders: z
    .array(
      z
        .string()
        .min(1)
        .refine((p) => path.isAbsolute(p), 'must be an absolute path')
    )
    .min(1)
    .max(100),
  unhide: z.boolean().optional()
})

/** Validate `hide_folder` args (T661). */
export function parseHideFolder(input: unknown): ParseResult<HideFolderArgs> {
  const parsed = HideFolderSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const value: HideFolderArgs = { folders: parsed.data.folders }
  if (parsed.data.unhide !== undefined) value.unhide = parsed.data.unhide
  return { ok: true, value }
}

/** Validated args for the `your_move` mutation tool (Your move, U3). */
export interface YourMoveArgs {
  folder: string
  sessionId: string
  kind: 'decide' | 'go_no_go' | 'provide' | 'do' | 'check'
  ask: string
  blocks?: string
  options?: string[]
  recommended?: string
  cardId?: string
}

const YourMoveSchema = z.object({
  folder: absolutePathSchema,
  sessionId: z.string().min(1),
  kind: z.enum(['decide', 'go_no_go', 'provide', 'do', 'check']),
  ask: z
    .string()
    .max(500)
    .refine((v) => v.trim().length > 0, 'ask must not be blank'),
  blocks: z.string().max(500).optional(),
  options: z.array(z.string().min(1).max(120)).max(6).optional(),
  recommended: z.string().max(120).optional(),
  cardId: z.string().min(1).optional()
})

/** Validate `your_move` args. There is no close field: unknown keys are dropped. */
export function parseYourMove(input: unknown): ParseResult<YourMoveArgs> {
  const parsed = YourMoveSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { folder, sessionId, kind, ask, blocks, options, recommended, cardId } = parsed.data
  const value: YourMoveArgs = { folder, sessionId, kind, ask }
  if (blocks !== undefined) value.blocks = blocks
  if (options !== undefined) value.options = options
  if (recommended !== undefined) value.recommended = recommended
  if (cardId !== undefined) value.cardId = cardId
  return { ok: true, value }
}

/** Stack ids from `list_containers`: a non-empty list of non-empty strings. */
const StackIdsSchema = z.array(z.string().min(1)).min(1)

/** Validated args for the `stop_containers` mutation tool (T329). */
export interface StopContainersArgs {
  stacks: string[]
  /** Kept when given, so `forceConfirmFor` reads the value the caller sent. */
  force?: boolean
}

const StopContainersSchema = z.object({
  stacks: StackIdsSchema,
  force: z.boolean().optional()
})

/** Validate `stop_containers` args (T329). */
export function parseStopContainers(input: unknown): ParseResult<StopContainersArgs> {
  const parsed = StopContainersSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const value: StopContainersArgs = { stacks: parsed.data.stacks }
  if (parsed.data.force !== undefined) value.force = parsed.data.force
  return { ok: true, value }
}

/** Validated args for the `start_containers` mutation tool (T329). */
export interface StartContainersArgs {
  stacks: string[]
}

const StartContainersSchema = z.object({ stacks: StackIdsSchema })

/** Validate `start_containers` args (T329). */
export function parseStartContainers(input: unknown): ParseResult<StartContainersArgs> {
  const parsed = StartContainersSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: { stacks: parsed.data.stacks } }
}

/** Validated args for the `remove_containers` mutation tool (T329). */
export interface RemoveContainersArgs {
  stack: string
  removeVolumes?: boolean
}

// Strict: removal takes exactly one stack, so a `stacks` list is refused
// outright instead of being stripped while one stack is quietly removed.
const RemoveContainersSchema = z.strictObject({
  stack: z.string().min(1),
  removeVolumes: z.boolean().optional()
})

/** Validate `remove_containers` args (T329). One stack; never a list. */
export function parseRemoveContainers(input: unknown): ParseResult<RemoveContainersArgs> {
  const parsed = RemoveContainersSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const value: RemoveContainersArgs = { stack: parsed.data.stack }
  if (parsed.data.removeVolumes !== undefined) value.removeVolumes = parsed.data.removeVolumes
  return { ok: true, value }
}

/** Validated `set` fields for the `update_worker` mutation tool (T316). */
export interface UpdateWorkerSet {
  name?: string
  prompt?: string
  everyMinutes?: number
  mode?: WorkerModeArg
  model?: string
  effort?: WorkerEffortArg
  timeoutSeconds?: number
  enabled?: boolean
  runOnBoot?: boolean
  carryLastResult?: boolean
  notifyOn?: 'silent' | 'failure' | 'every'
  extraReadCommands?: string[]
  systemPrompt?: string
  /** BUG-166 */
  allowNetwork?: boolean
}

/** Validated args for the `update_worker` mutation tool (T316). */
export interface UpdateWorkerArgs {
  id: string
  set: UpdateWorkerSet
  /**
   * The worker's owning folder — the gate anchor, resolved upstream from `id`
   * (same mechanism as `message_session`'s recipient folder). Absent when the
   * id resolved to no known worker, in which case the base gate denies with
   * FOLDER_NOT_ALLOWED before the handler runs.
   */
  folder?: string
}

const UpdateWorkerSetSchema = z
  .object({
    // Automations P6: a worker's deal (the handler refuses these on an automation, and the rest on a
    // worker).
    goal: WorkerDealPatchSchema.shape.goal,
    brief: WorkerDealPatchSchema.shape.brief,
    wakes: WorkerDealPatchSchema.shape.wakes,
    limits: WorkerDealPatchSchema.shape.limits,
    name: z.string().min(1).max(200).optional(),
    prompt: z.string().min(1).max(8_000).optional(),
    everyMinutes: z.number().int().positive().optional(),
    mode: z.enum(['observe', 'act']).optional(),
    model: z.string().min(1).max(64).optional(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
    timeoutSeconds: z.number().int().positive().optional(),
    enabled: z.boolean().optional(),
    runOnBoot: z.boolean().optional(),
    carryLastResult: z.boolean().optional(),
    notifyOn: z.enum(['silent', 'failure', 'every']).optional(),
    extraReadCommands: z.array(z.string()).optional(),
    systemPrompt: z.string().optional(),
    allowNetwork: z.boolean().optional()
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'set must include at least one field' })

const UpdateWorkerSchema = z.object({
  id: z.string().min(1),
  set: UpdateWorkerSetSchema,
  folder: absolutePathSchema.optional()
})

/**
 * Validate `update_worker` args (T316). Requires a non-empty `id` and a `set`
 * with at least one editable field — field-level EXISTENCE is checked here;
 * whether `id` actually names a worker is disk-dependent and decided by the
 * shell (`updateWorkerForAgent`), not this pure gate.
 */
export function parseUpdateWorker(input: unknown): ParseResult<UpdateWorkerArgs> {
  const parsed = UpdateWorkerSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { id, set, folder } = parsed.data
  const value: UpdateWorkerArgs = { id, set }
  if (folder !== undefined) value.folder = folder
  return { ok: true, value }
}

/** Validated args for the `delete_worker` mutation tool (T316). */
export interface DeleteWorkerArgs {
  id: string
  /** Same resolved-anchor convention as {@link UpdateWorkerArgs.folder}. */
  folder?: string
}

const DeleteWorkerSchema = z.object({
  id: z.string().min(1),
  folder: absolutePathSchema.optional()
})

/** Validate `delete_worker` args (T316). Requires a non-empty `id`. */
export function parseDeleteWorker(input: unknown): ParseResult<DeleteWorkerArgs> {
  const parsed = DeleteWorkerSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { id, folder } = parsed.data
  const value: DeleteWorkerArgs = { id }
  if (folder !== undefined) value.folder = folder
  return { ok: true, value }
}

// ---- Automations P3 S-6: the automation verbs ---------------------------------

/**
 * The trigger and condition kinds the verbs take (P5 S-5). Any other stored kind is refused by name
 * (`automations/rules-core.ts`).
 */
export const AUTOMATION_TRIGGER_KINDS = RUNNABLE_TRIGGER_KINDS
export const AUTOMATION_CONDITION_KINDS = EVALUATED_CONDITION_KINDS

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const hhmmSchema = z.string().regex(HHMM, 'a time is written HH:MM (00:00 to 23:59)')

/** The `on` each event trigger kind takes (spec § Sources). */
const TRIGGER_ON: Readonly<Record<string, readonly string[]>> = {
  pr: [
    'review-requested',
    'updated-after-review',
    'reply',
    'opened',
    'check-red',
    'check-green',
    'merged'
  ],
  issue: ['opened'],
  session: ['stopped', 'needs-input', 'failed'],
  mission: ['step-done'],
  card: ['moved']
}

const isText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max

/**
 * A trigger: each kind the verbs take is checked in full; any other kind passes the shape check so
 * the plan can refuse it as `TRIGGER_NOT_AVAILABLE`, naming the kinds that run.
 */
const AutomationTriggerSchema = z
  .object({ kind: z.string().min(1) })
  .passthrough()
  .superRefine((t, ctx) => {
    const issue = (message: string): void => ctx.addIssue({ code: 'custom', message })
    const raw = t as Record<string, unknown>
    if (t.kind === 'interval') {
      const n = raw.everyMinutes
      if (!Number.isInteger(n) || (n as number) < 1) {
        issue('an interval trigger takes everyMinutes, a whole number of 1 or more')
      }
      const days = raw.days
      if (days !== undefined && !isDayList(days)) {
        issue('an interval trigger takes days, 1 to 7 distinct numbers from 0 (Sunday) to 6')
      }
    } else if (t.kind === 'times') {
      const { days, at } = raw
      const daysOk =
        Array.isArray(days) &&
        days.length > 0 &&
        days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) &&
        new Set(days).size === days.length
      if (!daysOk) issue('a times trigger takes days, 1 to 7 distinct numbers from 0 (Sunday) to 6')
      if (!Array.isArray(at) || at.length < 1 || at.length > 12) {
        issue('a times trigger takes 1 to 12 times')
      } else if (!at.every((s) => typeof s === 'string' && HHMM.test(s))) {
        issue('a time is written HH:MM (00:00 to 23:59)')
      } else if (new Set(at).size !== at.length) {
        issue('each time once')
      }
    } else if (t.kind === 'file') {
      if (!isText(raw.path, 512) || !isProjectPath(raw.path)) {
        issue('a file trigger takes path, relative to the project and inside it')
      }
    } else if (Object.hasOwn(TRIGGER_ON, t.kind)) {
      const ons = TRIGGER_ON[t.kind]
      if (typeof raw.on !== 'string' || !ons.includes(raw.on)) {
        issue(`a ${t.kind} trigger takes on, one of ${ons.join(', ')}`)
      }
      if (t.kind === 'pr' && raw.mine !== undefined && typeof raw.mine !== 'boolean') {
        issue('a pr trigger takes mine as true or false')
      }
      if (
        t.kind === 'card' &&
        raw.to !== undefined &&
        !(COLUMN_ORDER as readonly unknown[]).includes(raw.to)
      ) {
        issue(`a card trigger takes to, one of the board columns ${COLUMN_ORDER.join(', ')}`)
      }
    }
  })

/**
 * A condition: each kind the verbs take is checked in full; any other kind is left for
 * `CONDITION_NOT_AVAILABLE`.
 */
const AutomationConditionSchema = z
  .object({ kind: z.string().min(1) })
  .passthrough()
  .superRefine((c, ctx) => {
    const issue = (message: string): void => ctx.addIssue({ code: 'custom', message })
    const raw = c as Record<string, unknown>
    if (c.kind === 'hours') {
      if (!hhmmSchema.safeParse(raw.from).success || !hhmmSchema.safeParse(raw.to).success) {
        issue('an hours condition takes from and to as HH:MM')
      }
    } else if (c.kind === 'people') {
      const logins = raw.logins
      const ok =
        Array.isArray(logins) &&
        logins.length >= 1 &&
        logins.length <= 100 &&
        logins.every((l) => typeof l === 'string' && GITHUB_LOGIN_RE.test(l))
      if (!ok) issue('a people condition takes logins, 1 to 100 GitHub logins')
    } else if (c.kind === 'label') {
      if (!isText(raw.name, 100) || typeof raw.has !== 'boolean') {
        issue('a label condition takes name (1 to 100 characters) and has (true or false)')
      }
    } else if (c.kind === 'branch') {
      if (!isText(raw.glob, 200)) issue('a branch condition takes glob, 1 to 200 characters')
    } else if (c.kind === 'paths') {
      const globs = raw.globs
      const ok =
        Array.isArray(globs) &&
        globs.length >= 1 &&
        globs.length <= 20 &&
        globs.every((g) => isText(g, 200))
      if (!ok) issue('a paths condition takes globs, 1 to 20 patterns')
    }
  })

const automationFoldersSchema = z
  .array(absolutePathSchema)
  .min(1, 'at least 1 project')
  .max(20, 'at most 20 projects')
  .refine((f) => new Set(f).size === f.length, 'each project once')

/** The fields `create_automation` and `update_automation`'s `set` share. */
const automationFields = {
  name: z.string().min(1).max(200),
  prompt: z.string().min(1).max(8_000),
  folders: automationFoldersSchema,
  triggers: z.array(AutomationTriggerSchema).min(1, 'at least 1 trigger').max(5, 'at most 5'),
  conditions: z.array(AutomationConditionSchema).max(8, 'at most 8 conditions'),
  mode: z.enum(['observe', 'act']),
  ifMissed: z.enum(['run-once', 'skip']),
  model: z.string().min(1).max(64),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
  timeoutSeconds: z.number().int().positive(),
  enabled: z.boolean(),
  runOnBoot: z.boolean(),
  carryLastResult: z.boolean(),
  notifyOn: z.enum(['silent', 'failure', 'found', 'every']),
  systemPrompt: z.string(),
  allowNetwork: z.boolean()
}

/** A trigger as a verb passes it on: a known kind, or one the plan refuses. */
export type AutomationTriggerArg = { kind: string } & Record<string, unknown>

/** Validated args for `create_automation`. */
export interface CreateAutomationArgs {
  name: string
  prompt: string
  folders: string[]
  triggers: AutomationTriggerArg[]
  conditions: AutomationTriggerArg[]
  /** Resolved default: `observe`. */
  mode: WorkerModeArg
  ifMissed?: 'run-once' | 'skip'
  model?: string
  effort?: WorkerEffortArg
  timeoutSeconds?: number
  enabled?: boolean
  runOnBoot?: boolean
  carryLastResult?: boolean
  notifyOn?: 'silent' | 'failure' | 'found' | 'every'
  systemPrompt?: string
  allowNetwork?: boolean
  /** The gate anchor `server.ts` resolved: a blocked project if there is one, else the first. */
  folder?: string
}

const CreateAutomationSchema = z.object({
  name: automationFields.name,
  prompt: automationFields.prompt,
  folders: automationFields.folders,
  triggers: automationFields.triggers,
  conditions: automationFields.conditions.optional(),
  mode: automationFields.mode.optional(),
  ifMissed: automationFields.ifMissed.optional(),
  model: automationFields.model.optional(),
  effort: automationFields.effort.optional(),
  timeoutSeconds: automationFields.timeoutSeconds.optional(),
  enabled: automationFields.enabled.optional(),
  runOnBoot: automationFields.runOnBoot.optional(),
  carryLastResult: automationFields.carryLastResult.optional(),
  notifyOn: automationFields.notifyOn.optional(),
  systemPrompt: automationFields.systemPrompt.optional(),
  allowNetwork: automationFields.allowNetwork.optional(),
  folder: absolutePathSchema.optional()
})

/** Drop the `undefined` keys zod leaves for absent optional fields. */
function defined<T extends Record<string, unknown>>(v: T): T {
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) as T
}

/** Validate `create_automation` args. `mode` resolves to `observe` so `forceConfirmFor` reads it. */
export function parseCreateAutomation(input: unknown): ParseResult<CreateAutomationArgs> {
  const parsed = CreateAutomationSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const d = parsed.data
  const value = defined({
    ...d,
    triggers: d.triggers as AutomationTriggerArg[],
    conditions: (d.conditions ?? []) as AutomationTriggerArg[],
    mode: d.mode ?? 'observe'
  }) as CreateAutomationArgs
  return { ok: true, value }
}

/** Validated `set` of `update_automation`: any subset of the create fields. */
export type UpdateAutomationSet = Partial<Omit<CreateAutomationArgs, 'mode' | 'folder'>> & {
  mode?: WorkerModeArg
}

/** Validated args for `update_automation`. */
export interface UpdateAutomationArgs {
  id: string
  set: UpdateAutomationSet
  folder?: string
}

const UpdateAutomationSchema = z.object({
  id: z.string().min(1),
  set: z
    .object({
      name: automationFields.name.optional(),
      prompt: automationFields.prompt.optional(),
      folders: automationFields.folders.optional(),
      triggers: automationFields.triggers.optional(),
      conditions: automationFields.conditions.optional(),
      mode: automationFields.mode.optional(),
      ifMissed: automationFields.ifMissed.optional(),
      model: automationFields.model.optional(),
      effort: automationFields.effort.optional(),
      timeoutSeconds: automationFields.timeoutSeconds.optional(),
      enabled: automationFields.enabled.optional(),
      runOnBoot: automationFields.runOnBoot.optional(),
      carryLastResult: automationFields.carryLastResult.optional(),
      notifyOn: automationFields.notifyOn.optional(),
      systemPrompt: automationFields.systemPrompt.optional(),
      allowNetwork: automationFields.allowNetwork.optional()
    })
    .refine((v) => Object.values(v).some((x) => x !== undefined), {
      message: 'set must include at least one field'
    }),
  folder: absolutePathSchema.optional()
})

/** Validate `update_automation` args: an `id` and a `set` of at least one field. */
export function parseUpdateAutomation(input: unknown): ParseResult<UpdateAutomationArgs> {
  const parsed = UpdateAutomationSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { id, set, folder } = parsed.data
  const value: UpdateAutomationArgs = { id, set: defined(set) as UpdateAutomationSet }
  if (folder !== undefined) value.folder = folder
  return { ok: true, value }
}

/** Validated args for `delete_automation`. */
export type DeleteAutomationArgs = DeleteWorkerArgs

/** Validate `delete_automation` args: the same `{ id }` shape as `delete_worker`. */
export const parseDeleteAutomation = parseDeleteWorker

/**
 * The refusal for what the verb's own arguments already break (P5 S-5), or `undefined`. Judged on
 * validated args before any confirm, so the agent reads the code and why. A create holds the whole
 * automation, so every rule is judged: kinds, conditions and R-10. An update's `set` is judged on the
 * kinds alone; the rest needs the stored automation and is judged when it is written.
 */
export function automationKindRefusal(value: {
  mode?: string
  triggers?: readonly { kind: string }[]
  conditions?: readonly { kind: string }[]
  set?: { triggers?: readonly { kind: string }[]; conditions?: readonly { kind: string }[] }
}): string | undefined {
  if (value.set) {
    return kindRefusal(value.set.triggers ?? [], value.set.conditions ?? [])?.message
  }
  return automationRuleRefusal({
    mode: value.mode === 'act' ? 'act' : 'observe',
    triggers: (value.triggers ?? []) as Trigger[],
    conditions: (value.conditions ?? []) as Condition[]
  })?.message
}

/** Validated args for the `orchestrator_arm` / `orchestrator_disarm` tools (T309). */
export interface OrchestratorArmArgs {
  /** The Harnu session id to arm/disarm. */
  sessionId: string
  /**
   * The TARGET's owning folder — the gate anchor, resolved upstream from
   * `sessionId` (same mechanism as `message_session`'s recipient folder, ADR-0013).
   * Absent when the id resolved to no known folder, in which case the base gate
   * denies with `FOLDER_NOT_ALLOWED` before the handler runs.
   */
  folder?: string
}

const OrchestratorArmSchema = z.object({
  sessionId: z.string().min(1),
  folder: absolutePathSchema.optional()
})

/**
 * Validate `orchestrator_arm` / `orchestrator_disarm` args (T309). Requires a
 * non-empty `sessionId` — the same `{ sessionId, folder? }` shape as
 * `message_session` (ADR-0013), since both resolve their gate anchor from the
 * TARGET session, never a caller-supplied one.
 */
export function parseOrchestratorArm(input: unknown): ParseResult<OrchestratorArmArgs> {
  const parsed = OrchestratorArmSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const { sessionId, folder } = parsed.data
  const value: OrchestratorArmArgs = { sessionId }
  if (folder !== undefined) value.folder = folder
  return { ok: true, value }
}

/** Validate `orchestrator_disarm` args (T309) — identical shape to `orchestrator_arm`. */
export function parseOrchestratorDisarm(input: unknown): ParseResult<OrchestratorArmArgs> {
  return parseOrchestratorArm(input)
}

/**
 * T358 S3: validate a `mission_*` verb against its OWN catalog schema (one
 * source — the schema the MCP SDK already enforced on the way in), plus the
 * absolute, traversal-free `folder` rule every folder-anchored verb gets here.
 * Semantic refusals (an incomplete declared end, a controlled step field, an
 * owner id that is not a session UUID) are the handler's, where they can be
 * named instead of collapsing into a generic BAD_ARGS.
 */
function parseMissionVerb(op: McpOp): (input: unknown) => ParseResult<Record<string, unknown>> {
  return (input) => {
    const schema = toolByName(op)?.inputSchema
    if (!schema) return { ok: false, error: 'BAD_ARGS', detail: `unknown mission verb ${op}` }
    const parsed = schema.safeParse(input)
    if (!parsed.success) return fromZod(parsed.error)
    const value = parsed.data as Record<string, unknown>
    if (value.folder !== undefined) {
      const folder = absolutePathSchema.safeParse(value.folder)
      if (!folder.success) return fromZod(folder.error)
    }
    return { ok: true, value }
  }
}

/* T564 U1: the browser verbs. Validation here is STRUCTURAL; the scheme, the pane cap and the access rules
 * are judged by `browser/verbs-core` and `browser/access`. */

/** Validated args for `browser_open` (url form; `path`/`html`/`device` parse but refuse later). */
export interface BrowserOpenArgs {
  folder: string
  url?: string
  path?: string
  html?: string
  name?: string
  ownerSessionId?: string
  device?: DevicePresetName
  background?: boolean
}

const BrowserOpenSchema = z.object({
  folder: absolutePathSchema,
  url: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  html: z.string().optional(),
  name: z.string().min(1).max(80).optional(),
  ownerSessionId: z.string().min(1).optional(),
  device: z.enum(DEVICE_PRESET_NAMES as [DevicePresetName, ...DevicePresetName[]]).optional(),
  background: z.boolean().optional()
})

export function parseBrowserOpen(input: unknown): ParseResult<BrowserOpenArgs> {
  const parsed = BrowserOpenSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const value: BrowserOpenArgs = { folder: parsed.data.folder }
  for (const key of ['url', 'path', 'html', 'name', 'ownerSessionId'] as const) {
    if (parsed.data[key] !== undefined) value[key] = parsed.data[key]
  }
  if (parsed.data.device !== undefined) value.device = parsed.data.device
  if (parsed.data.background !== undefined) value.background = parsed.data.background
  return { ok: true, value }
}

/** Validated args for `browser_list`: both filters optional. */
export interface BrowserListArgs {
  folder?: string
  ownerSessionId?: string
}

const BrowserListSchema = z.object({
  folder: absolutePathSchema.optional(),
  ownerSessionId: z.string().min(1).optional()
})

export function parseBrowserList(input: unknown): ParseResult<BrowserListArgs> {
  const parsed = BrowserListSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const value: BrowserListArgs = {}
  if (parsed.data.folder !== undefined) value.folder = parsed.data.folder
  if (parsed.data.ownerSessionId !== undefined) value.ownerSessionId = parsed.data.ownerSessionId
  return { ok: true, value }
}

/** Validated args for `browser_navigate`. `folder` is the pane's own folder, resolved by the shell. */
export interface BrowserNavigateArgs {
  folder?: string
  paneId: string
  url?: string
  action?: 'back' | 'forward' | 'reload' | 'stop'
  hard?: boolean
  waitUntil?: 'commit' | 'domcontentloaded' | 'load'
  timeoutMs?: number
}

const BrowserNavigateSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: z.string().min(1),
  url: z.string().min(1).optional(),
  action: z.enum(['back', 'forward', 'reload', 'stop']).optional(),
  hard: z.boolean().optional(),
  waitUntil: z.enum(['commit', 'domcontentloaded', 'load']).optional(),
  timeoutMs: z.number().int().min(100).max(90000).optional()
})

export function parseBrowserNavigate(input: unknown): ParseResult<BrowserNavigateArgs> {
  const parsed = BrowserNavigateSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const d = parsed.data
  const value: BrowserNavigateArgs = { paneId: d.paneId }
  if (d.folder !== undefined) value.folder = d.folder
  if (d.url !== undefined) value.url = d.url
  if (d.action !== undefined) value.action = d.action
  if (d.hard !== undefined) value.hard = d.hard
  if (d.waitUntil !== undefined) value.waitUntil = d.waitUntil
  if (d.timeoutMs !== undefined) value.timeoutMs = d.timeoutMs
  return { ok: true, value }
}

/** Validated args for `browser_close`. */
export interface BrowserCloseArgs {
  folder?: string
  paneId: string
}

const BrowserCloseSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: z.string().min(1)
})

export function parseBrowserClose(input: unknown): ParseResult<BrowserCloseArgs> {
  const parsed = BrowserCloseSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const value: BrowserCloseArgs = { paneId: parsed.data.paneId }
  if (parsed.data.folder !== undefined) value.folder = parsed.data.folder
  return { ok: true, value }
}

/* ---- T564 U3: the reading verbs. Every bound is checked HERE, at parse time, so a bad call is refused before
 * the kill-switch and before any confirm in `ask` mode (spec §6.3). ---- */

const paneIdSchema = z.string().min(1).max(80)
const consoleLevelSchema = z.enum(['debug', 'log', 'info', 'warn', 'error'])

/** Validated args for `browser_snapshot`. */
export interface BrowserSnapshotArgs {
  folder?: string
  paneId: string
  selector?: string
  interactiveOnly?: boolean
  maxNodes?: number
  include?: Array<'data'>
  frames?: boolean
}

const BrowserSnapshotSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: paneIdSchema,
  selector: z.string().min(1).max(1000).optional(),
  interactiveOnly: z.boolean().optional(),
  maxNodes: z.number().int().min(1).max(2000).optional(),
  include: z
    .array(z.enum(['data']))
    .max(1)
    .optional(),
  frames: z.boolean().optional()
})

export function parseBrowserSnapshot(input: unknown): ParseResult<BrowserSnapshotArgs> {
  const parsed = BrowserSnapshotSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserSnapshotArgs }
}

/** Validated args for `browser_screenshot`. */
export interface BrowserScreenshotArgs {
  folder?: string
  paneId: string
  ref?: string
  selector?: string
  fullPage?: boolean
  format?: 'png' | 'jpeg'
  quality?: number
  maxDim?: number
  save?: boolean
}

const BrowserScreenshotSchema = z
  .object({
    folder: absolutePathSchema.optional(),
    paneId: paneIdSchema,
    ref: z.string().min(1).max(40).optional(),
    selector: z.string().min(1).max(1000).optional(),
    fullPage: z.boolean().optional(),
    format: z.enum(['png', 'jpeg']).optional(),
    quality: z.number().int().min(1).max(100).optional(),
    maxDim: z.number().int().min(1).max(1568).optional(),
    save: z.boolean().optional()
  })
  .refine((v) => v.ref === undefined || v.selector === undefined, {
    message: 'pass `ref` or `selector`, not both'
  })
  .refine((v) => v.fullPage !== true || (v.ref === undefined && v.selector === undefined), {
    message: '`fullPage` cannot be combined with `ref` or `selector`'
  })

export function parseBrowserScreenshot(input: unknown): ParseResult<BrowserScreenshotArgs> {
  const parsed = BrowserScreenshotSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserScreenshotArgs }
}

/** Validated args for `browser_console`. */
export interface BrowserConsoleArgs {
  folder?: string
  paneId: string
  mode?: 'tail' | 'since'
  lines?: number
  since?: string
  levels?: Array<'debug' | 'log' | 'info' | 'warn' | 'error'>
  clear?: boolean
}

const BrowserConsoleSchema = z
  .object({
    folder: absolutePathSchema.optional(),
    paneId: paneIdSchema,
    mode: z.enum(['tail', 'since']).optional(),
    lines: z.number().int().min(1).max(500).optional(),
    since: z.string().min(1).max(40).optional(),
    levels: z.array(consoleLevelSchema).max(5).optional(),
    clear: z.boolean().optional()
  })
  .refine((v) => v.mode !== 'since' || v.since !== undefined, {
    message: '`mode: "since"` needs the `since` cursor'
  })

export function parseBrowserConsole(input: unknown): ParseResult<BrowserConsoleArgs> {
  const parsed = BrowserConsoleSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserConsoleArgs }
}

/** Validated args for `browser_network`. */
export interface BrowserNetworkArgs {
  folder?: string
  paneId: string
  action: 'start' | 'read' | 'stop'
  maxMinutes?: number
  bodies?: boolean
  headers?: boolean
  filter?: string
  since?: string
  limit?: number
}

const BrowserNetworkSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: paneIdSchema,
  action: z.enum(['start', 'read', 'stop']),
  maxMinutes: z.number().int().min(1).max(30).optional(),
  bodies: z.boolean().optional(),
  headers: z.boolean().optional(),
  filter: z.string().min(1).max(200).optional(),
  since: z.string().min(1).max(40).optional(),
  limit: z.number().int().min(1).max(500).optional()
})

export function parseBrowserNetwork(input: unknown): ParseResult<BrowserNetworkArgs> {
  const parsed = BrowserNetworkSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserNetworkArgs }
}

/** Validated args for `browser_wait_for`. */
export interface BrowserWaitForArgs {
  folder?: string
  paneId: string
  selector?: string
  text?: string
  textGone?: string
  url?: string
  networkIdleMs?: number
  timeoutMs?: number
}

const BrowserWaitForSchema = z
  .object({
    folder: absolutePathSchema.optional(),
    paneId: paneIdSchema,
    selector: z.string().min(1).max(1000).optional(),
    text: z.string().min(1).max(1000).optional(),
    textGone: z.string().min(1).max(1000).optional(),
    url: z.string().min(1).max(200).optional(),
    networkIdleMs: z.number().int().min(50).max(30000).optional(),
    timeoutMs: z.number().int().min(100).max(90000).optional()
  })
  .refine(
    (v) => [v.selector, v.text, v.textGone, v.url, v.networkIdleMs].some((c) => c !== undefined),
    { message: 'pass at least one of selector, text, textGone, url, networkIdleMs' }
  )
  .refine((v) => v.url === undefined || compileUrlPattern(v.url) !== null, {
    message:
      '`url` must be a valid regex of at most 200 characters, without a repetition inside a repeated group, an alternation inside a repeated group, or more than 3 repetition operators'
  })

export function parseBrowserWaitFor(input: unknown): ParseResult<BrowserWaitForArgs> {
  const parsed = BrowserWaitForSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserWaitForArgs }
}

/* ---- T571 (T564 U4): the acting verbs. Bounds are checked HERE, at parse time, so a bad call is refused before
 * the kill-switch and before any confirm in `ask` mode (spec §6.3). The key vocabulary is judged by
 * `browser/content-check` in the same slot. ---- */

const refSchema = z.string().min(1).max(40)

/** Validated args for `browser_eval`. */
export interface BrowserEvalArgs {
  folder?: string
  paneId: string
  expression: string
  awaitPromise?: boolean
  frame?: string
  timeoutMs?: number
}

const BrowserEvalSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: paneIdSchema,
  expression: z.string().min(1).max(100_000),
  awaitPromise: z.boolean().optional(),
  frame: z.string().min(1).max(200).optional(),
  timeoutMs: z.number().int().min(100).max(30_000).optional()
})

export function parseBrowserEval(input: unknown): ParseResult<BrowserEvalArgs> {
  const parsed = BrowserEvalSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserEvalArgs }
}

/** Validated args for `browser_click`. */
export interface BrowserClickArgs {
  folder?: string
  paneId: string
  ref: string
  button?: 'left' | 'middle' | 'right'
  clickCount?: number
  modifiers?: Array<'Alt' | 'Control' | 'Meta' | 'Shift'>
  offset?: { x: number; y: number }
}

const BrowserClickSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: paneIdSchema,
  ref: refSchema,
  button: z.enum(['left', 'middle', 'right']).optional(),
  clickCount: z.number().int().min(1).max(3).optional(),
  modifiers: z
    .array(z.enum(['Alt', 'Control', 'Meta', 'Shift']))
    .max(4)
    .optional(),
  offset: z.object({ x: z.number().finite(), y: z.number().finite() }).optional()
})

export function parseBrowserClick(input: unknown): ParseResult<BrowserClickArgs> {
  const parsed = BrowserClickSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserClickArgs }
}

/** Validated args for `browser_type`. */
export interface BrowserTypeArgs {
  folder?: string
  paneId: string
  ref?: string
  text: string
  delayMs?: number
  submit?: boolean
}

const BrowserTypeSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: paneIdSchema,
  ref: refSchema.optional(),
  text: z.string().min(1).max(4000),
  delayMs: z.number().int().min(0).max(1000).optional(),
  submit: z.boolean().optional()
})

export function parseBrowserType(input: unknown): ParseResult<BrowserTypeArgs> {
  const parsed = BrowserTypeSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserTypeArgs }
}

/** Validated args for `browser_fill`. */
export interface BrowserFillArgs {
  folder?: string
  paneId: string
  fields: Array<{ ref: string; value: string }>
}

const BrowserFillSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: paneIdSchema,
  fields: z
    .array(z.object({ ref: refSchema, value: z.string().max(4000) }))
    .min(1)
    .max(20)
})

export function parseBrowserFill(input: unknown): ParseResult<BrowserFillArgs> {
  const parsed = BrowserFillSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserFillArgs }
}

/** Validated args for `browser_press`. */
export interface BrowserPressArgs {
  folder?: string
  paneId: string
  keys: string[]
  ref?: string
}

const BrowserPressSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: paneIdSchema,
  // A key name is judged by `checkBrowserContent` (BROWSER_KEY_UNKNOWN); the length bound only keeps it small.
  keys: z.array(z.string().min(1).max(64)).min(1).max(64),
  ref: refSchema.optional()
})

export function parseBrowserPress(input: unknown): ParseResult<BrowserPressArgs> {
  const parsed = BrowserPressSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserPressArgs }
}

/* ---- T572 (T564 U5): emulate, upload, download. Shapes are checked here; the ranges and the cross-argument rules
 * (`device` xor a free size, zoom in device mode, forbidden upload names, http(s) only) are judged by
 * `browser/content-check` in the same §6.3 slot, so the refusal can say what is wrong. ---- */

/** Validated args for `browser_emulate`. */
export interface BrowserEmulateArgs {
  folder?: string
  paneId: string
  zoom?: number
  device?: string
  width?: number
  height?: number
  dpr?: number
  mobile?: boolean
  touch?: boolean
  userAgent?: string
  colorScheme?: 'light' | 'dark'
  reducedMotion?: boolean
  reset?: boolean
}

const BrowserEmulateSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: paneIdSchema,
  zoom: z.number().finite().optional(),
  device: z.string().max(40).optional(),
  width: z.number().finite().optional(),
  height: z.number().finite().optional(),
  dpr: z.number().finite().optional(),
  mobile: z.boolean().optional(),
  touch: z.boolean().optional(),
  userAgent: z.string().max(512).optional(),
  colorScheme: z.enum(['light', 'dark']).optional(),
  reducedMotion: z.boolean().optional(),
  reset: z.boolean().optional()
})

export function parseBrowserEmulate(input: unknown): ParseResult<BrowserEmulateArgs> {
  const parsed = BrowserEmulateSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserEmulateArgs }
}

/** Validated args for `browser_upload`. */
export interface BrowserUploadArgs {
  folder?: string
  paneId: string
  ref: string
  paths: string[]
}

const BrowserUploadSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: paneIdSchema,
  ref: refSchema,
  // The count and the names are judged by `checkBrowserContent` (BAD_ARGS / UPLOAD_PATH_DENIED).
  paths: z.array(z.string().min(1).max(4096)).min(1).max(10)
})

export function parseBrowserUpload(input: unknown): ParseResult<BrowserUploadArgs> {
  const parsed = BrowserUploadSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserUploadArgs }
}

/** Validated args for `browser_download`. */
export interface BrowserDownloadArgs {
  folder?: string
  paneId: string
  url?: string
  ref?: string
  name?: string
  timeoutMs?: number
}

const BrowserDownloadSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: paneIdSchema,
  url: z.string().min(1).max(4096).optional(),
  ref: refSchema.optional(),
  name: z.string().min(1).max(200).optional(),
  timeoutMs: z.number().int().min(1000).max(30_000).optional()
})

export function parseBrowserDownload(input: unknown): ParseResult<BrowserDownloadArgs> {
  const parsed = BrowserDownloadSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  return { ok: true, value: dropUndefined(parsed.data) as BrowserDownloadArgs }
}

/** Validated args for `browser_set_data` (T569 U2). `data` may be any JSON value, including `null`. */
export interface BrowserSetDataArgs {
  folder?: string
  paneId: string
  data: unknown
  merge?: boolean
  expectRev?: number
}

const BrowserSetDataSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: z.string().min(1),
  data: z.unknown(),
  merge: z.boolean().optional(),
  expectRev: z.number().int().min(0).optional()
})

export function parseBrowserSetData(input: unknown): ParseResult<BrowserSetDataArgs> {
  const parsed = BrowserSetDataSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const d = parsed.data
  if (!('data' in (input as object)) || d.data === undefined) {
    return { ok: false, error: 'BAD_ARGS', detail: '`data` is required (any JSON value).' }
  }
  const value: BrowserSetDataArgs = { paneId: d.paneId, data: d.data }
  if (d.folder !== undefined) value.folder = d.folder
  if (d.merge !== undefined) value.merge = d.merge
  if (d.expectRev !== undefined) value.expectRev = d.expectRev
  return { ok: true, value }
}

/** Validated args for `browser_patch` (T569 U2). */
export interface BrowserPatchArgs {
  folder?: string
  paneId: string
  selector: string
  mode: 'inner' | 'outer' | 'append' | 'prepend' | 'remove'
  html?: string
}

const BrowserPatchSchema = z.object({
  folder: absolutePathSchema.optional(),
  paneId: z.string().min(1),
  selector: z.string().min(1).max(1000),
  mode: z.enum(['inner', 'outer', 'append', 'prepend', 'remove']),
  html: z.string().optional()
})

export function parseBrowserPatch(input: unknown): ParseResult<BrowserPatchArgs> {
  const parsed = BrowserPatchSchema.safeParse(input)
  if (!parsed.success) return fromZod(parsed.error)
  const d = parsed.data
  const value: BrowserPatchArgs = { paneId: d.paneId, selector: d.selector, mode: d.mode }
  if (d.folder !== undefined) value.folder = d.folder
  if (d.html !== undefined) value.html = d.html
  return { ok: true, value }
}

function dropUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>
}

/**
 * Router-side dispatch table: validate the args for a given {@link McpOp}.
 * Every op maps to exactly ONE parser — a `Record<McpOp, …>` rather than a
 * `switch`, so TypeScript enforces every op has an entry (no silent
 * fallthrough) and adding a verb here is one map entry, not a new `case`.
 */
const PARSERS: { [K in McpOp]: (input: unknown) => ParseResult<unknown> } = {
  get_fleet: parseGetFleet,
  // T614: no args, like get_fleet.
  github_budget: parseGetFleet,
  get_approval: parseGetApproval,
  get_session: parseGetSession,
  list_worktrees: parseListWorktrees,
  create_session: parseCreateSession,
  create_worktree: parseCreateWorktree,
  spawn_terminal: parseSpawnTerminal,
  list_terminals: parseListTerminals,
  read_terminal: parseReadTerminal,
  send_terminal: parseSendTerminal,
  browser_open: parseBrowserOpen,
  browser_list: parseBrowserList,
  browser_navigate: parseBrowserNavigate,
  browser_close: parseBrowserClose,
  browser_snapshot: parseBrowserSnapshot,
  browser_screenshot: parseBrowserScreenshot,
  browser_console: parseBrowserConsole,
  browser_network: parseBrowserNetwork,
  browser_wait_for: parseBrowserWaitFor,
  browser_eval: parseBrowserEval,
  browser_click: parseBrowserClick,
  browser_type: parseBrowserType,
  browser_fill: parseBrowserFill,
  browser_press: parseBrowserPress,
  browser_emulate: parseBrowserEmulate,
  browser_upload: parseBrowserUpload,
  browser_download: parseBrowserDownload,
  browser_set_data: parseBrowserSetData,
  browser_patch: parseBrowserPatch,
  // Guided walks (S-2): validated against their own catalog schema, like the mission verbs; the verbs'
  // semantic refusals (a script that breaks a rule, a stale rev) are the service's, so they name the rule.
  walk_open: parseMissionVerb('walk_open'),
  walk_extend: parseMissionVerb('walk_extend'),
  walk_report: parseMissionVerb('walk_report'),
  walk_get: parseMissionVerb('walk_get'),
  adopt_folder: parseAdoptFolder,
  // BUG-56: same `{ folder }` shape as adopt_folder.
  remove_folder: parseAdoptFolder,
  plan_mission: parsePlanMission,
  memory_read: parseMemoryRead,
  memory_append: parseMemoryAppend,
  memory_query: parseMemoryQuery,
  memory_promote: parseMemoryPromote,
  open_file: parseOpenFile,
  draw_canvas: parseDrawCanvas,
  view_canvas: parseViewCanvas,
  notify: parseNotify,
  create_card: parseCreateCard,
  update_card: parseUpdateCard,
  move_card: parseMoveCard,
  archive_card: parseArchiveCard,
  delete_card: parseDeleteCard,
  submit_manifest: parseSubmitManifest,
  message_session: parseMessageSession,
  speak: parseSpeak,
  create_worker: parseCreateWorker,
  list_workers: parseListWorkers,
  start_worker: parseMissionVerb('start_worker'),
  finish_worker: parseMissionVerb('finish_worker'),
  list_containers: parseListContainers,
  // T445: list_cleanup takes the optional folder; release_worktree takes a folder or an id.
  list_cleanup: parseListCleanup,
  release_worktree: parseReleaseWorktree,
  // T655: sessions are named by id, never a folder; the handler refuses a blocked one per id.
  archive_session: parseArchiveSession,
  // T661: folders are named by absolute path; the handler refuses a blocked one per path.
  hide_folder: parseHideFolder,
  // Your move (U3): anchored on `folder`; the verb has no close operation.
  your_move: parseYourMove,
  stop_containers: parseStopContainers,
  start_containers: parseStartContainers,
  remove_containers: parseRemoveContainers,
  update_worker: parseUpdateWorker,
  delete_worker: parseDeleteWorker,
  create_automation: parseCreateAutomation,
  // The same optional `{ folder }` shape as list_workers.
  list_automations: parseListWorkers,
  update_automation: parseUpdateAutomation,
  delete_automation: parseDeleteAutomation,
  orchestrator_arm: parseOrchestratorArm,
  orchestrator_disarm: parseOrchestratorDisarm,
  mission_create: parseMissionVerb('mission_create'),
  mission_get: parseMissionVerb('mission_get'),
  mission_list: parseMissionVerb('mission_list'),
  mission_add_step: parseMissionVerb('mission_add_step'),
  mission_update_step: parseMissionVerb('mission_update_step'),
  mission_log: parseMissionVerb('mission_log'),
  mission_set_blocker: parseMissionVerb('mission_set_blocker'),
  mission_clear_blocker: parseMissionVerb('mission_clear_blocker'),
  mission_request_close: parseMissionVerb('mission_request_close'),
  mission_add_milestone: parseMissionVerb('mission_add_milestone'),
  mission_add_ac: parseMissionVerb('mission_add_ac'),
  mission_link: parseMissionVerb('mission_link'),
  mission_set_done_when: parseMissionVerb('mission_set_done_when'),
  mission_settle_ac: parseMissionVerb('mission_settle_ac'),
  mission_attach: parseMissionVerb('mission_attach'),
  // Campaign ch.5a: validated against its own catalog schema, like the mission verbs.
  rebase_stack: parseMissionVerb('rebase_stack')
}

/**
 * Validate the args for a given {@link McpOp} by dispatching through
 * {@link PARSERS}. Returns the same {@link ParseResult} contract so the router
 * can branch uniformly on `ok`.
 *
 * @param op - the router op the tool maps to (one of the catalog's `MCP_OPS`).
 * @param input - the untrusted tool arguments.
 * @returns a {@link ParseResult} whose `value` shape depends on `op`.
 */
export function parseToolInput(op: McpOp, input: unknown): ParseResult<unknown> {
  return PARSERS[op](input)
}
