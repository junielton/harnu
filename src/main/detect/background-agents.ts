/**
 * T936 — which background agents are still running, per session, read from the hooks Claude Code
 * posts. An agent is running until a hook says it ended: silence in its transcript says nothing,
 * since a long tool call writes no line.
 *
 * - `Stop` lists the tasks still in flight when the main turn ends (`background_tasks`). Every type
 *   counts except `shell` and `monitor`, which are processes, not agents. An unknown type counts: a
 *   needless confirm costs one click, a missed one costs the work.
 * - `SubagentStop` ends one. The CLI keeps listing a finished agent as `running` in later payloads,
 *   so the ended ids are remembered and filtered out.
 * - `SubagentStart` takes an id back off that list (a resumed agent).
 * - A `teammate` stays listed as `running` while it waits for messages, so hooks under its own
 *   session id tell the two apart: `TeammateIdle` marks it idle; its next tool call, or a
 *   `SendMessage` to it from the leader, marks it working; its `SessionEnd` drops it. The list and
 *   those hooks share no id, so while any listed teammate works, every listed one is reported.
 * - A new process (`SessionStart` startup or resume) and `SessionEnd` forget everything.
 */

/** Finished ids kept per session; the CLI only re-lists recent ones. */
const ENDED_MAX = 200
const FINISHED = new Set(['completed', 'failed', 'killed', 'stopped'])
const NOT_AGENTS = new Set(['shell', 'monitor'])

/** The team a leader's session owns, as `TeammateIdle.team_name` spells it. */
const teamOf = (sessionId: string): string => `session-${sessionId.slice(0, 8)}`

export interface BackgroundAgentHook {
  sessionId: string
  event: string
  /** The body's `source` (SessionStart) or `reason` (SessionEnd). */
  matcher?: string
  agentId?: string
  /** The body's `background_tasks`, unvalidated; absent on an older CLI. */
  tasks?: unknown
  /** `TeammateIdle`'s `teammate_name` and `team_name`; `sessionId` is then the teammate's own. */
  teammateName?: string
  teamName?: string
  /** The addressee of a `SendMessage` tool call. */
  messageTo?: string
}

export interface BackgroundAgentChange {
  /** The leader whose list changed, not always the session that posted the hook. */
  sessionId: string
  agentIds: string[]
}

export interface BackgroundAgentTracker {
  /** A session's running agent ids when this hook changed them, else `null`. */
  note(hook: BackgroundAgentHook): BackgroundAgentChange | null
}

interface Listed {
  agents: string[]
  teammates: string[]
}

function listTasks(tasks: unknown[], ended: ReadonlySet<string>): Listed {
  const listed: Listed = { agents: [], teammates: [] }
  for (const task of tasks) {
    const t = (task ?? {}) as { id?: unknown; type?: unknown; status?: unknown }
    if (typeof t.id !== 'string' || NOT_AGENTS.has(String(t.type))) continue
    if (FINISHED.has(String(t.status)) || ended.has(t.id)) continue
    ;(t.type === 'teammate' ? listed.teammates : listed.agents).push(t.id)
  }
  return listed
}

export function createBackgroundAgentTracker(): BackgroundAgentTracker {
  const listed = new Map<string, Listed>()
  const reported = new Map<string, string[]>()
  const ended = new Map<string, Set<string>>()
  /** Idle teammates, by their own session id. */
  const idle = new Map<string, { team: string; name: string }>()

  function report(sessionId: string): BackgroundAgentChange | null {
    const { agents, teammates } = listed.get(sessionId) ?? { agents: [], teammates: [] }
    const idling = [...idle.values()].filter((m) => m.team === teamOf(sessionId)).length
    const ids = teammates.length > idling ? [...agents, ...teammates] : agents
    const before = reported.get(sessionId) ?? []
    if (before.length === ids.length && before.every((id, i) => id === ids[i])) return null
    if (ids.length > 0) reported.set(sessionId, ids)
    else reported.delete(sessionId)
    return { sessionId, agentIds: ids }
  }

  function reportTeam(team: string): BackgroundAgentChange | null {
    const leader = [...listed.keys()].find((id) => teamOf(id) === team)
    return leader ? report(leader) : null
  }

  return {
    note({ sessionId, event, matcher, agentId, tasks, teammateName, teamName, messageTo }) {
      if (event === 'TeammateIdle') {
        if (!teammateName || !teamName) return null
        idle.set(sessionId, { team: teamName, name: teammateName })
        return reportTeam(teamName)
      }
      const mate = idle.get(sessionId)
      if (mate && (event === 'PreToolUse' || event === 'SessionEnd')) {
        idle.delete(sessionId)
        return reportTeam(mate.team)
      }
      if (event === 'PreToolUse' && messageTo) {
        for (const [id, m] of idle) {
          if (m.team === teamOf(sessionId) && (messageTo === m.name || messageTo === '*')) {
            idle.delete(id)
          }
        }
        return report(sessionId)
      }
      const done = ended.get(sessionId) ?? new Set<string>()
      if (event === 'Stop') {
        if (!Array.isArray(tasks)) return null
        const next = listTasks(tasks, done)
        if (next.agents.length + next.teammates.length > 0) listed.set(sessionId, next)
        else listed.delete(sessionId)
        return report(sessionId)
      }
      if (event === 'SubagentStop' && agentId) {
        done.add(agentId)
        if (done.size > ENDED_MAX) done.delete(done.values().next().value!)
        ended.set(sessionId, done)
        const current = listed.get(sessionId)
        if (current) current.agents = current.agents.filter((id) => id !== agentId)
        return report(sessionId)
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
        listed.delete(sessionId)
        for (const [id, m] of idle) if (m.team === teamOf(sessionId)) idle.delete(id)
        return report(sessionId)
      }
      return null
    }
  }
}
