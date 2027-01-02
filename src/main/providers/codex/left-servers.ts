/**
 * Codex servers an earlier Harnu left running (T545 F5, review of #759). Harnu stops every server when it
 * quits. When it is killed or crashes nothing can: the process that started them dies in the same instant,
 * without running any code, and they lead their own process groups. The next start stops them.
 *
 * Harnu writes down each server it starts, beside its socket: the process id and when that process started.
 * Together they name one process for good, so nothing is judged by its command line, which any program can
 * have and `ps` may print differently. What is not written down is left running, and so is its socket.
 *
 * What it does not reach: a server whose note a crash cut off, a command of a server that itself ended
 * after the crash, and, as when Harnu quits, a command that left the server's group.
 *
 * The sweep is only for a process that has started no server yet: the files are listed at once, before the
 * first of its own can be among them.
 */
import { readdirSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { join } from 'node:path'
import type { AdapterLogger, ServerPort } from '../../../shared/agent-adapter'
import { runFile } from '../../spawn-runner'
import { codexSocketDir } from './server-spec'

const SOCKET_OR_NOTE = /^([0-9a-f]{8}\.sock)(?:\.json)?$/
const KILL_GRACE_MS = 3000
/** What a killed group needs to be gone. */
const SETTLE_MS = 100
/** On Linux `ps` works the start time out from the clock, and can be off by one second. */
const SAME_START_MS = 1000

/** One server, as Harnu wrote it down. */
interface Note {
  pid: number
  /** Epoch ms, to the second. */
  started: number
}
interface Process extends Note {
  pgid: number
}

export interface LeftServersDeps {
  /** Every process, one line each: its pid, its process group and when it started (UTC, C locale). */
  processes?: () => Promise<string>
  killGroup?: (pgid: number, signal: NodeJS.Signals) => void
  graceMs?: number
}

const ps = async (which: string[]): Promise<string> =>
  String(
    (
      await runFile('ps', [...which, '-o', 'pid=,pgid=,lstart='], {
        timeout: 10_000,
        maxBuffer: 32 << 20,
        env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }
      })
    ).stdout
  )

function parse(table: string): Map<number, Process> {
  const found = new Map<number, Process>()
  for (const line of table.split('\n')) {
    const [, pid, pgid, at] = /^\s*(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line) ?? []
    const started = at === undefined ? NaN : Date.parse(`${at} UTC`)
    if (Number.isFinite(started)) {
      found.set(Number(pid), { pid: Number(pid), pgid: Number(pgid), started })
    }
  }
  return found
}

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal)
  } catch {
    /* it ended on its own */
  }
}

const noteOf = (socketPath: string): string => `${socketPath}.json`
const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? (err as Error).name
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** `servers`, with each one it starts written down until it has stopped. */
export function recordServers(servers: ServerPort, log: AdapterLogger): ServerPort {
  const notes = new Map<string, string>()
  async function write(file: string, pid: number): Promise<void> {
    try {
      const started = parse(await ps(['-p', String(pid)])).get(pid)?.started
      if (started === undefined) return // it ended already
      const note: Note = { pid, started }
      await writeFile(file, JSON.stringify(note), { mode: 0o600 })
    } catch (err) {
      log.warn(`[codex] a server is not written down, so a crash would leave it (${codeOf(err)})`)
    }
  }
  return {
    acquire: (spec, holder) =>
      servers.acquire(
        {
          ...spec,
          onSpawned: (pid) => {
            const file = noteOf(spec.socketPath)
            notes.set(spec.key, file)
            void write(file, pid)
          }
        },
        holder
      ),
    async release(key, holder) {
      const outcome = await servers.release(key, holder)
      const file = notes.get(key)
      if (outcome !== 'kept' && file !== undefined) {
        notes.delete(key)
        await rm(file, { force: true }).catch(() => {})
      }
      return outcome
    },
    onExit: (listener) => servers.onExit(listener),
    servers: () => servers.servers()
  }
}

async function readNote(socketPath: string): Promise<Note | undefined> {
  try {
    const note = JSON.parse(await readFile(noteOf(socketPath), 'utf8')) as Partial<Note> | null
    const { pid, started } = note ?? {}
    if (!Number.isSafeInteger(pid) || pid! <= 1 || !Number.isFinite(started)) return undefined
    return { pid: pid!, started: started! }
  } catch {
    return undefined
  }
}

/** False only when it is certain: a socket that cannot be asked may have a server. */
const mayBeListenedOn = (socketPath: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ path: socketPath })
    const done = (listened: boolean): void => {
      socket.destroy()
      resolve(listened)
    }
    socket.once('connect', () => done(true))
    socket.once('error', (err: NodeJS.ErrnoException) =>
      done(!['ECONNREFUSED', 'ENOENT', 'ENOTSOCK'].includes(err.code ?? ''))
    )
  })

export async function stopLeftServers(
  dataDir: string,
  log: AdapterLogger,
  deps: LeftServersDeps = {}
): Promise<void> {
  const dir = codexSocketDir(dataDir)
  let sockets: string[]
  try {
    const names = readdirSync(dir).flatMap((name) => SOCKET_OR_NOTE.exec(name)?.[1] ?? [])
    sockets = [...new Set(names)].map((name) => join(dir, name))
  } catch {
    return // no session ran here yet
  }
  if (sockets.length === 0) return
  const look = async (): Promise<Map<number, Process>> =>
    parse(await (deps.processes ?? (() => ps(['-A'])))())
  const kill = deps.killGroup ?? signalGroup
  const isStill = (then: Note, now: Process | undefined, pgid: number): boolean =>
    now?.pgid === pgid && Math.abs(now.started - then.started) <= SAME_START_MS
  try {
    const notes = (await Promise.all(sockets.map(readNote))).filter((n) => n !== undefined)
    const before = await look()
    // A server leads its own group, so its group has its id.
    const left = notes.filter((n) => isStill(n, before.get(n.pid), n.pid)).map((n) => n.pid)
    if (left.length > 0) {
      log.warn(`[codex] stopping ${left.length} server(s) an earlier Harnu left running`)
      for (const pgid of left) kill(pgid, 'SIGTERM')
      await wait(deps.graceMs ?? KILL_GRACE_MS)
      // Asked again: the group is the server's only while something that was in it still is. An empty
      // group's id can belong to something else by now.
      const after = await look()
      const members = [...before.values()]
      const stubborn = left.filter((pgid) =>
        members.some((p) => p.pgid === pgid && isStill(p, after.get(p.pid), pgid))
      )
      for (const pgid of stubborn) kill(pgid, 'SIGKILL')
      if (stubborn.length > 0) await wait(SETTLE_MS)
    }
    const listened = await Promise.all(sockets.map(mayBeListenedOn))
    const gone = sockets.filter((_, i) => !listened[i])
    await Promise.all(gone.flatMap((s) => [s, noteOf(s)]).map((f) => rm(f, { force: true })))
    if (gone.length < sockets.length) {
      log.warn(
        `[codex] left ${sockets.length - gone.length} server(s) running that Harnu cannot say it started`
      )
    }
  } catch (err) {
    // The files stay, so the next start looks again.
    log.warn(`[codex] could not look for servers an earlier Harnu left running (${codeOf(err)})`)
  }
}
