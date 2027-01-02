/**
 * The Codex adapter against a scripted app-server, for the approval and `/new` tests (T545 F5).
 * The test file mocks `electron`; nothing is spawned.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createCodexAdapter, type CodexAdapterDeps } from '../../src/main/providers/codex/adapter'
import type { CodexProbeDeps } from '../../src/main/providers/codex/probe'
import type {
  AdapterContext,
  AdapterEvent,
  AgentAdapter,
  LaunchRequest
} from '../../src/shared/agent-adapter'
import { FakeCodex, type FakeServer } from '../fakes/codex-server'

const page = (name: string): string =>
  readFileSync(join(__dirname, '../fixtures/codex/0.180.0', name), 'utf8')
const PAGES: Record<string, string> = {
  '--help': page('help.txt'),
  'app-server --help': page('help-app-server.txt'),
  'exec --help': page('help-exec.txt'),
  'resume --help': page('help-resume.txt')
}

export const codexProber = (): CodexProbeDeps => ({
  resolveCommand: async () => '/b/codex',
  stamp: async () => '/b/codex|1|1',
  readVersion: async () => '0.180.0',
  runHelp: async (_bin, args) => PAGES[args.join(' ')] ?? '',
  store: { read: async () => null, write: async () => {} }
})

export const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms))

export type Of<T extends AdapterEvent['type']> = Extract<AdapterEvent, { type: T }>

export interface CodexHarness {
  codex: FakeCodex
  adapter: AgentAdapter
  events: AdapterEvent[]
  logged: string[]
  of<T extends AdapterEvent['type']>(type: T): Of<T>[]
  states(): string[]
}

/** For the tests that are not about trust: every folder is trusted, and nobody is asked. */
export const trustsAll = {
  check: async (): Promise<void> => {},
  clear: () => undefined,
  stop: async () => {}
}

export function fakeCodexAdapter(codex: FakeCodex, over: CodexAdapterDeps = {}): AgentAdapter {
  return createCodexAdapter({
    prober: codexProber(),
    openSocket: codex.openSocket,
    reconnectDelaysMs: [1, 1],
    requestTimeoutMs: 200,
    handoverMs: 20,
    prepareSocketDir: async () => {},
    // The guard hook has its own tests; without its script a thread is opened with no hook.
    prepareGuardScript: () => Promise.reject(new Error('no guard hook in this test')),
    trust: trustsAll,
    ...over
  })
}

export async function codexHarness(
  over: CodexAdapterDeps = {},
  server: ConstructorParameters<typeof FakeCodex>[0] = {},
  host: Partial<AdapterContext> = {}
): Promise<CodexHarness> {
  const codex = new FakeCodex(server)
  const events: AdapterEvent[] = []
  const logged: string[] = []
  const line = (m: string): void => void logged.push(m)
  const adapter = fakeCodexAdapter(codex, over)
  await adapter.start({
    emit: (e) => events.push(e),
    dataDir: '/ud',
    log: { info: line, warn: line, error: line },
    runFile: async () => ({ stdout: '', stderr: '' }),
    servers: codex.servers,
    ...host
  })
  const of = <T extends AdapterEvent['type']>(type: T): Of<T>[] =>
    events.filter((e): e is Of<T> => e.type === type)
  return {
    codex,
    adapter,
    events,
    logged,
    of,
    states: () => of('state.changed').map((e) => e.state)
  }
}

/** An id as Codex makes them, UUIDv7: its first 48 bits are the moment, in ms. `n` tells two apart. */
export const codexId = (ms: number, n = 1): string => {
  const t = ms.toString(16).padStart(12, '0')
  return `${t.slice(0, 8)}-${t.slice(8)}-7000-8000-${n.toString(16).padStart(12, '0')}`
}

export const launchReq = (
  row: string,
  cwd: string,
  over: Partial<LaunchRequest> = {}
): LaunchRequest => ({ harnuSessionId: row, cwd, posture: 'ask', ...over })

/** What the server tells and asks, in Codex 0.180.0's shapes. */
export function script(server: FakeServer) {
  return {
    status: (threadId: string, type: string, activeFlags: string[] = []): void =>
      server.notify('thread/status/changed', {
        threadId,
        status: type === 'active' ? { type, activeFlags } : { type }
      }),
    startTurn: (threadId: string, id: string): void => {
      server.notify('thread/status/changed', {
        threadId,
        status: { type: 'active', activeFlags: [] }
      })
      server.notify('turn/started', { threadId, turn: { id, status: 'inProgress' } })
    },
    endTurn: (threadId: string, id: string, status = 'completed'): void => {
      server.notify('thread/status/changed', { threadId, status: { type: 'idle' } })
      server.notify('turn/completed', { threadId, turn: { id, status } })
    },
    askCommand: (id: number, threadId: string, over: Record<string, unknown> = {}): void =>
      server.ask(id, 'item/commandExecution/requestApproval', {
        kind: 'command',
        threadId,
        turnId: 't1',
        itemId: 'call_1',
        startedAtMs: 1,
        environmentId: 'local',
        reason: null,
        command: 'touch a.txt',
        cwd: '/work/example-web',
        ...over
      }),
    resolved: (requestId: number, threadId: string): void =>
      server.notify('serverRequest/resolved', { requestId, threadId }),
    tokens: (threadId: string, total: number): void =>
      server.notify('thread/tokenUsage/updated', {
        threadId,
        turnId: 'any',
        tokenUsage: { total: { totalTokens: total }, last: { totalTokens: 1 } }
      }),
    /** What `/new`, `/clear` and `/fork` tell every client. */
    threadStarted: (id: string, over: Record<string, unknown> = {}): void =>
      server.notify('thread/started', {
        thread: {
          id,
          status: { type: 'idle' },
          threadSource: 'user',
          ephemeral: false,
          parentThreadId: null,
          forkedFromId: null,
          name: null,
          ...over
        }
      }),
    /** What `/resume` tells of the thread it opened: a snapshot of its goal. */
    opened: (threadId: string): void => server.notify('thread/goal/cleared', { threadId }),
    /** Harnu's answers to what the server asked, as `[request id, result]`. */
    answers: (): Array<[unknown, unknown]> =>
      server.frames.flatMap((f) =>
        f.method === undefined ? [[f.id, (f as { result?: unknown }).result]] : []
      ) as Array<[unknown, unknown]>
  }
}
