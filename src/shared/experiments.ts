/**
 * Features on trial (T1088): the one registry behind Settings → Experimental.
 *
 * Adding an experiment is one entry here plus its i18n keys in both locales. Each entry is off
 * by default and carries the date on which the feature becomes a normal one or is deleted;
 * `tests/experiments-registry.test.ts` fails once that date has passed.
 *
 * Main reads a switch with `isExperimentOn` and hears changes with `onExperimentChange`
 * (`src/main/experiments.ts`); the renderer reads `useExperimentsStore().isOn`. Code behind an
 * experiment starts only while one of those says it is on.
 */

export interface ExperimentDef {
  /** Stable: it is the key the switch is stored under. */
  id: string
  /** i18n key of the row's name. */
  nameKey: string
  /** i18n key of the row's one sentence. */
  hintKey: string
  /** `YYYY-MM-DD`: by then the feature is a normal one or is deleted. */
  decideBy: string
  /** i18n key of the optional result line; its `{placeholders}` are the numbers main counted. */
  resultKey?: string
}

const REGISTRY = [] as const satisfies readonly ExperimentDef[]

/** The ids in the registry (`never` while it is empty). */
export type ExperimentId = (typeof REGISTRY)[number]['id']

export const EXPERIMENTS: readonly ExperimentDef[] = REGISTRY

/** The numbers of one result line, counted and kept on this machine only. */
export type ExperimentResult = Record<string, number>

export interface ExperimentsState {
  /** Only what was switched at least once; a missing id is off. */
  enabled: Record<string, boolean>
  results: Record<string, ExperimentResult>
}
