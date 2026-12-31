/**
 * Automations P6 S-8 — the pure part of the worker dialog (design.md §6 "Worker dialog"): the form,
 * what fills it, what refuses a start, and what `workers:start` gets. No clock, no store, no DOM.
 *
 * A field the operator touched is never written again: not by the branch's PR, which is read after
 * the dialog opened, and not by the brief, which can take over a minute.
 */

import type { HandOffBrief, WorkerDraft, WorkerView } from '../../../preload'

export type FinishKind = WorkerDraft['finish']['kind']
type Trigger = WorkerDraft['wakes'][number]

export const FINISH_KINDS: readonly FinishKind[] = ['pr', 'checks', 'step', 'card', 'confirm']
/** The goal is one line (PRD §5.2). */
export const GOAL_MAX = 60
export const BRIEF_MAX = 4_000
/** How long the dialog waits for the branch's PR before it says it could not read it. */
export const PR_WAIT_MS = 15_000
/** When "Every morning" wakes it. */
const MORNING = '09:00'

/** An open pull request the form can name. */
export interface FormPr {
  repo: string
  number: number
  branch: string
  title: string
}

export interface WakeChoices {
  checkRed: boolean
  review: boolean
  conflict: boolean
  daily: boolean
  stepDone: boolean
}

export interface WorkerForm {
  goal: string
  /** The handing-off session's title, the goal when no PR names one. */
  title: string
  folder: string
  brief: string
  finishKind: FinishKind
  /** The target of a `pr` finish. */
  pr: FormPr | null
  /** The PR of the folder's (or the handing-off session's) branch: the job's PR. */
  knownPr: FormPr | null
  /** The folder's `owner/name` on GitHub. */
  repo: string | null
  checksBranch: string
  checksTimes: number
  step: { missionId: string; stepId: string } | null
  card: string | null
  wakes: WakeChoices
  days: number
  maxWakes: number
  branch?: string
  /** The session that hands off; the brief is written from it. */
  sourceSessionId?: string
  touched: { goal: boolean; finish: boolean; brief: boolean }
}

export interface FormStart {
  folder?: string
  sourceSessionId?: string
  branch?: string
  /** The handing-off session's title: the goal until a PR names a better one. */
  title?: string
}

export function newForm(start: FormStart): WorkerForm {
  const title = (start.title ?? '').replace(/\s+/g, ' ').trim().slice(0, GOAL_MAX)
  return {
    goal: title,
    title,
    folder: start.folder ?? '',
    brief: '',
    finishKind: 'confirm',
    pr: null,
    knownPr: null,
    repo: null,
    checksBranch: start.branch ?? '',
    checksTimes: 1,
    step: null,
    card: null,
    wakes: { checkRed: true, review: true, conflict: true, daily: false, stepDone: true },
    days: 7,
    maxWakes: 10,
    ...(start.branch ? { branch: start.branch } : {}),
    ...(start.sourceSessionId ? { sourceSessionId: start.sourceSessionId } : {}),
    touched: { goal: false, finish: false, brief: false }
  }
}

/** `owner/name` from the folder's "pull requests" address; `null` when it is not on GitHub. */
export function repoOfPullsUrl(url: string | null | undefined): string | null {
  return /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pulls$/.exec(url ?? '')?.[1] ?? null
}

/** The branch's PR arrived (or there is none). Only untouched fields move. */
export function applyBranchPr(
  form: WorkerForm,
  pr: FormPr | null,
  goalOf: (n: number) => string
): WorkerForm {
  const next = { ...form, knownPr: pr, repo: pr?.repo ?? form.repo }
  if (!form.touched.finish) {
    next.finishKind = pr ? 'pr' : 'confirm'
    next.pr = pr
  } else if (form.finishKind === 'pr' && !form.pr) {
    // "PR merges" was picked before the PR arrived.
    next.pr = pr
  }
  // The goal names the PR that ends it, which the operator may have picked.
  const named = next.finishKind === 'pr' ? next.pr : pr
  if (named && !form.touched.goal) next.goal = goalOf(named.number)
  // The PR that named the goal is gone: the session's title names it again.
  else if (!form.touched.goal && form.knownPr && form.goal === goalOf(form.knownPr.number)) {
    next.goal = form.title
  }
  return next
}

