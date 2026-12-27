/**
 * The test server a server-shaped client runs (T545 F3), as a script on disk.
 *
 * `node server.cjs <socket>` first starts a grandchild that ignores SIGTERM and holds none of the
 * server's pipes, writes the grandchild's pid to `<socket>.grandchild`, and only then listens. The trap
 * matters: every stop sends SIGTERM to the group first, so a grandchild that died of it would hide a
 * missing SIGKILL. SIGUSR2 makes the server exit on its own, leaving the grandchild behind.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SERVER_SOURCE = `
const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const net = require('node:net')
const sock = process.argv[2]
process.on('SIGUSR2', () => process.exit(0))
const child = spawn('sh', ['-c', "trap '' TERM; echo ready; exec sleep 30 </dev/null >/dev/null 2>&1"], {
  stdio: ['ignore', 'pipe', 'ignore']
})
child.stdout.once('data', () => {
  writeFileSync(sock + '.grandchild', String(child.pid))
  net.createServer((c) => c.on('error', () => {})).listen(sock)
})
setInterval(() => {}, 1000)
`

/** Write the server script into `dir` and return its path. */
export function writeServerScript(dir: string): string {
  const file = join(dir, 'server.cjs')
  writeFileSync(file, SERVER_SOURCE)
  return file
}

/** The pid of the grandchild the server on `sock` started. */
export const grandchildPid = (sock: string): number =>
  Number(readFileSync(`${sock}.grandchild`, 'utf8'))
