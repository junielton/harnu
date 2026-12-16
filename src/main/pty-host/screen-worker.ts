/**
 * The thread that holds the PTY host's screen models (spec 2026-12-09 typing path, S-5a2). Its own
 * entry of the main build: the host starts it with `new Worker` (`entry.ts`).
 *
 * It only parses and serializes. The output, the replies it works out and every process stay with
 * the host thread, so a parse here delays no key and no echo.
 */
import { parentPort } from 'node:worker_threads'
import { serveScreenModels } from './screen-model'

const port = parentPort!
const serve = serveScreenModels((message) => port.postMessage(message))
port.on('message', serve)
port.postMessage({ type: 'ready' })
