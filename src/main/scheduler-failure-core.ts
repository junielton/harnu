/**
 * Automations phase 1 (`docs/prds/automations.md` §5.1 "When it goes wrong") — the pure core of
 * how a failed tick is judged.
 *
 * Before this, every failed tick counted the same, so three failures in a row turned a worker
 * off whatever the cause: a laptop that lost its Wi-Fi for twenty minutes silently killed every
 * 5-minute worker on it. Failures now fall in three classes:
 *
 * - **transient** — no network, GitHub 5xx, the API overloaded, a usage limit. Nothing is wrong
 *   with the worker. It retries after 1, 5, 15, then 60 minutes (or at the reset time a usage
 *   limit gives), and does NOT count toward the streak. After 24 hours of it, one notice.
 * - **sign-in** — `gh` or Claude signed out. Retrying cannot help, so the worker pauses at once
 *   with one notice naming the command to run. A free check (no model, no GitHub call) resumes
 *   it by itself. Does not count.
 * - **real** — the run itself ended with an error, or passed its time limit. Counts; the third
 *   in a row pauses the worker.
 *
 * Harnu never flips `enabled`: that switch is the operator's. A paused worker keeps
 * `enabled: true` and carries a {@link WorkerPause} instead.
 *
 * Framework-free and side-effect-free, per ADR-0001; the shell is `scheduler-shell.ts`.
 */

/**
 * Why a worker is paused. Optional on the worker, so a file written before it still loads.
 * `folder-gone` (Automations P3) holds one project of an automation until its folder is back.
 * `no-sandbox` (Automations P8) stands while a bot's make-changes routine cannot be protected here.
 */
export type PauseReason = 'sign-in' | 'failures' | 'transient' | 'folder-gone' | 'no-sandbox'

/** The CLI a sign-in pause waits on. */
export type SignInService = 'gh' | 'claude'

export interface WorkerPause {
  why: PauseReason
  /** Epoch-ms the pause began. A run of transient failures keeps the first one's time. */
  since: number
  /** Transient only: epoch-ms the next try is due. */
  retryAt?: number
  /** Transient only: how many transient failures in a row (picks the back-off step). */
  attempts?: number
  /** Sign-in only: which CLI is signed out. */
  service?: SignInService
  /**
   * Transient only, from a usage limit that gave one: epoch-ms the limit resets. Kept apart from
   * `retryAt` so Needs you can tell a usage limit from a back-off (PRD §10).
   */
  resetAt?: number
}

/** What one finished tick means for the failure machinery. */
export type FailureClass =
  | { kind: 'ok' }
  | { kind: 'inert' }
  | { kind: 'transient'; resetAt?: number }
  | { kind: 'sign-in'; service: SignInService }
  | { kind: 'real' }

/** The subset of a `Run` (plus the raw process output) that classifying needs. */
export interface FailureInput {
  status: 'ok' | 'error' | 'timeout' | 'skipped' | 'stopped'
  result: string
  terminalReason?: string
  /** Everything the process printed, stdout and stderr, when the shell has it. */
  output?: string
}

/** Real failures in a row that pause a worker. */
export const FAILURE_STREAK_LIMIT = 3

/** The transient back-off, in minutes, by attempt (the last step repeats). */
export const TRANSIENT_BACKOFF_MINUTES: readonly number[] = [1, 5, 15, 60]

/** A worker failing transiently for this long raises one notice, and a Needs you row. */
export const TRANSIENT_NOTICE_AFTER_MS = 24 * 60 * 60_000

/** A usage limit is a Needs you row only while its reset is more than this far away (PRD §10). */
export const USAGE_LIMIT_ROW_AFTER_MS = 5 * 60 * 60_000

/** How often a sign-in pause runs its free check. */
export const SIGN_IN_CHECK_MS = 5 * 60_000

/** The command a notice names for each signed-out CLI. */
export const SIGN_IN_COMMAND: Readonly<Record<SignInService, string>> = {
  gh: 'gh auth login',
  claude: 'claude auth login'
}

// ── classify ────────────────────────────────────────────────────────────────

/**
 * Signed out of Claude. Each pattern is a sentence the CLI prints, not a bare word: a run whose
 * error merely mentions "login" (a failing test for a login page) is a real failure.
 */
const CLAUDE_SIGN_IN: readonly RegExp[] = [
  /please run \/login/i,
  /\bnot logged in\b/i,
  /invalid api key/i,
  /oauth token (has )?expired/i,
  /authentication_error/i,
  /API Error:\s*401\b/i
]

