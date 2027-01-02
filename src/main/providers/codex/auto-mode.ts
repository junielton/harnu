/**
 * Codex's "Approve for me" (T545 stp-11), for a session an agent started: a model answers its requests
 * in the operator's place, in the folder's sandbox. Codex's config, the operator's or the project's,
 * neither widens nor narrows it, except that the operator's own rules for the model count.
 *
 * When the model cannot answer, Codex refuses the request, asks nobody and goes on. So Harnu makes the
 * operator the one who answers. That counts from the next turn: Harnu starts none for it and stops none.
 *
 * It is for the start an agent asked for alone. Whoever opens the session again, or a conversation in its
 * terminal, is the operator, and at the keyboard, so they answer.
 */
import type { CodexNotification } from './rpc-client'
import { ASKED } from './thread-params'

export type Reviewer = 'auto_review' | 'user'

export interface AutoMode {
  /** The operator's own rules for the model, or none. */
  policy: string
  reviewer: Reviewer
}

/** The protocol's `sandboxPolicy` of the folder alone: no other folder of the config, and no network. */
const FOLDER_ONLY = {
  type: 'workspaceWrite',
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false
} as const

/** What a new thread is started with. */
export const autoStart = ({ reviewer }: AutoMode): Record<string, unknown> => ({
  approvalPolicy: 'on-request',
  sandbox: 'workspace-write',
  approvalsReviewer: reviewer
})

/**
 * The folder alone, as a new thread's config says it: for an agent's prompt, which nobody has read,
 * whoever answers. Never on a resume or a fork: Codex then forgets that the thread was read-only.
 */
export const OWN_FOLDER_ONLY = {
  sandbox_workspace_write: { writable_roots: [], network_access: false }
} as const

/**
 * What its config names beside that. A project's rules for the model would reach it, so the operator's are
 * named, also when there are none.
 */
export const autoConfig = ({ policy }: AutoMode): Record<string, unknown> => ({
  'auto_review.policy': policy
})

/**
 * What a conversation gets that the operator opens in the terminal of such a session. One of `/new` has only
 * what Codex's config says, so it gets the session's limits. Another keeps its own: naming a sandbox could
 * widen it.
 */
export const openedByHand = (kind: 'new' | 'forked' | 'earlier'): Record<string, unknown> =>
  kind === 'new' ? { approvalPolicy: 'on-request', sandboxPolicy: FOLDER_ONLY, ...ASKED } : ASKED

/** This Codex does not know the reviewer Harnu named. */
export const noSuchReviewer = (err: unknown): boolean =>
  err instanceof Error && /unknown variant `?auto_review/.test(err.message)

interface ConfigLayer {
  name?: { type?: unknown } | null
  config?: { auto_review?: { policy?: unknown } | null } | null
}

/** The operator's own rules for the model, from the answer to `config/read`; none when it is not sure. */
export function ownPolicy(answer: unknown): string {
  const { layers } = (answer ?? {}) as { layers?: unknown }
  if (!Array.isArray(layers)) return ''
  for (const layer of layers as Array<ConfigLayer | null>) {
    const from = layer?.name?.type
    const policy = layer?.config?.auto_review?.policy
    if (typeof from === 'string' && from !== 'project' && typeof policy === 'string') return policy
  }
  return ''
}

/**
 * Whether the model gave no answer, so that Codex refused in its place. A refusal of the model's own always
 * says how large the risk is: where the model leaves it out, Codex puts one in, `low` when the model answers
 * with a score and else `high`. In the source of 0.180.0 (`guardian-reviewer`, `assessment.rs` and
 * `completion.rs`) only a review that failed is `denied` without it.
 */
export function reviewFailed({ method, params }: CodexNotification): boolean {
  if (method !== 'item/autoApprovalReview/completed') return false
  const { review } = (params ?? {}) as { review?: { status?: unknown; riskLevel?: unknown } | null }
  return review?.status === 'timedOut' || (review?.status === 'denied' && review.riskLevel == null)
}
