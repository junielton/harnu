/**
 * T545 D8 (contract P9, plan D-4): work an adapter does for its provider runs under an owner that
 * names it, `adapter:<provider>.<job>`, so a stall from Copilot is never reported as Claude's or as
 * unowned. A busy loop inside each owned segment must be attributed to that owner.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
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

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '0.0.0' } }))

import { adapterOwner, spans } from '../src/main/monitor/stall-owner'
import { Server } from 'node:http'
import { WebSocketServer } from 'ws'
import { createServerPort } from '../src/main/server-port'
import { guardVerdict } from '../src/main/providers/codex/guard'
import { createCodexListing } from '../src/main/providers/codex/listing'
import { createCodexRpcClient, type CodexSocket } from '../src/main/providers/codex/rpc-client'
import { codexHarness } from './helpers/codex-harness'
import { refreshProviderSessions } from '../src/main/adapter-sessions'
import {
  normalizeCopilotHook,
  serializeCopilotDecision
} from '../src/main/providers/copilot/hook-events'
import { createCopilotAdapter } from '../src/main/providers/copilot/adapter'
import { routeAgentHook, startHookServer } from '../src/main/hook-bridge'
import { createAntigravityAdapter } from '../src/main/providers/antigravity/adapter'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createOwnSessionLedger } from '../src/main/own-session-ledger'
import { mkRealTmp, realTmpdir } from './helpers/tmp'
import { normalizeAntigravityHook } from '../src/main/providers/antigravity/hook-events'
import { listAntigravitySessions } from '../src/main/providers/antigravity/session-store'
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

describe('Antigravity work runs under adapter owners (T545 E10)', () => {
  it('its own listing work is adapter:antigravity.list', async () => {
    const t0 = performance.now()
    // `limit` is read while the page is cut: inside the listing's synchronous segment.
    await listAntigravitySessions(realTmpdir(), [{ nativeId: ID, cwd: '/work/w', boundAt: 1 }], {
      get limit() {
        busy(30)
        return 10
      }
    })
    expect(ownerSince(t0)).toBe('adapter:antigravity.list')
  })

  it('a hook on the provider route is adapter:antigravity.hook:<event>', () => {
    const t0 = performance.now()
    const handled = routeAgentHook(
      'antigravity',
      'PreToolUse',
      JSON.stringify({
        harnuRow: 'synthetic-1',
        event: {
          conversationId: ID,
          workspacePaths: ['/work/example-web'],
          toolCall: { name: 'run_command', args: { CommandLine: 'ls' } }
        }
      }),
      { normalizeHook: normalizeAntigravityHook },
      () => busy(30)
    )
    expect(handled).not.toBeNull()
    expect(ownerSince(t0)).toBe('adapter:antigravity.hook:PreToolUse')
  })

  it('building a launch is adapter:antigravity.launch', async () => {
    const adapter = createAntigravityAdapter({
      resolveCommand: async () => '/usr/local/bin/agy',
      prober: {
        resolveCommand: async () => '/usr/local/bin/agy',
        stamp: async () => null,
        readVersion: async () => null,
        runHelp: async () => '',
        store: { read: async () => null, write: async () => {} }
      },
      log: () => {}
    })
    let t0 = 0
    await adapter.launch({
      harnuSessionId: 'synthetic-1' as never,
      cwd: '/work/example-web',
      // Read while the argv is built: the launch's own synchronous work, after the probe.
      get prompt() {
        if (!t0) {
          t0 = performance.now()
          busy(30)
        }
        return 'hello'
      }
    } as never)
    expect(ownerSince(t0)).toBe('adapter:antigravity.launch')
  })
})

describe('Codex work runs under adapter owners (T545 F11)', () => {
  // Not each frame by itself: a flood is thousands of spans too short for the span ring to keep.
  it.skipIf(process.platform === 'win32')(
    'a flood of short frames from its server is adapter:codex.events',
    async () => {
      const dir = mkRealTmp('cx-')
      const path = join(dir, 's')
      const server = new Server()
      const wss = new WebSocketServer({ server })
      const FRAMES = 200
      const frame = JSON.stringify({ method: 'thread/status/changed', params: {} })
      wss.on('connection', (ws, req) => {
        ws.on('message', () => {
          // One write, so the frames arrive together.
          req.socket.cork()
          for (let n = 0; n < FRAMES; n++) ws.send(frame)
          req.socket.uncork()
        })
      })
      await new Promise<void>((resolve) => server.listen(path, resolve))
      let heard = 0
      let t0 = 0
      let done: () => void = () => undefined
      const all = new Promise<void>((resolve) => (done = resolve))
      const client = createCodexRpcClient({
        socketPath: path,
        handshake: async () => {},
        onNotification: () => {
          t0 ||= performance.now()
          busy(0.3)
          if (++heard === FRAMES) done()
        },
        onServerRequest: () => {},
        log: { info: () => {}, warn: () => {}, error: () => {} }
      })
      try {
        await client.connect()
        client.notify('go')
        await all
        await new Promise((r) => setImmediate(r))
        expect(ownerSince(t0)).toBe('adapter:codex.events')
      } finally {
        client.close()
        wss.close()
        server.closeAllConnections()
        server.close()
        await rm(dir, { recursive: true, force: true })
      }
    }
  )

  it('reading a page of its sessions is adapter:codex.list', async () => {
    const thread = {
      id: ID,
      cwd: '/work/example-web',
      updatedAt: 1,
      get name() {
        busy(30)
        return 'A session'
      }
    }
    const ask = async <T>(): Promise<T> => ({ data: [thread], nextCursor: null }) as T
    const listing = createCodexListing({ running: () => ask, borrow: (use) => use(ask) })
    const t0 = performance.now()
    expect(await listing.list({})).toHaveLength(1)
    expect(ownerSince(t0)).toBe('adapter:codex.list')
  })

  it('building the terminal of a launch is adapter:codex.launch', async () => {
    const { adapter } = await codexHarness()
    let t0 = 0
    await adapter.launch({
      harnuSessionId: 'row-1',
      cwd: '/work/example-web',
      posture: 'ask',
      // The command is built last, so the clock starts again at each read.
      get extraArgs() {
        t0 = performance.now()
        busy(30)
        return ['--no-alt-screen']
      }
    })
    expect(t0).toBeGreaterThan(0)
    expect(ownerSince(t0)).toBe('adapter:codex.launch')
  })

  it('starting the server of a launch is adapter:codex.launch, in the port that spawns it', async () => {
    const { adapter, codex } = await codexHarness()
    const acquire = vi.spyOn(codex.servers, 'acquire')
    await adapter.launch({ harnuSessionId: 'row-1', cwd: '/work/example-web', posture: 'ask' })
    const { owner } = acquire.mock.calls[0][0]
    expect(owner).toBe('adapter:codex.launch')

    const spawned = (ownerOfSpec?: string): Promise<number> =>
      new Promise((resolve) => {
        const port = createServerPort({
          spawn: () => {
            const t0 = performance.now()
            busy(30)
            resolve(t0)
            return Object.assign(new EventEmitter(), { pid: 1 }) as never
          },
          exists: async () => false,
          probe: () => new Promise(() => {}),
          unlink: async () => {},
          baseEnv: async () => ({}),
          now: () => Date.now(),
          killGroup: () => {},
          log: { info: () => {}, warn: () => {}, error: () => {} }
        })
        const process = { command: 'x', args: [], cwd: '/', env: {}, secretEnv: [] }
        const spec = {
          key: 'k',
          process,
          socketPath: '/s',
          ...(ownerOfSpec && { owner: ownerOfSpec })
        }
        void port.acquire(spec, 'h').catch(() => {})
        close = async () => port.stopAllNow()
      })
    expect(ownerSince(await spawned(owner))).toBe('adapter:codex.launch')
    expect(ownerSince(await spawned())).toBeNull()
  })

  it('so is what a launch sends to start the thread', async () => {
    let t0 = 0
    const openSocket = (path: string): CodexSocket => {
      const socket = codex.openSocket(path)
      const send = socket.send.bind(socket)
      socket.send = (text) => {
        if (text.includes('"thread/start"')) {
          t0 = performance.now()
          busy(30)
        }
        send(text)
      }
      return socket
    }
    const { adapter, codex } = await codexHarness({ openSocket })
    await adapter.launch({ harnuSessionId: 'row-1', cwd: '/work/example-web', posture: 'ask' })
    expect(t0).toBeGreaterThan(0)
    expect(ownerSince(t0)).toBe('adapter:codex.launch')
  })

  it('a guard hook is adapter:codex.hook:<event>, before and after its question', async () => {
    const TOKEN = 'owner-test-token'
    const s = await startHookServer(() => {}, TOKEN, {
      toolGuard: (p) =>
        p === 'codex'
          ? () => {
              busy(30)
              return Promise.resolve('{}')
            }
          : null
    })
    close = s.close
    let t0 = performance.now()
    const res = await fetch(`http://127.0.0.1:${s.port}/agent/codex/${TOKEN}/preToolUse`, {
      method: 'POST',
      body: '{}'
    })
    expect(res.status).toBe(200)
    expect(ownerSince(t0)).toBe('adapter:codex.hook:preToolUse')

    await guardVerdict(
      {
        tool_name: 'apply_patch',
        session_id: ID,
        get cwd() {
          t0 = performance.now()
          busy(30)
          return '/work/example-web'
        },
        tool_input: { command: '*** Begin Patch\n*** Add File: a.txt\n+a\n*** End Patch' }
      },
      async () => '/work/example-web'
    )
    expect(ownerSince(t0)).toBe('adapter:codex.hook:preToolUse')
  })
})

describe('the own-session ledger runs under owners (T545 E10)', () => {
  /** Spin inside the `JSON` call that handles the ledger's document, on either side of the disk. */
  function slowLedgerJson(method: 'parse' | 'stringify'): () => void {
    const real = JSON[method] as (...args: unknown[]) => unknown
    const spy = vi.spyOn(JSON, method).mockImplementation(((...args: unknown[]) => {
      const doc = method === 'parse' ? real(...args) : args[0]
      if (doc && typeof doc === 'object' && 'providers' in doc) busy(30)
      return method === 'parse' ? doc : real(...args)
    }) as never)
    return () => spy.mockRestore()
  }

  async function withLedgerFile(run: (file: string) => Promise<void>): Promise<void> {
    const dir = mkRealTmp('ledger-owner-')
    try {
      await run(join(dir, 'own-sessions.json'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  // Two clients, so the label can only come from the provider the ledger was handed.
  for (const provider of ['antigravity', 'copilot']) {
    it(`the boot check of ${provider} is adapter:${provider}.boot-check`, async () => {
      const ledger = createOwnSessionLedger({ ownOnly: () => true })
      ledger.note(provider, ID, '/work/w')
      const t0 = performance.now()
      await ledger.prune(provider, () => {
        busy(30)
        return Promise.resolve(true)
      })
      expect(ownerSince(t0)).toBe(`adapter:${provider}.boot-check`)
    })

    it(`writing what ${provider} added is adapter:${provider}.ledger-save`, async () => {
      await withLedgerFile(async (file) => {
        const ledger = createOwnSessionLedger({ file, ownOnly: () => true })
        const restore = slowLedgerJson('stringify')
        const t0 = performance.now()
        try {
          ledger.note(provider, ID, '/work/w')
          await ledger.flush()
          expect(ownerSince(t0)).toBe(`adapter:${provider}.ledger-save`)
        } finally {
          restore()
        }
      })
    })
  }

  it('reading the file, which holds every client, is ledger:own-sessions.load', async () => {
    await withLedgerFile(async (file) => {
      const entry = { nativeId: ID, cwd: '/work/w', boundAt: 1 }
      await writeFile(file, JSON.stringify({ version: 1, providers: { antigravity: [entry] } }))
      const ledger = createOwnSessionLedger({ file, ownOnly: () => true })
      const restore = slowLedgerJson('parse')
      const t0 = performance.now()
      try {
        await ledger.load()
        expect(ledger.ids('antigravity').size).toBe(1)
        expect(ownerSince(t0)).toBe('ledger:own-sessions.load')
      } finally {
        restore()
      }
    })
  })
})
