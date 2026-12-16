/**
 * T936 — which background agents are still running, per session, read from the hooks Claude Code
 * posts. An agent is running until a hook says it ended: silence in its transcript says nothing,
 * since a long tool call writes no line.
 *
 * - `Stop` lists the tasks still in flight when the main turn ends (`background_tasks`).
 * - `SubagentStop` ends one. The CLI keeps listing a finished agent as `running` in later payloads,
 *   so the ended ids are remembered and filtered out.
 * - `SubagentStart` takes an id back off that list (a resumed agent).
 * - A new process (`SessionStart` startup or resume) and `SessionEnd` forget everything.
 */

/** Finished ids kept per session; the CLI only re-lists recent ones. */
const ENDED_MAX = 200
const FINISHED = new Set(['completed', 'failed', 'killed', 'stopped'])

export interface BackgroundAgentHook {
  sessionId: string
  event: string
  /** The body's `source` (SessionStart) or `reason` (SessionEnd). */
  matcher?: string
  agentId?: string
  /** The body's `background_tasks`, unvalidated; absent on an older CLI. */
  tasks?: unknown
}

export interface BackgroundAgentTracker {
  /** The session's running agent ids when this hook changed them, else `null`. */
  note(hook: BackgroundAgentHook): string[] | null
}

function runningSubagents(tasks: unknown[], ended: ReadonlySet<string>): string[] {
  const ids: string[] = []
  for (const task of tasks) {
    const t = (task ?? {}) as { id?: unknown; type?: unknown; status?: unknown }
    if (t.type !== 'subagent' || typeof t.id !== 'string') continue
    if (FINISHED.has(String(t.status)) || ended.has(t.id)) continue
    ids.push(t.id)
  }
  return ids
}

export function createBackgroundAgentTracker(): BackgroundAgentTracker {
  const running = new Map<string, string[]>()
  const ended = new Map<string, Set<string>>()

  function set(sessionId: string, ids: string[]): string[] | null {
    const before = running.get(sessionId) ?? []
    if (before.length === ids.length && before.every((id, i) => id === ids[i])) return null
    if (ids.length > 0) running.set(sessionId, ids)
    else running.delete(sessionId)
    return ids
  }

  return {
    note({ sessionId, event, matcher, agentId, tasks }) {
      const done = ended.get(sessionId) ?? new Set<string>()
      if (event === 'Stop') {
        return Array.isArray(tasks) ? set(sessionId, runningSubagents(tasks, done)) : null
      }
      if (event === 'SubagentStop' && agentId) {
        done.add(agentId)
        if (done.size > ENDED_MAX) done.delete(done.values().next().value!)
        ended.set(sessionId, done)
        return set(
          sessionId,
          (running.get(sessionId) ?? []).filter((id) => id !== agentId)
        )
      }
      if (event === 'SubagentStart' && agentId) {
        done.delete(agentId)
        return null
      }
      if (
        (event === 'SessionStart' && (matcher === 'startup' || matcher === 'resume')) ||
        (event === 'SessionEnd' && matcher !== 'clear')
      ) {
        ended.delete(sessionId)
        return set(sessionId, [])
      }
      return null
    }
  }
}
