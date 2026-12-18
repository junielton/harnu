/**
 * The quit transaction (spec 2026-12-09 typing path, S-3b-2; AC-8). No electron here: the app's own
 * calls are injected, so the order and the deadlines are tested without one.
 *
 * - {@link createHostCleanup}: posts the PTY host's cleanup, waits for its answer, and when none comes
 *   in 2 s kills the host and sweeps the shells' sessions from main.
 * - {@link createShutdown}: the one promise that settles within 3 s, never rejects and never quits.
 * - {@link createQuitFlow}: what `before-quit`, the window's `close` and an update's install do around it.
 */
import type { QuitEntry } from './protocol'

/** How long the host has to say `killedAll` before main takes the cleanup over. */
export const HOST_ANSWER_MS = 2_000
/** After killing a silent host, how long what it had already posted is still read. */
export const HOST_DRAIN_MS = 100
/** The quit's whole budget, from the moment `before-quit` was cancelled. */
export const SHUTDOWN_DEADLINE_MS = 3_000

/** What `beginQuit` of the client gives: the frozen list and the host's answer. */
export interface QuitHandle {
  /** The shells to sweep: a copy, longer if a spawn posted earlier has answered since. */
  entries(): QuitEntry[]
  /** Settles when the host says its cleanup is over. */
  killedAll: Promise<void>
}

export interface HostCleanupDeps {
  /** Freezes the quit list and posts the host's cleanup with it. Called synchronously. */
  begin(): QuitHandle
  /** Ends the host process for good and reads what it had posted, `drainMs` at most. */
  killHost(drainMs: number): Promise<void>
  /** The sweep, from main, of the sessions of `entries`. Never rejects. */
  sweep(entries: QuitEntry[]): Promise<void>
  answerMs?: number
}

export function createHostCleanup(deps: HostCleanupDeps): () => Promise<void> {
  const answerMs = deps.answerMs ?? HOST_ANSWER_MS
  return async () => {
    const quit = deps.begin()
    let timer: ReturnType<typeof setTimeout> | undefined
    const silent = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), answerMs)
    })
    const answered = await Promise.race([quit.killedAll.then(() => true as const), silent])
    clearTimeout(timer)
    if (answered) return
    // The host did not answer: it is killed, its last words are read, and main sweeps.
    try {
      await deps.killHost(HOST_DRAIN_MS)
    } catch (err) {
      console.error('[pty-host] killing the silent host failed', err)
    }
    await deps.sweep(quit.entries())
  }
}

export interface ShutdownDeps {
  /** No terminal opens from here on. */
  closeAdmission(): void
  /** The sessions still working now, read from memory before anything is torn down. */
  workingSessions(): string[]
  /** Posts the host's cleanup: the first step, so no other step delays the shells' signals. */
  cleanupHost(): Promise<unknown>
  /** Every other teardown. All start together, none waits for another. */
  steps: ((working: string[]) => unknown)[]
  deadlineMs?: number
}

export interface ShutdownResult {
  /** False when the deadline passed with work still pending. */
  complete: boolean
}

export interface Shutdown {
  /** The one shutdown: a second call gets the same promise. Settles within the deadline. */
  shutdown(): Promise<ShutdownResult>
  settled(): boolean
}

/** Runs `step`, whatever it does: a throw or a rejection ends it, and nothing else. */
function settle(label: string, step: () => unknown): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      Promise.resolve(step()).then(
        () => resolve(),
        (err: unknown) => {
          console.error(`[quit] ${label} failed`, err)
          resolve()
        }
      )
    } catch (err) {
      console.error(`[quit] ${label} failed`, err)
      resolve()
    }
  })
}

/**
 * No timer can interrupt synchronous JavaScript, so the deadline bounds what is asynchronous: a write
 * that never ends is left behind at 3 s. The host's cleanup is posted before any other step runs.
 */
export function createShutdown(deps: ShutdownDeps): Shutdown {
  const deadlineMs = deps.deadlineMs ?? SHUTDOWN_DEADLINE_MS
  let running: Promise<ShutdownResult> | undefined
  let done = false

  async function run(): Promise<ShutdownResult> {
    try {
      deps.closeAdmission()
    } catch (err) {
      console.error('[quit] closing spawn admission failed', err)
    }
    let working: string[] = []
    try {
      working = deps.workingSessions()
    } catch (err) {
      console.error('[quit] reading the working sessions failed', err)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), deadlineMs)
    })
    const work: Promise<void>[] = [settle('the host cleanup', () => deps.cleanupHost())]
    for (const [index, step] of deps.steps.entries()) {
      work.push(settle(`step ${index + 1}`, () => step(working)))
    }
    const complete = await Promise.race([Promise.all(work).then(() => true as const), deadline])
    clearTimeout(timer)
    done = true
    return { complete }
  }

  return {
    shutdown: () => (running ??= run()),
    settled: () => done
  }
}

export interface QuitFlowDeps {
  shutdown(): Promise<ShutdownResult>
  quit(): void
  exit(code: number): void
  platform: NodeJS.Platform
  deadlineMs?: number
  /** Main's clock in ms, for tests. */
  now?(): number
}

export interface QuitEvent {
  preventDefault(): void
}

export interface QuitFlow {
  /** Called once the quit guard let the quit through. */
  beforeQuit(event: QuitEvent): void
  /** Called once the quit guard let the window close through. */
  windowClose(event: QuitEvent): void
  /** The update's install: the shutdown first, then `quitAndInstall`, then a quit whatever it did. */
  installUpdate(quitAndInstall: () => void): Promise<void>
}

export function createQuitFlow(deps: QuitFlowDeps): QuitFlow {
  const deadlineMs = deps.deadlineMs ?? SHUTDOWN_DEADLINE_MS
  const now = deps.now ?? ((): number => Date.now())
  let state: 'idle' | 'running' | 'done' = 'idle'
  let startedAt = 0
  let run: Promise<ShutdownResult> | undefined

  function start(): Promise<ShutdownResult> {
    if (!run) {
      state = 'running'
      startedAt = now()
      run = deps.shutdown().then((result) => {
        state = 'done'
        return result
      })
    }
    return run
  }

  /** Windows still close and unload after `app.quit()`: at the 3 s mark the process ends anyway. */
  function armExit(): void {
    const left = Math.max(0, startedAt + deadlineMs - now())
    setTimeout(() => deps.exit(0), left).unref?.()
  }

  return {
    beforeQuit(event) {
      if (state === 'done') return
      event.preventDefault()
      if (state === 'running') return
      void start().then((result) => {
        if (result.complete) {
          deps.quit()
          armExit()
        } else {
          deps.exit(0)
        }
      })
    },
    windowClose(event) {
      // Closing the window quits the app on Linux and Windows, and unloads the renderer before
      // `before-quit` would run: the shutdown must run first, with every PTY still live.
      if (deps.platform === 'darwin' || state === 'done') return
      event.preventDefault()
      deps.quit()
    },
    async installUpdate(quitAndInstall) {
      await start()
      try {
        quitAndInstall()
      } catch (err) {
        console.error('[updater] quitAndInstall failed', err)
      }
      // It returns without quitting when the install fails; after it, so the install is not cut.
      deps.quit()
      armExit()
    }
  }
}