/** The operator picked the PR that ends it. */
export function pickPr(form: WorkerForm, pr: FormPr, goalOf: (n: number) => string): WorkerForm {
  return {
    ...form,
    pr,
    ...(form.touched.goal ? {} : { goal: goalOf(pr.number) }),
    touched: { ...form.touched, finish: true }
  }
}

/**
 * The brief written from `source`; dropped when the form moved on or the operator typed, and when it
 * was asked about `forPr` and another PR ends the worker now.
 */
export function applyBrief(
  form: WorkerForm,
  source: string,
  brief: string,
  forPr?: number
): WorkerForm {
  if (!brief || form.sourceSessionId !== source || form.touched.brief) return form
  const ends = form.finishKind === 'pr' ? form.pr?.number : undefined
  if (forPr !== undefined && ends !== undefined && ends !== forPr) return form
  return { ...form, brief: brief.slice(0, BRIEF_MAX) }
}

/** Another project: nothing read from the first one stays, the hand-off's source included. */
export function setFolder(form: WorkerForm, folder: string, branch?: string): WorkerForm {
  if (folder === form.folder) return form
  const fresh = newForm({ folder, branch })
  return {
    ...fresh,
    goal: form.touched.goal ? form.goal : '',
    brief: form.touched.brief ? form.brief : '',
    finishKind: form.touched.finish ? form.finishKind : 'confirm',
    checksTimes: form.checksTimes,
    wakes: form.wakes,
    days: form.days,
    maxWakes: form.maxWakes,
    touched: form.touched
  }
}

/** The three PR wakes need a PR to watch: the finish's, or the branch's own. */
export function hasPrWakes(form: WorkerForm): boolean {
  return form.finishKind === 'pr' || form.finishKind === 'checks' || form.knownPr !== null
}

function finishOf(form: WorkerForm): WorkerDraft['finish'] | null {
  switch (form.finishKind) {
    case 'pr':
      return form.pr ? { kind: 'pr', repo: form.pr.repo, number: form.pr.number } : null
    case 'checks': {
      const branch = form.checksBranch.trim()
      const times = form.checksTimes
      if (!form.repo || !branch || !Number.isSafeInteger(times) || times < 1) return null
      return { kind: 'checks', repo: form.repo, branch, times }
    }
    case 'step':
      return form.step ? { kind: 'step', ...form.step } : null
    case 'card':
      return form.card ? { kind: 'card', folder: form.folder, slug: form.card } : null
    case 'confirm':
      return { kind: 'confirm' }
  }
}

function wakesOf(form: WorkerForm): Trigger[] {
  const out: Trigger[] = []
  if (hasPrWakes(form)) {
    if (form.wakes.checkRed) out.push({ kind: 'pr', on: 'check-red' })
    if (form.wakes.review) out.push({ kind: 'pr', on: 'review' })
    if (form.wakes.conflict) out.push({ kind: 'pr', on: 'conflict' })
  }
  if (form.finishKind === 'step' && form.wakes.stepDone) {
    out.push({ kind: 'mission', on: 'step-done' })
  }
  if (form.wakes.daily) out.push({ kind: 'times', days: [0, 1, 2, 3, 4, 5, 6], at: [MORNING] })
  return out
}

/** The PR the job is about: the one that ends it, else the branch's when a PR wake watches it. */
function prOf(form: WorkerForm, prs: readonly FormPr[]): FormPr | null {
  if (form.finishKind === 'pr') return form.pr
  if (!wakesOf(form).some((w) => w.kind === 'pr')) return null
  if (form.finishKind !== 'checks') return form.knownPr
  const branch = form.checksBranch.trim()
  return prs.find((p) => p.branch === branch) ?? null
}

/** The live worker of a PR, if one has it (the engine refuses a second one). */
export function workerWithPr(
  workers: readonly WorkerView[],
  pr: { repo: string; number: number }
): WorkerView | undefined {
  return workers.find((w) => {
    const own = w.pr ?? (w.finish.kind === 'pr' ? w.finish : undefined)
    return (
      w.state !== 'finished' &&
      own?.number === pr.number &&
      own.repo.toLowerCase() === pr.repo.toLowerCase()
    )
  })
}

