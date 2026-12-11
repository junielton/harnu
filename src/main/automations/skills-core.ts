/**
 * Automations P4, mission step stp-12: "Skill not found: /name" on an automation's row (PRD §10,
 * "A prompt names a skill that is gone": the run starts and the row says so).
 *
 * Staging runs at spawn and per project, since a project can carry its own skills. The names that
 * did not stage are kept on that project's state (`FolderState.missingSkills`), and the window is
 * sent only the ones the prompt still names, so a fixed prompt clears the mark before its next run.
 * A name refused for a reason (it declares hooks, an unsafe layout) was found: the run reports it
 * as today, and it is not "not found". Pure.
 */

import { parseSkillMentions } from '../scheduler-core'
import type { FolderState } from './types'

/** The mentions that did not stage, leaving out the ones that were found and refused. */
export function skillsNotFound(
  mentions: readonly string[],
  staged: readonly string[],
  rejected: readonly string[]
): string[] {
  return mentions.filter((m) => !staged.includes(m) && !rejected.includes(m))
}

/** Of the names a project kept, the ones `prompt` still names, in the prompt's order. */
export function stillNamed(prompt: string, missing: readonly string[] | undefined): string[] {
  if (!missing || missing.length === 0) return []
  return parseSkillMentions(prompt).filter((m) => missing.includes(m))
}

/** `s` with `missing` kept; `s` itself when nothing changes, so the store writes nothing. */
export function withMissingSkills(s: FolderState, missing: readonly string[]): FolderState {
  const had = s.missingSkills ?? []
  if (had.length === missing.length && had.every((m, i) => m === missing[i])) return s
  const next: FolderState = { ...s }
  if (missing.length > 0) next.missingSkills = [...missing]
  else delete next.missingSkills
  return next
}
