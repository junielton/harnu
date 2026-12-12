/**
 * T545 D7 (perf follow-up to #563): the screen models of message-tool sessions, kept in a worker thread.
 *
 * Main reads a Copilot session's composer before it types a message notice (see `message-notice-guard.ts`),
 * so it needs a headless terminal fed every byte the session prints. Parsing a busy session's output on the
 * main thread broke the performance contract's P1 (a 5 MB burst kept the loop busy for 92 ms on CI), so the
 * parse runs here, in one worker shared by every such session, and main only posts bytes.
 *
 * This module is the worker's side as plain functions, so it runs in tests without a thread; the worker
 * entry (`session-screen-worker.ts`) only wires it to its port. Messages on one port arrive in order, so
 * a `snap` request is handled after every `write` main posted before it, and the barrier below covers
 * all of them.
 */
import { ScreenModel } from './terminal-screen'
import type { ScreenSnapshot } from '../shared/agent-adapter'

/** Main → worker. `seq` numbers a session's writes, so a snapshot can say which ones it covers. */
export type ToScreenHost =
  | { t: 'open'; id: string; cols: number; rows: number }
  | { t: 'write'; id: string; seq: number; data: string; bytes: number }
  | { t: 'resize'; id: string; cols: number; rows: number }
  | { t: 'close'; id: string }
  | { t: 'snap'; id: string; req: number; seq: number }

/** Worker → main. `parsed` acknowledges one write's bytes, for main's backlog accounting. */
export type FromScreenHost =
  | { t: 'parsed'; id: string; bytes: number }
  | {
      t: 'snap'
      id: string
      req: number
      seq: number
      stale: boolean
      snapshot: ScreenSnapshot | null
    }

export const HOST_BARRIER_MS = 1500

export interface ScreenHost {
  receive(msg: ToScreenHost): void
  /** Open sessions, for tests. */
  size(): number
}

export function createScreenHost(
  post: (msg: FromScreenHost) => void,
  make: (cols: number, rows: number) => ScreenModel = (cols, rows) =>
    // A session's model never answers the client's queries: the renderer's xterm does.
    new ScreenModel({ cols, rows, onReply: () => {}, onBacklog: () => {} })
): ScreenHost {
  const models = new Map<string, ScreenModel>()

  return {
    receive(msg) {
      switch (msg.t) {
        case 'open':
          models.get(msg.id)?.dispose()
          models.set(msg.id, make(msg.cols, msg.rows))
          return
        case 'write': {
          const model = models.get(msg.id)
          if (!model) return void post({ t: 'parsed', id: msg.id, bytes: msg.bytes })
          model.write(msg.data, false)
          // The barrier resolves once every byte fed so far is parsed, this write's included.
          void model.barrier(60_000).then(() => post({ t: 'parsed', id: msg.id, bytes: msg.bytes }))
          return
        }
        case 'resize':
          models.get(msg.id)?.resize(msg.cols, msg.rows)
          return
        case 'close':
          models.get(msg.id)?.dispose()
          models.delete(msg.id)
          return
        case 'snap': {
          const model = models.get(msg.id)
          if (!model) {
            post({ t: 'snap', id: msg.id, req: msg.req, seq: msg.seq, stale: true, snapshot: null })
            return
          }
          void model.barrier(HOST_BARRIER_MS).then((stale) =>
            post({
              t: 'snap',
              id: msg.id,
              req: msg.req,
              seq: msg.seq,
              stale,
              snapshot: model.snapshotNow()
            })
          )
          return
        }
      }
    },
    size: () => models.size
  }
}
