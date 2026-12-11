/**
 * T545 D2: ADR-0028 §8's feature-to-capability table is complete. Every key of `CapabilityGates`
 * is either read by the code that decides the feature (and its flag-off case is pinned by a test),
 * or names the unit that owns it. A new key with neither fails here, so a capability cannot be
 * added to the manifest without saying where Harnu reads it.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ALL_OFF_MANIFEST, capabilityGates } from '../src/shared/capability-gates'

const ROOT = join(__dirname, '..')

type Consumer =
  /** `file` reads the gate (it contains `match`, by default `.<key>`); `test` pins its flag-off case. */
  | { file: string; match?: string; test: string }
  /** No reader in D2: the unit that owns it, and why nothing shows a wrong state meanwhile. */
  | { owner: string; why: string }

const CONSUMERS: Record<string, Consumer> = {
  fork: {
    file: 'src/renderer/src/composables/useSessionActions.ts',
    test: 'tests/capability-hiding-renderer.test.ts'
  },
  resume: {
    file: 'src/renderer/src/composables/useSessionActions.ts',
    test: 'tests/capability-hiding-renderer.test.ts'
  },
  taskStateAfterRestart: {
    file: 'src/renderer/src/components/session-dot.ts',
    test: 'tests/capability-hiding-renderer.test.ts'
  },
  noSignalDeadlineMs: {
    file: 'src/main/adapter-router-ipc.ts',
    match: 'noSignalDeadlineMs(',
    test: 'tests/session-signal-monitor.test.ts'
  },
  approvalInbox: {
    file: 'src/renderer/src/lib/session-limits.ts',
    test: 'tests/capability-hiding-renderer.test.ts'
  },
  orchestratorGuard: {
    file: 'src/main/mcp/tool-handlers.ts',
    test: 'tests/capability-hiding-main.test.ts'
  },
  sentinelAutoDeny: {
    file: 'src/main/sentinel-resolver.ts',
    test: 'tests/capability-hiding-main.test.ts'
  },
  observeWorker: {
    owner: 'D6',
    why: 'Scheduler workers run only the default client until D6 lets a worker pick one.'
  },
  actWorker: {
    owner: 'D6',
    why: 'Scheduler workers run only the default client until D6 lets a worker pick one.'
  },
  usagePanels: {
    file: 'src/renderer/src/components/footer-format.ts',
    test: 'tests/capability-hiding-renderer.test.ts'
  },
  usageHistory: {
    owner: 'C3',
    why: "The usage scan reads only the default client's transcript root, so another client's sessions never enter the history."
  },
  activeElsewhere: {
    file: 'src/main/adapter-sessions.ts',
    test: 'tests/adapter-sessions.test.ts'
  },
  messageSession: {
    file: 'src/main/mcp/tool-handlers.ts',
    test: 'tests/capability-hiding-main.test.ts'
  },
  environmentDoc: {
    file: 'src/renderer/src/lib/session-limits.ts',
    test: 'tests/capability-hiding-renderer.test.ts'
  },
  mcpVerbs: {
    file: 'src/renderer/src/lib/session-limits.ts',
    test: 'tests/capability-hiding-renderer.test.ts'
  },
  subagentChildren: {
    file: 'src/renderer/src/lib/session-limits.ts',
    test: 'tests/capability-hiding-renderer.test.ts'
  },
  effortField: {
    file: 'src/shared/client-settings.ts',
    match: 'gates.effortField',
    test: 'tests/client-settings.test.ts'
  },
  toolFields: {
    file: 'src/shared/client-settings.ts',
    match: 'gates.toolFields',
    test: 'tests/client-settings.test.ts'
  },
  modelChoices: {
    owner: 'T545 D5',
    why: "The launch form's model row is free text for every client today; a client with a model list would feed the row's suggestions."
  },
  postures: {
    file: 'src/shared/client-settings.ts',
    match: 'gates.postures',
    test: 'tests/client-settings.test.ts'
  },
  companionMod: {
    owner: 'D2 Task 4',
    why: 'The agent launch branch never asks the companion provider (pinned in tests/pty-agent-launch.test.ts).'
  },
  bundledSkills: {
    owner: 'D2 Task 4',
    why: 'The agent launch branch never asks the bundled-skills provider (pinned in tests/pty-agent-launch.test.ts).'
  },
  modsAudit: {
    owner: 'D2 Task 4',
    why: 'The agent launch branch installs no mod, so the audit has nothing of it to list.'
  },
  statusLine: {
    file: 'src/renderer/src/components/footer-format.ts',
    test: 'tests/capability-hiding-renderer.test.ts'
  }
}

const KEYS = Object.keys(capabilityGates(ALL_OFF_MANIFEST))

describe('the feature-to-capability table', () => {
  it('every gate has a consumer or an owning unit', () => {
    expect(KEYS.filter((k) => !(k in CONSUMERS))).toEqual([])
  })

  it('names no gate that does not exist', () => {
    expect(Object.keys(CONSUMERS).filter((k) => !KEYS.includes(k))).toEqual([])
  })

  for (const [key, c] of Object.entries(CONSUMERS)) {
    if ('owner' in c) {
      it(`${key} is owned by ${c.owner}`, () => {
        expect(c.why.length).toBeGreaterThan(20)
      })
      continue
    }
    it(`${key} is read in ${c.file} and pinned by ${c.test}`, () => {
      expect(readFileSync(join(ROOT, c.file), 'utf8')).toContain(c.match ?? `.${key}`)
      expect(existsSync(join(ROOT, c.test))).toBe(true)
      // The test names the key: a flag-off case for this row, not just a file that exists.
      expect(readFileSync(join(ROOT, c.test), 'utf8')).toContain(key)
    })
  }
})
