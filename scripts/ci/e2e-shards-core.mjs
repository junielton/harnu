/**
 * Splits the headless e2e specs (tests/e2e/ci/) over the shards of CI's `e2e-shard` matrix.
 *
 * Playwright's own `--shard` balances by test COUNT, and here a file's count says little about its
 * time (45 dialog tests, 15 tab-drag tests: 79 s and 121 s). So each file goes, slowest first, to
 * the shard with the least time so far. A file is never split: its tests share one app.
 *
 * SECONDS only decides the balance, never what runs. Every file found on disk is assigned to
 * exactly one shard; one with no entry counts as DEFAULT_SECONDS. Refresh the numbers from the logs
 * of a green run when the shards drift apart.
 */

/**
 * Seconds per file on ubuntu-latest: median of three green runs, 2026-12-29. dialog-geometry: median
 * of four, 2026-12-30, after its 30 s waits were removed (#736).
 */
export const SECONDS = {
  'agent-tabs.spec.ts': 33,
  'app-boot-mcp.spec.ts': 2,
  'automations-keyboard.spec.ts': 13,
  'automations-result-css.spec.ts': 2,
  'automations-scrollbar.spec.ts': 4,
  'canvas-look.spec.ts': 11,
  'canvas-picture.spec.ts': 3,
  'canvas-tools.spec.ts': 31,
  'dialog-geometry.spec.ts': 79,
  'explorer-file-focus.spec.ts': 3,
  'fleet-arrival.spec.ts': 42,
  'floating-groups.spec.ts': 12,
  'new-session-dialog.spec.ts': 4,
  'return-here-by-session.spec.ts': 7,
  'return-here-hairline.spec.ts': 6,
  'return-here-more.spec.ts': 3,
  'sidebar-focus-back.spec.ts': 12,
  'sidebar-row-states.spec.ts': 20,
  'sidebar-width.spec.ts': 6,
  'tab-drag.spec.ts': 121,
  'tab-groups.spec.ts': 28,
  'tab-panes.spec.ts': 15,
  'terminal-reattach.spec.ts': 42,
  'view-tabs-narrow.spec.ts': 4,
  'view-tabs.spec.ts': 3
}

export const DEFAULT_SECONDS = 15

/** @param {string} file */
const secondsOf = (file) => SECONDS[/** @type {keyof typeof SECONDS} */ (file)] ?? DEFAULT_SECONDS

/**
 * @param {string[]} files spec file names, in any order
 * @param {number} total number of shards
 * @returns {{ files: string[], seconds: number }[]} one entry per shard, files sorted by name
 */
export function planShards(files, total) {
  if (!Number.isInteger(total) || total < 1) throw new Error(`bad shard count: ${total}`)
  const shards = Array.from({ length: total }, () => ({
    files: /** @type {string[]} */ ([]),
    seconds: 0
  }))
  // The name breaks ties, so every shard's runner computes the same plan.
  const slowestFirst = [...new Set(files)].sort(
    (a, b) => secondsOf(b) - secondsOf(a) || (a < b ? -1 : 1)
  )
  for (const file of slowestFirst) {
    const shard = shards.reduce((least, s) => (s.seconds < least.seconds ? s : least))
    shard.files.push(file)
    shard.seconds += secondsOf(file)
  }
  for (const s of shards) s.files.sort()
  return shards
}
