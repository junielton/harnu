/**
 * The Claude sessions a process is running right now, from the CLI's own registry
 * (`~/.claude/sessions/<pid>.json`; memory chapter 6, S-5). A wrong "not running" would quote a live
 * conversation to another session, so every doubt reads as running, and a registry that cannot be
 * read as "cannot tell" (null).
 */
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

interface Entry {
  sessionId?: unknown
  /** When the process started, in the unit of this system; tells a reused pid apart. */
  procStart?: unknown
  /** The machine and PID namespace the pid belongs to. */
  pidDomain?: unknown
}

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code

function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return codeOf(err) !== 'ESRCH'
  }
}

/** This machine and PID namespace as the CLI writes it in `pidDomain`; Linux only. */
async function ownDomain(): Promise<string | undefined> {
  try {
    const machine = (await fs.readFile('/etc/machine-id', 'utf8')).trim()
    return `linux:${machine}:${await fs.readlink('/proc/self/ns/pid')}`
  } catch {
    return undefined
  }
}

/** Is the process that wrote `entry` under `pid` still running? */
async function isRunning(pid: number, entry: Entry, domain: string | undefined): Promise<boolean> {
  const linux = process.platform === 'linux'
  // Written on another machine or in a container: its pid means nothing here.
  const theirs = typeof entry.pidDomain === 'string' ? entry.pidDomain : ''
  if (theirs && (linux ? theirs !== domain : theirs.startsWith('linux:'))) return true
  if (!pidExists(pid)) return false
  if (!linux) return true
  const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => undefined)
  if (!stat) return true
  // State is field 3 and the start time field 22; the name before them may hold spaces.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  if (fields[0] === 'Z' || fields[0] === 'X') return false
  return typeof entry.procStart !== 'string' || entry.procStart === fields[19]
}

export async function listLiveClaudeSessions(): Promise<Set<string> | null> {
  const dir = join(homedir(), '.claude', 'sessions')
  let names: string[]
  try {
    names = await fs.readdir(dir)
  } catch {
    return null
  }
  const domain = await ownDomain()
  const live = new Set<string>()
  for (const name of names) {
    const pid = Number(/^(\d+)\.json$/.exec(name)?.[1])
    if (!pid) continue
    let entry: Entry | null = null
    try {
      entry = JSON.parse(await fs.readFile(join(dir, name), 'utf8')) as Entry | null
    } catch (err) {
      if (codeOf(err) === 'ENOENT') continue
    }
    const id = entry?.sessionId
    if (typeof id !== 'string' || !id) {
      // Half written or unreadable: while its process runs, whose it is cannot be told.
      if (pidExists(pid)) return null
    } else if (await isRunning(pid, entry!, domain)) live.add(id)
  }
  return live
}