/** Signed out of GitHub's CLI. */
const GH_SIGN_IN: readonly RegExp[] = [
  /you are not logged into any github hosts/i,
  /\bgh auth login\b/i,
  /GH_TOKEN environment variable/i,
  /HTTP 401: Bad credentials/i
]

/** Nothing wrong with the worker: the network, GitHub or the API is having a moment. */
const TRANSIENT: readonly RegExp[] = [
  // Network.
  /API Error:\s*Connection error/i,
  /\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b/,
  /getaddrinfo/i,
  /\bfetch failed\b/i,
  /\bsocket hang up\b/i,
  /error connecting to api\.github\.com/i,
  // Server side: GitHub 5xx and the API's own 5xx / overloaded.
  /\bHTTP 5\d\d\b/,
  /\b50[234] (Bad Gateway|Service Unavailable|Gateway Timeout)\b/i,
  /API Error:\s*5\d\d\b/i,
  /overloaded_error/i,
  /API Error:\s*429\b/i,
  /rate_limit_error/i,
  // Usage limits.
  /usage limit reached/i,
  /\bhit your (usage )?limit\b/i,
  /\b5-hour limit reached\b/i,
  /\bweekly limit reached\b/i
]

function matchesAny(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some((p) => p.test(text))
}

/**
 * Judge one finished tick.
 *
 * A timeout is always real: the run passed its own time limit, which is the worker's to fix
 * (a smaller prompt, a longer limit), even if a network error is also in its output. Sign-in
 * is checked before transient because a 401 inside a retry loop is still a sign-in problem.
 */
export function classifyFailure(input: FailureInput, now: number): FailureClass {
  if (input.status === 'ok') return { kind: 'ok' }
  if (input.status === 'stopped' || input.status === 'skipped') return { kind: 'inert' }
  if (input.status === 'timeout') return { kind: 'real' }
  const text = [input.result, input.terminalReason ?? '', input.output ?? ''].join('\n')
  if (matchesAny(CLAUDE_SIGN_IN, text)) return { kind: 'sign-in', service: 'claude' }
  if (matchesAny(GH_SIGN_IN, text)) return { kind: 'sign-in', service: 'gh' }
  if (matchesAny(TRANSIENT, text)) {
    const resetAt = parseResetAt(text, now)
    return resetAt !== undefined ? { kind: 'transient', resetAt } : { kind: 'transient' }
  }
  return { kind: 'real' }
}

/**
 * The reset time a usage-limit message gives, when it gives one in the future.
 *
 * Two shapes are known: `Claude AI usage limit reached|1733493600` (epoch seconds) and
 * `… resets 5pm` / `… resets 3:30am (Europe/Lisbon)` (a wall-clock time, read in the computer's
 * time zone, at its next occurrence). Anything else is `undefined` and the back-off applies.
 */
