/**
 * Codex servers an earlier Harnu left running (T545 F5, review of #759). Harnu stops every server when it
 * quits. When it is killed or crashes nothing can: the process that started them dies in the same instant,
 * without running any code, and they lead their own process groups. The next start stops them.
 *
 * A server is known by its command line, which names a socket in Harnu's own data folder. Only one instance
 * of Harnu runs on a data folder, so no other can be using it, and a Codex the operator started, their
 * daemon included, listens somewhere else.
 *
 * Only for a process that has started no server yet: the sockets are read at once, before the first of its
 * own can be among them.
 */
import { readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AdapterLogger } from '../../../shared/agent-adapter'
import { runFile } from '../../spawn-runner'
import { codexListenArgs, codexSocketDir } from './server-spec'

const SOCKET = /^[0-9a-f]{8}\.sock$/
const KILL_GRACE_MS = 3000

export interface LeftServersDeps {
  /** Every process, one line each: its pid, its process group and its whole command line. */
  processes?: () => Promise<string>
  killGroup?: (pgid: number, signal: NodeJS.Signals) => void
  graceMs?: number
}

const listProcesses = async (): Promise<string> =>
  String(
    (
      await runFile('ps', ['-A', '-ww', '-o', 'pid=,pgid=,command='], {
        timeout: 10_000,
        maxBuffer: 32 << 20
      })
    ).stdout
  )

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal)
  } catch {
    /* it ended on its own */
  }
}

/** The process groups of the servers that listen on one of `sockets`. */
export function groupsListeningOn(ps: string, sockets: readonly string[]): number[] {
  const endings = sockets.map((path) => ` ${codexListenArgs(path).join(' ')}`)
  const groups = new Set<number>()
  for (const line of ps.split('\n')) {
    const [, pgid, command] = /^\s*\d+\s+(\d+)\s+(.*?)\s*$/.exec(line) ?? []
    if (command && Number(pgid) > 1 && endings.some((end) => command.endsWith(end))) {
      groups.add(Number(pgid))
    }
  }
  return [...groups]
}

export async function stopLeftServers(
  dataDir: string,
  log: AdapterLogger,
  deps: LeftServersDeps = {}
): Promise<void> {
  const dir = codexSocketDir(dataDir)
  let sockets: string[]
  try {
    sockets = readdirSync(dir)
      .filter((name) => SOCKET.test(name))
      .map((name) => join(dir, name))
  } catch {
    return // no session ran here yet
  }
  if (sockets.length === 0) return
  const processes = deps.processes ?? listProcesses
  const kill = deps.killGroup ?? signalGroup
  try {
    const left = groupsListeningOn(await processes(), sockets)
    if (left.length > 0) {
      log.warn(`[codex] stopping ${left.length} server(s) an earlier Harnu left running`)
      for (const pgid of left) kill(pgid, 'SIGTERM')
      await new Promise((resolve) => setTimeout(resolve, deps.graceMs ?? KILL_GRACE_MS))
      // Asked again: an id can belong to something else by now.
      for (const pgid of groupsListeningOn(await processes(), sockets)) kill(pgid, 'SIGKILL')
    }
    await Promise.all(sockets.map((path) => rm(path, { force: true })))
  } catch (err) {
    // The sockets stay, so the next start looks again.
    const code = (err as NodeJS.ErrnoException).code ?? (err as Error).name
    log.warn(`[codex] could not look for servers an earlier Harnu left running (${code})`)
  }
}
