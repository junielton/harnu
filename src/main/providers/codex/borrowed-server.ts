/**
 * A Codex app-server for one question (T545 F5): no session runs on it, and it is let go of as soon as
 * the question is answered, fails, or Harnu shuts down.
 */
import { randomUUID } from 'node:crypto'
import type { AdapterContext, ServerSpec } from '../../../shared/agent-adapter'
import type { CodexAsk } from './listing'
import { codexHandshake, createCodexRpcClient, type CodexRpcClient } from './rpc-client'
import type { CodexSessionDeps } from './session'
import { codexServerKey, codexServerSpec, codexSocketDir, codexSocketPath } from './server-spec'

const HOLDER = 'listing'
const KEY = codexServerKey(HOLDER)

export interface LoanDeps extends Pick<
  CodexSessionDeps,
  'openSocket' | 'requestTimeoutMs' | 'reconnectDelaysMs'
> {
  host(): AdapterContext | null
  prepareSocketDir(dir: string): Promise<void>
  clientVersion(): string
}

export interface BorrowDeps extends LoanDeps {
  bin(): Promise<string>
}

export interface Loan<T> {
  answer: Promise<T>
  /** Resolves when the server is gone, seconds after the answer. Never rejects. */
  gone: Promise<void>
}

export interface LoanRequest {
  host: AdapterContext
  holder: string
  /** What to run, listening on this socket. Its key is this question's alone. */
  spec(socketPath: string): ServerSpec
  /** Ends the question. */
  signal: AbortSignal
}

/** Start a server, put `use` to it, and let go of it, whatever happens. */
export type ServerLoan = <T>(o: LoanRequest, use: (ask: CodexAsk) => Promise<T>) => Loan<T>

export interface BorrowedServer {
  borrow<T>(use: (ask: CodexAsk) => Promise<T>): Promise<T>
  /** End a question that runs. Resolves when its server is gone. */
  stop(): Promise<void>
}

const NOT_RUNNING = 'Codex CLI can be asked only while Harnu runs.'

export function createServerLoan(deps: LoanDeps): ServerLoan {
  return <T>(o: LoanRequest, use: (ask: CodexAsk) => Promise<T>): Loan<T> => {
    const { host, holder, signal } = o
    let taken: { key: string } | undefined
    let client: CodexRpcClient | undefined
    const alive = (): void => {
      if (deps.host() !== host || signal.aborted) throw new Error(NOT_RUNNING)
    }
    const end = (): void => client?.close()
    async function run(): Promise<T> {
      alive()
      const { servers, log, dataDir } = host
      if (!servers) throw new Error(NOT_RUNNING)
      await deps.prepareSocketDir(codexSocketDir(dataDir))
      const socketPath = codexSocketPath(dataDir, randomUUID())
      const spec = o.spec(socketPath)
      alive()
      await servers.acquire(spec, holder)
      taken = spec
      alive()
      client = createCodexRpcClient({
        socketPath,
        ...(deps.openSocket ? { openSocket: deps.openSocket } : {}),
        ...(deps.requestTimeoutMs !== undefined ? { requestTimeoutMs: deps.requestTimeoutMs } : {}),
        ...(deps.reconnectDelaysMs ? { reconnectDelaysMs: deps.reconnectDelaysMs } : {}),
        log,
        handshake: codexHandshake(deps.clientVersion()),
        onNotification: () => {},
        onServerRequest: () => {} // no turn runs here, and nothing is ever answered
      })
      signal.addEventListener('abort', end)
      await client.connect()
      return await use(client.request)
    }
    const answer = run()
    const gone = answer
      .then(
        () => {},
        () => {}
      )
      .then(async () => {
        signal.removeEventListener('abort', end)
        end()
        if (taken) await host.servers?.release(taken.key, holder)
      })
      .catch(() => {})
    return { answer, gone }
  }
}

/** The server the listing asks when no session runs. One at a time. */
export function createBorrowedServer(deps: BorrowDeps): BorrowedServer {
  const lend = createServerLoan(deps)
  let turn: Promise<unknown> = Promise.resolve()
  let current: AbortController | undefined

  async function run<T>(host: AdapterContext, use: (ask: CodexAsk) => Promise<T>): Promise<T> {
    if (deps.host() !== host) throw new Error(NOT_RUNNING)
    const bin = await deps.bin()
    current = new AbortController()
    const spec = (socketPath: string): ServerSpec =>
      codexServerSpec({ bin, key: KEY, cwd: codexSocketDir(host.dataDir), socketPath })
    const loan = lend({ host, holder: HOLDER, spec, signal: current.signal }, use)
    await loan.gone
    return loan.answer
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
      current?.abort()
      await turn
    }
  }
}
