import { describe, it, expect } from 'vitest'
import { sanitizeShellSessions, withholdUnmanaged } from '../src/main/detect/shell-session-core'
import { buildFleetSnapshot, type FleetSessionInput } from '../src/main/mcp/fleet-snapshot'
import type { TaskState } from '../src/main/hook-state'

/**
 * T544 (spec 2026-12-09-t544-terminal-only-tier, G-4, G-10): an Unmanaged folder terminal reaches
 * the fleet with `unmanagedClient` and NO state. The renderer says which terminals are Unmanaged in
 * its shell-session report; main never reads the setting.
 */

describe('sanitizer bounds the client id', () => {
  it('keeps an in-pattern unmanagedClient and drops any other value', () => {
    const out = sanitizeShellSessions([
      { sessionId: 'shellterm-a', folderPath: '/p', modified: '', unmanagedClient: 'codex' },
      { sessionId: 'shellterm-b', folderPath: '/p', modified: '', unmanagedClient: 'no spaces!' },
      { sessionId: 'shellterm-c', folderPath: '/p', modified: '', unmanagedClient: 42 },
      { sessionId: 'shellterm-d', folderPath: '/p', modified: '', unmanagedClient: 'x'.repeat(41) },
      { sessionId: 'shellterm-e', folderPath: '/p', modified: '' }
    ])
    expect(out.map((s) => s.unmanagedClient)).toEqual([
      'codex',
      undefined,
      undefined,
      undefined,
      undefined
    ])
    // A dropped value leaves no key behind, so the fleet row never shows `unmanagedClient: undefined`.
    expect('unmanagedClient' in out[1]).toBe(false)
  })
})

describe('unmanaged terminal has no task state in the fleet', () => {
  it('withholdUnmanaged drops the screen state of an Unmanaged terminal only', () => {
    const states: Record<string, TaskState> = {
      'shellterm-a': 'needs-input',
      'shellterm-b': 'working',
      'claude-uuid': 'idle'
    }
    const out = withholdUnmanaged(states, [
      { sessionId: 'shellterm-a', folderPath: '/p', modified: '', unmanagedClient: 'codex' },
      { sessionId: 'shellterm-b', folderPath: '/p', modified: '' }
    ])
    expect(out).toEqual({ 'shellterm-b': 'working', 'claude-uuid': 'idle' })
    expect(states['shellterm-a']).toBe('needs-input') // a new object; the input is untouched
  })

  it('buildFleetSnapshot projects unmanagedClient and omits taskState for that row', () => {
    const row = (sessionId: string, unmanagedClient?: string): FleetSessionInput => ({
      sessionId,
      folderPath: '/home/u/repo',
      status: 'active',
      isSidechain: false,
      modified: '',
      ...(unmanagedClient ? { unmanagedClient } : {})
    })
    const snap = buildFleetSnapshot(
      {
        folders: [{ path: '/home/u/repo' }],
        sessions: [row('shellterm-a', 'codex'), row('shellterm-b')],
        // Even if a state slipped through, an Unmanaged row never carries one.
        taskStates: { 'shellterm-a': 'needs-input', 'shellterm-b': 'working' },
        inflightAgentSessions: []
      },
      { redactPaths: true, denyFolders: [] }
    )
    const a = snap.sessions.find((s) => s.sessionId === 'shellterm-a')
    const b = snap.sessions.find((s) => s.sessionId === 'shellterm-b')
    expect(a?.unmanagedClient).toBe('codex')
    expect(a && 'taskState' in a).toBe(false)
    expect(b?.taskState).toBe('working')
    expect(b && 'unmanagedClient' in b).toBe(false)
  })
})
