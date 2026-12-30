/**
 * A Codex app-server for one question (T545 F5): no session runs on it, and it is let go of as soon as
 * the question is answered, fails, or Harnu shuts down. One at a time.
 */
import { randomUUID } from 'node:crypto'
import type { AdapterContext } from '../../../shared/agent-adapter'
import type { CodexAsk } from './listing'
import { codexHandshake, createCodexRpcClient, type CodexRpcClient } from './rpc-client'
import type { CodexSessionDeps } from './session'
import { codexServerKey, codexServerSpec, codexSocketDir, codexSocketPath } from './server-spec'

const HOLDER = 'listing'
const KEY = codexServerKey(HOLDER)

export interface BorrowDeps extends Pick<
  CodexSessionDeps,
  'openSocket' | 'requestTimeoutMs' | 'reconnectDelaysMs'
> {
  host(): AdapterContext | null
  bin(): Promise<string>
  prepareSocketDir(dir: string): Promise<void>
  clientVersion(): string
}

export interface BorrowedServer {
  borrow<T>(use: (ask: CodexAsk) => Promise<T>): Promise<T>
  /** End a question that runs. Resolves when its server is gone. */
  stop(): Promise<void>
}

const NOT_RUNNING = 'Codex CLI can be asked only while Harnu runs.'

export function createBorrowedServer(deps: BorrowDeps): BorrowedServer {
  let turn: Promise<unknown> = Promise.resolve()
  let current: CodexRpcClient | undefined

  async function run<T>(host: AdapterContext, use: (ask: CodexAsk) => Promise<T>): Promise<T> {
    const alive = (): void => {
      if (deps.host() !== host) throw new Error(NOT_RUNNING)
    }
    alive()
    const { servers, log, dataDir } = host
    if (!servers) throw new Error(NOT_RUNNING)
    const bin = await deps.bin()
    const cwd = codexSocketDir(dataDir)
    await deps.prepareSocketDir(cwd)
    const socketPath = codexSocketPath(dataDir, randomUUID())
    alive()
    await servers.acquire(codexServerSpec({ bin, key: KEY, cwd, socketPath }), HOLDER)
    let client: CodexRpcClient | undefined
    try {
      alive()
      client = current = createCodexRpcClient({
        socketPath,
        ...(deps.openSocket ? { openSocket: deps.openSocket } : {}),
        ...(deps.requestTimeoutMs !== undefined ? { requestTimeoutMs: deps.requestTimeoutMs } : {}),
        ...(deps.reconnectDelaysMs ? { reconnectDelaysMs: deps.reconnectDelaysMs } : {}),
        log,
        handshake: codexHandshake(deps.clientVersion()),
        onNotification: () => {},
        onServerRequest: () => {} // no thread runs here, and nothing is ever answered
      })
      await client.connect()
      return await use(client.request)
    } finally {
      client?.close()
      current = undefined
      await servers.release(KEY, HOLDER)
    }
  }

  return {
    borrow(use) {
      const host = deps.host()
      if (!host) return Promise.reject(new Error(NOT_RUNNING))
      const mine = turn.then(() => run(host, use))
      turn = mine.catch(() => {})
      return mine
    },
    async stop() {
      current?.close()
      await turn
    }
  }
}
