/**
 * What the PTY host says to the thread that holds its screen models, and what it hears back (spec
 * 2026-12-09 typing path, S-5a2). Every message travels in order over the worker's own port.
 *
 * A model is named by a number that is never used twice, so nothing said about a model that was
 * released can be taken for the one that holds its PTY id now.
 */
import type { TerminalLooks } from './protocol'

export type ToScreen =
  | { type: 'create'; model: number; cols: number; rows: number; looks?: TerminalLooks }
  /** `n` comes back with `parsed`: which chunk of the model was parsed. */
  | { type: 'write'; model: number; n: number; data: string }
  | { type: 'resize'; model: number; cols: number; rows: number }
  | { type: 'theme'; model: number; looks: TerminalLooks }
  | { type: 'snapshot'; model: number; request: number }
  | { type: 'dispose'; model: number }

export type FromScreen =
  | { type: 'ready' }
  /** A chunk is parsed. `replies` answer the queries in it, in order; usually there are none. */
  | { type: 'parsed'; model: number; n: number; replies: string[] }
  /** The state once everything sent before the request was parsed; `data` null if it failed. */
  | {
      type: 'snapshot'
      model: number
      request: number
      data: string | null
      cols: number
      rows: number
    }

/** The part of a `worker_threads` Worker the host uses. */
export interface ScreenWorker {
  postMessage(message: ToScreen): void
  on(event: 'message', listener: (message: FromScreen) => void): unknown
  on(event: 'error', listener: (error: unknown) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  terminate(): unknown
}

/** How the host starts a model worker. */
export interface ScreenWorkerSource {
  /** The script it runs, said to main so the log names it. */
  path: string
  start(): ScreenWorker
}
