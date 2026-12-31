/**
 * T545 D6: one rule for which client may run a worker, asked at create and update (the MCP verbs and
 * the Scheduler form alike), never at load or tick time (spec §5.9). It reads the client's capability
 * manifest through `capabilityGates()` (ADR-0028 §8, the `observe` and `act` worker rows) and asks the
 * adapter whether it takes the model, so nothing here knows which client is which.
 */
import { describe, it, expect } from 'vitest'
import type { CapabilityManifest } from '../src/shared/agent-adapter'
import {
  newWorker,
  workerClientRefusal,
  type ClientForWorker,
  type Worker,
  type WorkerChange
} from '../src/main/scheduler-core'
import { CLAUDE_MANIFEST_DEFAULTS } from '../src/main/providers/claude/adapter'
import { COPILOT_MANIFEST_DEFAULTS } from '../src/main/providers/copilot/adapter'
import { ANTIGRAVITY_MANIFEST_DEFAULTS } from '../src/main/providers/antigravity/adapter'
import { CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import { validateCopilotModel } from '../src/main/providers/copilot/headless-args'

const claude: ClientForWorker = {
  enabled: true,
  manifest: { ...CLAUDE_MANIFEST_DEFAULTS, cliVersion: '2.1.292' }
}
const copilot: ClientForWorker = {
  enabled: true,
  manifest: { ...COPILOT_MANIFEST_DEFAULTS, cliVersion: '1.0.124' } as CapabilityManifest,
  validateModel: validateCopilotModel
}
const antigravity: ClientForWorker = {
  displayName: 'Antigravity CLI',
  enabled: true,
  manifest: { ...ANTIGRAVITY_MANIFEST_DEFAULTS, cliVersion: '1.6.1' } as CapabilityManifest
}
const CREATE: WorkerChange = { isCreate: true, modelSet: true }
const EDIT: WorkerChange = { isCreate: false, modelSet: false }

function w(over: Partial<Worker> = {}): Worker {
  return { ...newWorker('w1'), folder: '/repo', prompt: 'p', name: 'n', ...over }
}

function code(r: ReturnType<typeof workerClientRefusal>): string | null {
  return r ? r.code : null
}

describe('workerClientRefusal', () => {
  it("accepts every shape of today's Claude workers (the spec §5.9 fleet)", () => {
    const fleet = [
      w({ model: 'haiku', effort: 'low', mode: 'observe' }),
      w({ model: 'haiku', effort: 'low', mode: 'act' }),
      w({ model: 'haiku', effort: 'high', mode: 'act' }),
      w({ model: 'sonnet', effort: 'medium', mode: 'act' }),
      w({ model: 'opus', effort: 'high', mode: 'act', systemPrompt: 'you may write' }),
      w({ model: 'claude-opus-5-5', allowNetwork: true })
    ]
    for (const worker of fleet) {
      expect(workerClientRefusal(worker, claude, CREATE)).toBeNull()
      expect(workerClientRefusal(worker, claude, EDIT)).toBeNull()
    }
  })

  it('UNKNOWN_PROVIDER for a client Harnu does not ship', () => {
    expect(code(workerClientRefusal(w({ provider: 'nope' }), null, CREATE))).toBe(
      'UNKNOWN_PROVIDER'
    )
  })

  it('CLIENT_DISABLED for a client the operator has not turned on', () => {
    const off = { ...copilot, enabled: false }
    expect(code(workerClientRefusal(w({ provider: 'copilot', model: 'auto' }), off, CREATE))).toBe(
      'CLIENT_DISABLED'
    )
  })

  // An edit is judged only when it touches the client, mode, model or system prompt.
  it.each([
    ['observe', 'at create', CREATE],
    ['act', 'on an edit that changes the mode', { ...EDIT, modeSet: true }],
    ['observe', 'on an edit that moves it there', { ...EDIT, providerSet: true }]
  ] as const)('refuses an %s automation on Antigravity %s (T545 E7)', (mode, _, change) => {
    const worker = w({ provider: 'antigravity', model: 'x', mode })
    expect(workerClientRefusal(worker, antigravity, change)).toEqual({
      code: 'HEADLESS_NOT_SUPPORTED',
      message: 'Antigravity CLI cannot run an automation: Harnu has no headless run for it.'
    })
  })

  it('HEADLESS_NOT_SUPPORTED for a client with no headless run', () => {
    const noHeadless = { ...copilot, manifest: { ...copilot.manifest, headless: false } }
    expect(
      code(workerClientRefusal(w({ provider: 'copilot', model: 'auto' }), noHeadless, CREATE))
    ).toBe('HEADLESS_NOT_SUPPORTED')
  })

  it('OBSERVE_NOT_SUPPORTED when the allowlist is not exact (the observeWorker gate off)', () => {
    const loose = { ...copilot, manifest: { ...copilot.manifest, toolRestrictionExact: false } }
    expect(
      code(workerClientRefusal(w({ provider: 'copilot', model: 'auto' }), loose, CREATE))
    ).toBe('OBSERVE_NOT_SUPPORTED')
  })

  it('CLIENT_UNCHECKED when no probe of the installed client succeeded, with what to do', () => {
    const failed = {
      ...copilot,
      manifest: {
        ...copilot.manifest,
        toolRestrictionExact: false,
        unchecked: 'probe-failed'
      } as CapabilityManifest
    }
    const r = workerClientRefusal(w({ provider: 'copilot', model: 'auto' }), failed, CREATE)
    expect(r?.code).toBe('CLIENT_UNCHECKED')
    expect(r?.message).toContain('could not check')
    expect(r?.message).toContain('copilot --help')
  })

  it('CLIENT_UNCHECKED when the client is not installed, saying to install it', () => {
    const missing = {
      ...copilot,
      manifest: {
        ...copilot.manifest,
        cliVersion: null,
        toolRestrictionExact: false,
        unchecked: 'not-installed'
      } as CapabilityManifest
    }
    const r = workerClientRefusal(w({ provider: 'copilot', model: 'auto' }), missing, CREATE)
    expect(r?.code).toBe('CLIENT_UNCHECKED')
    expect(r?.message).toContain('not installed')
  })

  it('CLIENT_UNCHECKED wins over OBSERVE_NOT_SUPPORTED, even if a stale manifest claims exact', () => {
    const stale = {
      ...copilot,
      manifest: { ...copilot.manifest, unchecked: 'probe-failed' } as CapabilityManifest
    }
    expect(
      code(workerClientRefusal(w({ provider: 'copilot', model: 'auto' }), stale, CREATE))
    ).toBe('CLIENT_UNCHECKED')
  })

  it.each([
    ['observe', 'OBSERVE_NOT_SUPPORTED', undefined],
    ['observe', 'OBSERVE_NOT_SUPPORTED', 'not-installed'],
    ['observe', 'OBSERVE_NOT_SUPPORTED', 'probe-failed'],
    ['act', 'ACT_NOT_SUPPORTED', undefined],
    ['act', 'ACT_NOT_SUPPORTED', 'not-installed']
  ] as const)(
    'a client with a sandbox instead of an allowlist runs no %s automation: %s (unchecked: %s) (T545 F9)',
    (mode, want, unchecked) => {
      const codex: ClientForWorker = {
        displayName: 'Codex CLI',
        enabled: true,
        manifest: {
          ...CODEX_MANIFEST_DEFAULTS,
          cliVersion: '0.180.0',
          ...(unchecked ? { unchecked } : {})
        }
      }
      const r = workerClientRefusal(
        w({ provider: 'codex', model: 'gpt-5.6-sol', mode }),
        codex,
        CREATE
      )
      expect(r?.code).toBe(want)
      expect(r?.message).toContain('Leave provider out')
      expect(r?.message).not.toContain('Install it')
      expect(r?.message).not.toContain("Use mode: 'observe'")
    }
  )

  it("Copilot's refusals read as before (T545 F9)", () => {
    const loose = { ...copilot, manifest: { ...copilot.manifest, toolRestrictionExact: false } }
    const worker = w({ provider: 'copilot', model: 'auto' })
    expect(workerClientRefusal(worker, loose, CREATE)?.message).toBe(
      'copilot has no exact tool allowlist, so it cannot run a read-only (observe) automation.'
    )
    expect(workerClientRefusal({ ...worker, mode: 'act' }, copilot, CREATE)?.message).toBe(
      "act automations run on the default client only. Use mode: 'observe' on copilot."
    )
  })

  it('ACT_NOT_SUPPORTED for act on any client but the default one (the actWorker gate off, spec §10 item 12)', () => {
    expect(
      code(
        workerClientRefusal(w({ provider: 'copilot', model: 'auto', mode: 'act' }), copilot, CREATE)
      )
    ).toBe('ACT_NOT_SUPPORTED')
  })

  it('MODEL_REQUIRED when a worker lands on another client without a model of its own', () => {
    const created = w({ provider: 'copilot' })
    expect(code(workerClientRefusal(created, copilot, { ...CREATE, modelSet: false }))).toBe(
      'MODEL_REQUIRED'
    )
    expect(
      code(
        workerClientRefusal(created, copilot, {
          isCreate: false,
          providerSet: true,
          modelSet: false
        })
      )
    ).toBe('MODEL_REQUIRED')
  })

  it('MODEL_REQUIRED when a worker moves back to the default client without a model', () => {
    // A Copilot name such as `auto` would otherwise ride along and run as `claude --model auto`.
    const movedBack = w({ model: 'auto' })
    const move: WorkerChange = { isCreate: false, providerSet: true, modelSet: false }
    expect(code(workerClientRefusal(movedBack, claude, move))).toBe('MODEL_REQUIRED')
    expect(
      workerClientRefusal(w({ model: 'haiku' }), claude, { ...move, modelSet: true })
    ).toBeNull()
  })

  it("MODEL_NOT_RECOGNIZED with the adapter's own reason", () => {
    const r = workerClientRefusal(w({ provider: 'copilot', model: 'haiku' }), copilot, CREATE)
    expect(r?.code).toBe('MODEL_NOT_RECOGNIZED')
    expect(r?.message).toContain('Claude Code model alias')
  })

  it('SYSTEM_PROMPT_NOT_SUPPORTED for a client that takes no instructions', () => {
    expect(
      code(
        workerClientRefusal(
          w({ provider: 'copilot', model: 'auto', systemPrompt: 'be terse' }),
          copilot,
          CREATE
        )
      )
    ).toBe('SYSTEM_PROMPT_NOT_SUPPORTED')
  })

  it('a valid Copilot observe worker passes', () => {
    expect(
      workerClientRefusal(w({ provider: 'copilot', model: 'auto' }), copilot, CREATE)
    ).toBeNull()
  })

  it('an edit that touches none of provider, mode, model or system prompt is never refused', () => {
    const stored = w({ provider: 'copilot', model: 'auto' })
    const off = { ...copilot, enabled: false }
    // Pausing a worker whose client was turned off later must still work.
    expect(workerClientRefusal({ ...stored, enabled: false }, off, EDIT)).toBeNull()
    expect(workerClientRefusal({ ...stored, enabled: false }, null, EDIT)).toBeNull()
  })

  it('an edit that changes the mode is judged again', () => {
    expect(
      code(
        workerClientRefusal(w({ provider: 'copilot', model: 'auto', mode: 'act' }), copilot, {
          isCreate: false,
          modeSet: true,
          modelSet: false
        })
      )
    ).toBe('ACT_NOT_SUPPORTED')
  })

  it('an edit that does not touch the model never re-judges it, so no stored worker is refused after the fact', () => {
    const stored = w({ provider: 'copilot', model: 'haiku' })
    expect(workerClientRefusal({ ...stored, name: 'renamed' }, copilot, EDIT)).toBeNull()
  })
})