export function parseResetAt(text: string, now: number): number | undefined {
  const epoch = /limit reached\|(\d{10})\b/i.exec(text)
  if (epoch) {
    const at = Number(epoch[1]) * 1000
    return at > now ? at : undefined
  }
  const clock = /\bresets (?:at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(text)
  if (clock) {
    const hour12 = Number(clock[1])
    const minute = clock[2] ? Number(clock[2]) : 0
    if (hour12 < 1 || hour12 > 12 || minute > 59) return undefined
    const hour = (hour12 % 12) + (clock[3].toLowerCase() === 'pm' ? 12 : 0)
    const at = new Date(now)
    at.setHours(hour, minute, 0, 0)
    if (at.getTime() <= now) at.setDate(at.getDate() + 1)
    return at.getTime()
  }
  return undefined
}

/** The wait before transient attempt `attempt` (1-based) is retried. */
export function transientDelayMs(attempt: number): number {
  const i = Math.min(Math.max(attempt, 1), TRANSIENT_BACKOFF_MINUTES.length) - 1
  return TRANSIENT_BACKOFF_MINUTES[i] * 60_000
}

// ── fold ────────────────────────────────────────────────────────────────────

/** A notice the scheduler owes for this step. The shell builds the text and the dedupe key. */
export type FailureNotice = 'paused-failures' | 'paused-sign-in' | 'transient-long'

/** Every notice the scheduler raises about itself, for its dedupe key. */
export type SchedulerNotice = FailureNotice | 'paused-folder-gone'

export interface FailureState {
  streak: number
  paused?: WorkerPause
}

export interface FailureStep extends FailureState {
  notice?: FailureNotice
}

/**
 * Fold one classified tick into the worker's failure state.
 *
 * - `ok` clears everything: the streak and any pause.
 * - `inert` (Stop, a skipped tick) changes nothing.
 * - `transient` leaves the streak alone and schedules the next try. A `failures` pause is kept:
 *   only a success or Try again lifts it.
 * - `sign-in` pauses at once; the notice is owed only when the pause is new.
 * - `real` counts. Reaching the limit pauses; below it, a transient or sign-in pause is lifted,
 *   since a run that got far enough to fail on its own had the network and the sign-in it needed.
 */
export function nextFailureStep(state: FailureState, cls: FailureClass, now: number): FailureStep {
  const prev = state.paused
  switch (cls.kind) {
    case 'ok':
      return { streak: 0 }
    case 'inert':
      return { ...state }
    case 'transient': {
      if (prev?.why === 'failures') return { ...state }
      const continuing = prev?.why === 'transient'
      const attempts = continuing ? (prev.attempts ?? 1) + 1 : 1
      const since = continuing ? prev.since : now
      const backoff = now + transientDelayMs(attempts)
      const resetAt = cls.resetAt !== undefined && cls.resetAt > now ? cls.resetAt : undefined
      const retryAt = resetAt ?? backoff
      const step: FailureStep = {
        streak: state.streak,
        paused: {
          why: 'transient',
          since,
          retryAt,
          attempts,
          ...(resetAt !== undefined ? { resetAt } : {})
        }
      }
      if (now - since >= TRANSIENT_NOTICE_AFTER_MS) step.notice = 'transient-long'
      return step
    }
    case 'sign-in': {
      if (prev?.why === 'failures') return { ...state }
      const same = prev?.why === 'sign-in' && prev.service === cls.service
      return {
        streak: state.streak,
        paused: { why: 'sign-in', since: same ? prev.since : now, service: cls.service },
        ...(same ? {} : { notice: 'paused-sign-in' as const })
      }
    }
    case 'real': {
      const streak = state.streak + 1
      if (streak >= FAILURE_STREAK_LIMIT) {
        const already = prev?.why === 'failures'
        return {
          streak,
          paused: already ? prev : { why: 'failures', since: now },
          ...(already ? {} : { notice: 'paused-failures' as const })
        }
      }
      return { streak }
    }
  }
}

/**
 * Whether a pause keeps triggers from being looked at. `no-sandbox` does not: each time the routine is
 * due the sandbox is checked again, and nothing starts while that check fails (Automations P8).
 */
export function holdsRuns(paused: WorkerPause | undefined): paused is WorkerPause {
  return paused !== undefined && paused.why !== 'no-sandbox'
}

/**
 * Whether a pause holds a worker back right now, and whether it overrides the cadence.
 *
 * `blocked`: the worker may not start. `due`: a transient retry whose time has come, which
 * starts the worker even when its own cadence is not due yet.
 */
export function pauseGate(
  paused: WorkerPause | undefined,
  now: number
): { blocked: boolean; due: boolean } {
  if (!holdsRuns(paused)) return { blocked: false, due: false }
  if (paused.why === 'transient') {
    const ready = paused.retryAt === undefined || paused.retryAt <= now
    return { blocked: !ready, due: ready }
  }
  return { blocked: true, due: false }
}

/** The dedupe key of a notice the scheduler raises about its own worker (D-10). */
export function schedulerNoticeKey(workerId: string, notice: SchedulerNotice): string {
  switch (notice) {
    case 'paused-folder-gone':
      return `scheduler:${workerId}:paused:folder-gone`
    case 'paused-failures':
      return `scheduler:${workerId}:paused:failures`
    case 'paused-sign-in':
      return `scheduler:${workerId}:paused:sign-in`
    case 'transient-long':
      return `scheduler:${workerId}:paused:transient`
  }
}

/** Read a `paused` field off disk: anything that is not a well-formed pause is no pause. */
export function normalizePause(raw: unknown): WorkerPause | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const p = raw as Record<string, unknown>
  const why = p.why
  if (
    why !== 'sign-in' &&
    why !== 'failures' &&
    why !== 'transient' &&
    why !== 'folder-gone' &&
    why !== 'no-sandbox'
  ) {
    return undefined
  }
  if (typeof p.since !== 'number' || !Number.isFinite(p.since)) return undefined
  const out: WorkerPause = { why, since: p.since }
  if (typeof p.retryAt === 'number' && Number.isFinite(p.retryAt)) out.retryAt = p.retryAt
  if (typeof p.attempts === 'number' && Number.isFinite(p.attempts)) out.attempts = p.attempts
  if (p.service === 'gh' || p.service === 'claude') out.service = p.service
  if (why === 'transient' && typeof p.resetAt === 'number' && Number.isFinite(p.resetAt)) {
    out.resetAt = p.resetAt
  }
  return out
}
