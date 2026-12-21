/**
 * The boot wave (design.md §6 "Boot wave"): what a terminal pane shows while its CLI session
 * boots. This module holds the record's type; `session-host.ts` owns every record.
 */

/** One boot of one session. `id` tells two boots apart; `done` turns true once and stays. */
export interface SessionBoot {
  id: number
  done: boolean
}
