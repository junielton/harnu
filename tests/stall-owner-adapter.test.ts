/**
 * T545 D8 (contract P9, plan D-4): work an adapter does for its provider runs under an owner that
 * names it, `adapter:<provider>.<job>`, so a stall from Copilot is never reported as Claude's or as
 * unowned. A busy loop inside each owned segment must be attributed to that owner.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { request } from 'node:http'
import { performance } from 'node:perf_hooks'

vi.mock('../src/main/providers/copilot/headless-output', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../src/main/providers/copilot/headless-output')>()
  return {
    ...real,
    parseCopilotHeadlessOutput: (stdout: string) => {
      busy(30)
      return real.parseCopilotHeadlessOutput(stdout)
    }
  }
})

import { adapterOwner, spans } from '../src/main/monitor/stall-owner'
import { refreshProviderSessions } from '../src/main/adapter-sessions'
import { startHookServer } from '../src/main/hook-bridge'
import {
  normalizeCopilotHook,
  serializeCopilotDecision
} from '../src/main/providers/copilot/hook-events'
import { createCopilotAdapter } from '../src/main/providers/copilot/adapter'
import type { CapabilityManifest } from '../src/shared/agent-adapter'
import { ALL_OFF_MANIFEST } from '../src/shared/capability-gates'

function busy(ms: number): void {
  const end = performance.now() + ms
  while (performance.now() < end) {
    // spin: a synchronous task the stall monitor must attribute
  }
}

/** The owner the span ring names for what ran between `t0` and now. */
function ownerSince(t0: number): string | null {
  return spans.best(t0, performance.now())?.owner ?? null
}

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
let close: (() => Promise<void>) | null = null
afterEach(async () => {
  if (close) await close()
  close = null
})

describe('adapterOwner', () => {
  it('names the provider and the job', () => {
    expect(adapterOwner('copilot', 'list')).toBe('adapter:copilot.list')
    expect(adapterOwner('copilot', 'hook:preToolUse')).toBe('adapter:copilot.hook:preToolUse')
  })
})

describe('Copilot work runs under adapter owners', () => {
  it('a refresh of the session listing is adapter:copilot.list', async () => {
    const t0 = performance.now()
    await refreshProviderSessions('copilot', {
      providers: () => ['copilot'],
      manifest: async (): Promise<CapabilityManifest> => ({
        ...ALL_OFF_MANIFEST,
        provider: 'copilot',
        externalSessions: 'all'
      }),
      list: async () => ({
        sessions: [{ nativeId: ID, cwd: '/work/example-web', modifiedAt: 1, resumable: true }],
        cursor: ''
      }),
      liveNativeIds: () => new Set([ID]),
      apply: () => busy(30)
    })
    expect(ownerSince(t0)).toBe('adapter:copilot.list')
  })

  it('a hook on the provider route is adapter:<provider>.hook:<event>', async () => {
    const TOKEN = 'owner-test-token'
    const s = await startHookServer(() => busy(30), TOKEN, {
      agentHooks: (p) =>
        p === 'copilot'
          ? { normalizeHook: normalizeCopilotHook, serializeDecision: serializeCopilotDecision }
          : null
    })
    close = s.close
    const t0 = performance.now()
    await new Promise<void>((resolve, reject) => {
      const data = JSON.stringify({ sessionId: ID, cwd: '/work/example-web' })
      const req = request(
        {
          host: '127.0.0.1',
          port: s.port,
          path: `/agent/copilot/${TOKEN}/sessionStart`,
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': data.length }
        },
        (res) => {
          res.resume()
          res.on('end', () => resolve())
        }
      )
      req.on('error', reject)
      req.end(data)
    })
    expect(ownerSince(t0)).toBe('adapter:copilot.hook:sessionStart')
  })

  it('parsing a Copilot automation run is adapter:copilot.headless-parse', () => {
    const adapter = createCopilotAdapter({
      resolveCommand: async () => '/usr/local/bin/copilot',
      resolveVersion: async () => '1.0.124'
    } as Parameters<typeof createCopilotAdapter>[0])
    const t0 = performance.now()
    adapter.parseHeadlessOutput?.('')
    expect(ownerSince(t0)).toBe('adapter:copilot.headless-parse')
  })
})
