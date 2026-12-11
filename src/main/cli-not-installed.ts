/**
 * T545 D6: thrown by an adapter's `runHeadless` when its CLI is not on this machine. A Scheduler
 * tick on a non-default client records it as `skipped` (plan D-8): a client the operator has not
 * installed is not the worker failing, so it never counts toward the three-failure pause.
 */
export class CliNotInstalledError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CliNotInstalledError'
  }
}

/** Recognise the error across module instances, by name (the same convention as the scheduler's). */
export function isCliNotInstalled(err: unknown): err is CliNotInstalledError {
  return (err as { name?: unknown } | null)?.name === 'CliNotInstalledError'
}
