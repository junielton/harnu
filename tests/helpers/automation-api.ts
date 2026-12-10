/**
 * The Scheduler's renderer tests describe a worker (one prompt, one folder, every N minutes); the
 * window now reads `automations:*`. These build what main would answer for such a worker, with the
 * same next-run rule as `engine-core`.
 */
import { vi } from 'vitest'
import type { AutomationView, Run, Worker } from '../../src/preload'

export function asAutomation(
  w: Worker,
  opts: { runs?: readonly Run[]; running?: boolean } = {}
): AutomationView {
  const last = opts.runs?.at(-1)?.startedAt
  const nextRunAt = !w.enabled
    ? undefined
    : w.paused
      ? w.paused.why === 'transient'
        ? w.paused.retryAt
        : undefined
      : last === undefined
        ? 0
        : last + w.everyMinutes * 60_000
  return {
    id: w.id,
    name: w.name,
    enabled: w.enabled,
    subject: 'upkeep',
    origin: 'operator',
    triggers: [{ kind: 'interval', everyMinutes: w.everyMinutes }],
    conditions: [],
    do: { kind: 'prompt', prompt: w.prompt },
    folders: [w.folder],
    mode: w.mode,
    model: w.model,
    effort: w.effort,
    timeoutSeconds: w.timeoutSeconds,
    carryLastResult: w.carryLastResult,
    allowNetwork: w.allowNetwork === true,
    systemPrompt: w.systemPrompt,
    ifMissed: 'skip',
    runOnBoot: w.runOnBoot,
    notifyOn: w.notifyOn ?? 'silent',
    pinnedAt: w.pinnedAt,
    perFolder: {
      [w.folder]: {
        lastRunAt: last,
        failureStreak: w.failureStreak,
        paused: w.paused,
        seenKeys: []
      }
    },
    projects: [{ folder: w.folder, nextRunAt, running: opts.running === true }]
  } as AutomationView
}

/** The `automations:*` calls the store makes, over a test's own workers and runs. */
export function automationApi(source: {
  workers: () => readonly Worker[]
  runs?: (id: string) => readonly Run[]
  running?: () => readonly string[]
}) {
  const view = (w: Worker): AutomationView =>
    asAutomation(w, {
      runs: source.runs?.(w.id),
      running: source.running?.().includes(w.id)
    })
  return {
    automationsList: vi.fn(async () => ({ items: source.workers().map(view) })),
    automationsRuns: vi.fn(async (id: string) => [...(source.runs?.(id) ?? [])]),
    automationsSave: vi.fn(async (draft: Partial<AutomationView>) => {
      const found = source.workers().find((w) => w.id === draft.id)
      const base = found
        ? view(found)
        : ({ id: 'new', perFolder: {}, projects: [] } as unknown as AutomationView)
      return { ...base, ...draft } as AutomationView
    }),
    onAutomationsChanged: vi.fn(() => () => {})
  }
}
