import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Where Claude Code keeps its files on this machine — the ONE place these paths are spelled.
 *
 * Pure path arithmetic: no fs call, no cache. `homedir()` is read on every call, so a caller
 * that resolves the path at module load and one that resolves it per call behave as they did
 * when each built the path itself. Callers keep their own `root` parameters as test seams; only
 * the default comes from here (T545 B1).
 */

/** `~/.claude/projects`: one folder per working directory slug, holding session transcripts. */
export function claudeProjectsRoot(): string {
  return join(homedir(), '.claude', 'projects')
}
