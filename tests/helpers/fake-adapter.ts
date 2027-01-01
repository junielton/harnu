/**
 * A fake {@link AgentAdapter} for tests (T545 C2, ADR-0028).
 *
 * It declares whatever manifest a test gives it (Claude's defaults by default), and its optional
 * commands exist only when that manifest says so: `resume` only with `resume: true`, `fork` only
 * with `fork: true`, `runHeadless` only with `headless: true`, `answerApproval` only with
 * `answersApprovals: true`, `applyToolPolicy` only with a `toolCallGate`, `deliverMessage` only with
 * `receivesMessages: true`; the cloud publish guard is not a manifest flag, so it has its own
 * option. It records every command and lets a test emit events through the
 * context it was started with. It never spawns anything.
 */
import type {
  AdapterContext,
  AdapterEvent,
  AgentAdapter,
  CapabilityManifest,
  LaunchRequest,
  ProcessSpec,
  SessionRef
} from '../../src/shared/agent-adapter'

export const FAKE_PROVIDER_ID = 'fake'

/** A server-shaped provider's manifest, the opposite of Claude's on every flag that can be off. */
export const BARE_MANIFEST: CapabilityManifest = {
  provider: FAKE_PROVIDER_ID,
  cliVersion: '1.0.0',
  testedRange: { min: '1.0.0', max: '1.0.0' },
  withinTestedRange: true,
  mintsSessionId: false,
  resume: false,
  fork: false,
  transcriptTruth: false,
  usage: 'none',
  toolRestriction: 'none',
  toolRestrictionExact: false,
  toolCallGate: 'none',
  instructionInjection: 'none',
  mcpRegistration: 'none',
  mcpIdentity: 'shared',
  headless: false,
  answersApprovals: false,
  externalSessions: 'none',
  receivesMessages: false,
  subagents: 'none',
  liveness: { firstEventMs: 10_000 },
  launch: { models: ['fake-model'], effort: false, postures: ['ask'] },
  extensions: []
}

export interface FakeAdapter extends AgentAdapter {
  /** Every command called, in order, with its arguments. */
  readonly calls: Array<{ command: string; args: unknown[] }>
  /** Emit an event through the context `start` was given. Throws before `start`. */
  emit(event: AdapterEvent): void
}

function specFor(req: LaunchRequest, args: string[]): ProcessSpec {
  return {
    command: 'fake-agent',
    args: [...args, ...(req.extraArgs ?? [])],
    cwd: req.cwd,
    env: {},
    secretEnv: []
  }
}

export function createFakeAdapter(
  manifest: CapabilityManifest,
  opts: { cloudPublishGuard?: boolean } = {}
): FakeAdapter {
  const calls: FakeAdapter['calls'] = []
  let ctx: AdapterContext | null = null
  const note = (command: string, ...args: unknown[]): void => {
    calls.push({ command, args })
  }

  const adapter: FakeAdapter = {
    id: manifest.provider,
    displayName: 'Fake agent',
    calls,
    emit(event) {
      if (!ctx) throw new Error('emit before start')
      ctx.emit(event)
    },

    manifestNow() {
      return structuredClone(manifest)
    },
    async probe() {
      note('probe')
      return structuredClone(manifest)
    },
    async start(c) {
      note('start')
      ctx = c
    },
    async dispose() {
      note('dispose')
      ctx = null
    },
    async launch(req) {
      note('launch', req)
      const args = manifest.mintsSessionId && req.nativeId ? ['--id', req.nativeId] : []
      return {
        spec: specFor(req, args),
        ...(manifest.mintsSessionId && req.nativeId ? { nativeId: req.nativeId } : {})
      }
    },
    async release(ref: SessionRef, why) {
      note('release', ref, why)
    }
  }

  if (manifest.resume) {
    adapter.resume = async (req) => {
      note('resume', req)
      return { spec: specFor(req, ['--resume', req.nativeId]), nativeId: req.nativeId }
    }
  }
  if (manifest.fork) {
    adapter.fork = async (req) => {
      note('fork', req)
      return { spec: specFor(req, ['--fork', req.fromNativeId]) }
    }
  }
  if (manifest.answersApprovals) {
    adapter.answerApproval = async (ref, requestId, answer, message) => {
      note('answerApproval', ref, requestId, answer, message)
      return answer === 'deny' ? 'denied' : 'allowed'
    }
  }
  if (manifest.toolCallGate !== 'none') {
    adapter.applyToolPolicy = async (ref, policy) => {
      note('applyToolPolicy', ref, policy)
      return 'applied'
    }
  }
  if (manifest.headless) {
    adapter.runHeadless = async (req) => {
      note('runHeadless', req)
      return { command: 'fake-agent', args: ['--print'], cwd: req.cwd, env: {}, secretEnv: [] }
    }
    adapter.parseHeadlessOutput = (stdout) => ({ ok: true, isError: false, text: stdout.trim() })
  }
  if (manifest.receivesMessages) {
    adapter.deliverMessage = async (ref, envelope) => {
      note('deliverMessage', ref, envelope)
      return { outcome: 'delivered' }
    }
  }
  if (opts.cloudPublishGuard) {
    adapter.readCloudPublishGuard = async (checkouts) => {
      note('readCloudPublishGuard', checkouts)
      return { on: false, missing: checkouts, unreadable: [], file: 'fake.json' }
    }
    adapter.setCloudPublishGuard = async (checkouts, on) => {
      note('setCloudPublishGuard', checkouts, on)
      return { ok: true }
    }
  }
  return adapter
}
