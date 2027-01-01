/**
 * Codex's "Approve for me" (T545 stp-11), for a session an agent started: a model answers its requests
 * in the operator's place, in the folder's sandbox. Codex's config, the operator's or the project's,
 * neither widens nor narrows it, except that the operator's own rules for the model count.
 *
 * When the model cannot answer, Codex refuses the request, asks nobody and goes on. So Harnu makes the
 * operator the one who answers. That counts from the next turn: Harnu starts none for it and stops none.
 *
 * In a conversation the operator opens in such a session's terminal they are at the keyboard, so they answer.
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
 * What its config names. A project's rules for the model would reach it, so the operator's are named, also
 * when there are none. The sandbox's table is for a new thread alone: named on a resume, Codex forgets
 * that the thread was read-only.
 */
export const autoConfig = ({ policy }: AutoMode, isNew: boolean): Record<string, unknown> => ({
  'auto_review.policy': policy,
  ...(isNew ? { sandbox_workspace_write: { writable_roots: [], network_access: false } } : {})
})

/** The same settings for a thread that is open. */
export const autoAgain = ({ reviewer }: Pick<AutoMode, 'reviewer'>): Record<string, unknown> => ({
  approvalPolicy: 'on-request',
  sandboxPolicy: FOLDER_ONLY,
  approvalsReviewer: reviewer
})

/**
 * What a conversation gets that the operator opens in the terminal of such a session. One of `/new` has only
 * what Codex's config says, so it gets the session's limits. Another keeps its own: naming a sandbox could
 * widen it.
 */
export const openedByHand = (kind: 'new' | 'forked' | 'earlier'): Record<string, unknown> =>
  kind === 'new' ? autoAgain({ reviewer: 'user' }) : ASKED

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
 * Whether the model gave no answer, so that Codex refused in its place. A refusal of the model's own says
 * how large the risk is.
 */
export function reviewFailed({ method, params }: CodexNotification): boolean {
  if (method !== 'item/autoApprovalReview/completed') return false
  const { review } = (params ?? {}) as { review?: { status?: unknown; riskLevel?: unknown } | null }
  return review?.status === 'timedOut' || (review?.status === 'denied' && review.riskLevel == null)
}

/**
 * Whether a thread Codex opened read-only is to stay so: it was started so, the operator chose it in the
 * terminal (Codex names the profile then), or nobody knows. Otherwise it could write, and it is the
 * config that says read-only, because Codex forgets a `workspace-write`.
 */
export function staysReadOnly(
  answer: { sandbox?: unknown; activePermissionProfile?: unknown },
  had: object | null | undefined
): boolean {
  if ((answer.sandbox as { type?: unknown } | null | undefined)?.type !== 'readOnly') return false
  return answer.activePermissionProfile != null || !had || !('writableRoots' in had)
}