/** The worker that already has the form's PR. */
export function takenBy(
  form: WorkerForm,
  workers: readonly WorkerView[],
  prs: readonly FormPr[]
): { worker: WorkerView; number: number } | null {
  const pr = prOf(form, prs)
  const worker = pr ? workerWithPr(workers, pr) : undefined
  return pr && worker ? { worker, number: pr.number } : null
}

export type Problem = 'goal' | 'project' | 'blocked' | 'target' | 'limits' | 'exists'

export interface FormEnv {
  workers: readonly WorkerView[]
  blocked: (folder: string) => boolean
  prs: readonly FormPr[]
}

/** Why Start is refused, in the order of the fields; empty when it can start. */
export function problems(form: WorkerForm, env: FormEnv): Problem[] {
  const out: Problem[] = []
  if (!form.goal.trim()) out.push('goal')
  if (!form.folder) out.push('project')
  else if (env.blocked(form.folder)) out.push('blocked')
  if (!finishOf(form)) out.push('target')
  if (![form.days, form.maxWakes].every((n) => Number.isSafeInteger(n) && n > 0)) {
    out.push('limits')
  }
  if (takenBy(form, env.workers, env.prs)) out.push('exists')
  return out
}

/** What `workers:start` gets, or `null` without a finish target. A plain copy. */
export function draftOf(form: WorkerForm, prs: readonly FormPr[]): WorkerDraft | null {
  const finish = finishOf(form)
  if (!finish) return null
  const pr = prOf(form, prs)
  const branch = form.finishKind === 'pr' ? form.pr?.branch : form.branch
  const brief = form.brief.trim()
  return {
    goal: form.goal.replace(/\s+/g, ' ').trim(),
    folder: form.folder,
    ...(brief ? { brief } : {}),
    ...(branch ? { branch } : {}),
    finish,
    wakes: wakesOf(form),
    limits: { days: form.days, wakes: form.maxWakes },
    ...(pr ? { pr: { repo: pr.repo, number: pr.number } } : {}),
    ...(form.sourceSessionId ? { sourceSessionId: form.sourceSessionId } : {}),
    // Cleared by hand: without this the engine would write one at the first start.
    ...(!brief && form.touched.brief && form.sourceSessionId ? { noBrief: true } : {})
  }
}

/** What `workers:brief` is asked, or `null` when there is no session to write it from. */
export function briefRequest(form: WorkerForm): HandOffBrief | null {
  if (!form.sourceSessionId) return null
  const goal = form.goal.trim()
  const picked = form.finishKind === 'pr' ? form.pr : null
  const pr = picked ?? form.knownPr
  const branch = picked?.branch ?? form.branch
  return {
    sessionId: form.sourceSessionId,
    ...(goal ? { goal } : {}),
    ...(branch ? { branch } : {}),
    ...(pr ? { pr: { repo: pr.repo, number: pr.number } } : {})
  }
}

/**
 * Whether agents are blocked in `path`: the folder, a parent of it, or the main checkout of its
 * repository. Main's gate blocks the whole subtree of a blocked folder; `denied` holds exact paths.
 */
export function isBlockedFolder(
  path: string,
  denied: ReadonlySet<string>,
  folders: readonly { path: string; repoId?: string; isMainWorktree?: boolean }[]
): boolean {
  const within = (p: string): boolean => [...denied].some((d) => p === d || p.startsWith(`${d}/`))
  if (within(path)) return true
  const repoId = folders.find((f) => f.path === path)?.repoId
  return (
    !!repoId &&
    folders.some((f) => f.repoId === repoId && f.isMainWorktree === true && within(f.path))
  )
}

/** Every session that is, or was, a worker's own. */
export function workerSessionIds(workers: readonly WorkerView[]): string[] {
  return workers.flatMap((w) => [...(w.sessionIds ?? []), ...(w.sessionId ? [w.sessionId] : [])])
}
