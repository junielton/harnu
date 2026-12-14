/**
 * T545 D7 (perf follow-up to #563): the worker thread that parses message-tool sessions' output, so
 * the main thread never does (performance contract P1). Started by `pty.ts` through `session-screens.ts`,
 * built by electron-vite as its own main entry. All the logic is in `session-screen-host.ts`.
 */
import { isMainThread, parentPort } from 'node:worker_threads'
import { createScreenHost, type ToScreenHost } from './session-screen-host'

if (!isMainThread && parentPort) {
  const port = parentPort
  const host = createScreenHost((msg) => port.postMessage(msg))
  port.on('message', (msg: ToScreenHost) => host.receive(msg))
}
