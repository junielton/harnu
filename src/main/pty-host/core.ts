/**
 * The PTY host core (spec 2026-12-09 typing path, S-3): every node-pty instance in Harnu is held
 * here, with the output coalescing in front of it (`../pty-flush.ts`). It takes requests and
 * reports output and exits as messages (`protocol.ts`), so it does not care whether it runs inline
 * in main (S-3a) or in the PTY host process (S-3b). No electron here.
 *
 * A PTY's stream (pending output and byte offsets) belongs to its id and lasts from the first spawn
 * until main sends `release`, so a respawn under the same id continues the offsets. Each process is
 * an incarnation of that id.
 *
 * Main acknowledges the output it has applied (`copyAck`). Past {@link COPY_PAUSE_BYTES} not
 * acknowledged the process is paused, so a main that stops reading cannot grow the queue between
 * them without limit. A keystroke window still lets the echo of a key through, up to
 * {@link COPY_HARD_BYTES}.
 */
import { execFile, execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { spawn, type IPty } from 'node-pty'
import { createPtyFlusher, KEY_WINDOW_MS } from '../pty-flush'
import {
  versionError,
  versioned,
  type DeliverySet,
  type HostDataPort,
  type HostPort,
  type HostToMain,
  type HostToWindow,
  type MainToHost,
  type QuitEntry,
  type Versioned,
  type WindowToHost
} from './protocol'
import { createScreenHost } from './screen-host'
import type { ScreenWorkerSource } from './screen-protocol'

/** Unacknowledged output copy that pauses a process. */
export const COPY_PAUSE_BYTES = 8 * 1024 * 1024
/** Unacknowledged output copy a keystroke window may not resume past. */
export const COPY_HARD_BYTES = 9 * 1024 * 1024
/** How long an escalating kill waits between the hang-up and SIGKILL. */
export const KILL_ESCALATE_MS = 500

interface Incarnation {
  id: string
  incarnation: number
  proc: IPty
  startedAt: number
  exited: boolean
  /** The stream was released while the process still ran; its exit forgets what is left. */
  released: boolean
  /**
   * The reasons to hold the process, with the link's own pause. It runs while none holds it, and a
   * keystroke window lifts the renderer's, the link's and the host model's.
   */
  heldByRenderer: boolean
  heldByMainModel: boolean
  heldByCopy: boolean
  paused: boolean
  /** Whether the process has printed anything yet. */
  printed: boolean
  /** Writes the window sent on its port, each told to main in a note. */
  portWrites: number
  /** Windows: resize marks waiting for the first output. */
  deferredMarks: { cols: number; rows: number }[]
}

/** The one data port the host holds, to the window's current document (S-4a). */
interface Link {
  link: number
  port: HostDataPort
  /** The port's `hello` was answered. */
  welcomed: boolean
  /** The cutover was read: output goes to the port from here, as well as to main's copy. */
  routing: boolean
  /** The renderer's pause, per PTY id. It lives and dies with the link. */
  paused: Set<string>
}

interface Stream {
  /** The `seq` of the last data sent, and the last one main acknowledged. */
  sent: number
  acked: number
}

/* ---- The quit cleanup: every process of a PTY's terminal session --------------------------------- */

/** How long the sweep waits for the hang-up to be obeyed before it kills what is left. */
export const HANGUP_TO_KILL_MS = 500
/** How often it looks at who is still there while it waits. */
const SWEEP_POLL_MS = 50
/** The longest Windows' `taskkill` of every PTY is waited for. */
export const WINDOWS_TASKKILL_MS = 1_000

/** One process of the table. `session` is the Linux session id; `tty` names a PTY on macOS. */
export interface ProcEntry {
  pid: number
  session: number
  tty: string
  /** Whatever the platform calls the start of the process: equal across reads, unique per pid. */
  start: string
  zombie: boolean
}

export interface ProcessTable {
  list(): ProcEntry[]
  /** The start of each of `pids` that exists. */
  startTimes(pids: readonly number[]): Map<number, string>
}

/** A shell whose terminal session the sweep ends. `start`, when known, guards against a reused pid. */
export interface SweepTarget {
  pid: number
  start?: string
}

export interface SweeperDeps {
  platform: NodeJS.Platform
  table: ProcessTable
  /** Sends a signal; never throws. */
  signal(pid: number, signal: 'SIGHUP' | 'SIGKILL'): void
  /** Windows: ends a process and its tree; never rejects. */
  taskkill?(pid: number): Promise<void>
  wait(ms: number): Promise<void>
}

export interface SessionSweeper {
  /**
   * Hangs up every process of each target's session, and kills what is still there
   * {@link HANGUP_TO_KILL_MS} later. Never rejects.
   */
  sweep(targets: readonly SweepTarget[]): Promise<void>
  startTimes(pids: readonly number[]): Map<number, string>
}

/**
 * The session sweep of a quit (spec S-3b-2, AC-8). The session swept is the shell's own pid: a
 * shell that has not called `setsid` yet still shows the host's session, so it is signalled by its
 * pid alone and looked for again at the kill pass. A target whose pid now names a process of
 * another start is skipped whole. On macOS a PTY is its controlling tty (a process that gave it up
 * is not found, the limit the operator accepted); on Windows it is `taskkill` on the tree.
 */
export function createSessionSweeper(deps: SweeperDeps): SessionSweeper {
  const { platform, table, signal, wait } = deps
  const safeList = (): ProcEntry[] => {
    try {
      return table.list()
    } catch {
      return []
    }
  }
  const signalable = (pid: number): boolean => pid > 1 && pid !== process.pid

  /** pid → start of every process that is in a target's session now. */
  function members(
    targets: readonly SweepTarget[],
    list: readonly ProcEntry[],
    ttys: Map<number, string>
  ): Map<number, string> {
    const byPid = new Map(list.map((entry) => [entry.pid, entry]))
    const out = new Map<number, string>()
    for (const target of targets) {
      const self = byPid.get(target.pid)
      if (self && target.start !== undefined && self.start !== target.start) continue
      if (platform === 'linux') {
        for (const entry of list) {
          if (entry.session === target.pid && !entry.zombie) out.set(entry.pid, entry.start)
        }
      } else {
        if (self && self.tty !== '??') ttys.set(target.pid, self.tty)
        const tty = ttys.get(target.pid)
        if (tty) {
          for (const entry of list) {
            if (entry.tty === tty && !entry.zombie) out.set(entry.pid, entry.start)
          }
        }
      }
      if (self && !self.zombie) out.set(self.pid, self.start)
    }
    for (const pid of [...out.keys()]) if (!signalable(pid)) out.delete(pid)
    return out
  }

  const stillThere = (found: ReadonlyMap<number, string>, list: readonly ProcEntry[]): boolean => {
    for (const entry of list) {
      if (!entry.zombie && found.get(entry.pid) === entry.start) return true
    }
    return false
  }

  async function windows(targets: readonly SweepTarget[]): Promise<void> {
    const kill = deps.taskkill
    if (!kill) return
    const ended = Promise.all(targets.filter((t) => signalable(t.pid)).map((t) => kill(t.pid)))
    await Promise.race([ended, wait(WINDOWS_TASKKILL_MS)])
  }

  return {
    startTimes: (pids) => {
      try {
        return table.startTimes(pids)
      } catch {
        return new Map()
      }
    },
    async sweep(targets) {
      try {
        if (platform === 'win32') {
          await windows(targets)
          return
        }
        const ttys = new Map<number, string>()
        const first = members(targets, safeList(), ttys)
        for (const pid of first.keys()) signal(pid, 'SIGHUP')
        for (let waited = 0; waited < HANGUP_TO_KILL_MS; waited += SWEEP_POLL_MS) {
          if (!stillThere(first, safeList())) break
          await wait(SWEEP_POLL_MS)
        }
        // Looked for again: a shell that has become a session leader since shows its session now.
        for (const pid of members(targets, safeList(), ttys).keys()) signal(pid, 'SIGKILL')
      } catch (err) {
        console.error('[pty-host] the session sweep failed', err)
      }
    }
  }
}

/** `/proc/<pid>/stat` as a table entry: the session is field 6 and the start field 22. */
function parseStat(pid: number, text: string): ProcEntry | undefined {
  // The command name is in parentheses and may hold spaces and parentheses: the rest starts after the last one.
  const rest = text.slice(text.lastIndexOf(')') + 2).split(' ')
  const session = Number(rest[3])
  const start = rest[19]
  if (!Number.isFinite(session) || start === undefined) return undefined
  return { pid, session, tty: '', start, zombie: rest[0] === 'Z' }
}

function linuxTable(): ProcessTable {
  const read = (pid: number): ProcEntry | undefined => {
    try {
      return parseStat(pid, readFileSync(`/proc/${pid}/stat`, 'utf8'))
    } catch {
      return undefined
    }
  }
  return {
    list: () =>
      readdirSync('/proc')
        .filter((name) => /^\d+$/.test(name))
        .map((name) => read(Number(name)))
        .filter((entry): entry is ProcEntry => entry !== undefined),
    startTimes: (pids) => {
      const out = new Map<number, string>()
      for (const pid of pids) {
        const entry = read(pid)
        if (entry) out.set(pid, entry.start)
      }
      return out
    }
  }
}

/** macOS and the other Unixes with no `/proc`: one `ps` for the whole table. */
function psTable(): ProcessTable {
  const list = (): ProcEntry[] =>
    execFileSync('ps', ['-A', '-o', 'pid=,stat=,tty=,lstart='], { encoding: 'utf8' })
      .split('\n')
      .flatMap((line) => {
        const match = /^\s*(\d+)\s+(\S+)\s+(\S+)\s+(.+?)\s*$/.exec(line)
        if (!match) return []
        const [, pid, stat, tty, start] = match
        return [
          { pid: Number(pid), session: 0, tty: tty!, start: start!, zombie: stat!.startsWith('Z') }
        ]
      })
  return {
    list,
    startTimes: (pids) => {
      const wanted = new Set(pids)
      return new Map(
        list()
          .filter((entry) => wanted.has(entry.pid))
          .map((entry) => [entry.pid, entry.start] as const)
      )
    }
  }
}

/** The sweeper over this machine's own processes and signals. */
export function createSystemSweeper(platform: NodeJS.Platform = process.platform): SessionSweeper {
  const table: ProcessTable =
    platform === 'linux'
      ? linuxTable()
      : platform === 'win32'
        ? { list: () => [], startTimes: () => new Map() }
        : psTable()
  return createSessionSweeper({
    platform,
    table,
    signal: (pid, name) => {
      try {
        process.kill(pid, name)
      } catch {
        // already gone
      }
    },
    taskkill: (pid) =>
      new Promise<void>((resolve) => {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => resolve())
      }),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  })
}

/** What a test run gets unless it brings its own: it must never signal a real process. */
const idleSweeper: SessionSweeper = { sweep: async () => {}, startTimes: () => new Map() }

/** This machine's sweeper, or an idle one in a test run. */
export function createDefaultSweeper(platform: NodeJS.Platform = process.platform): SessionSweeper {
  return process.env.VITEST ? idleSweeper : createSystemSweeper(platform)
}

export interface PtyHostCoreOptions {
  /** `win32` changes when a resize takes effect (see the `resize` request). */
  platform?: NodeJS.Platform
  /** The quit cleanup of a PTY's session. Default: this machine's processes (none in a test run). */
  sweeper?: SessionSweeper
  /** How to start the screen models' worker. Without it the models are in the calling thread. */
  screenWorker?: ScreenWorkerSource
}

export function createPtyHostCore(port: HostPort, options: PtyHostCoreOptions = {}): void {
  const platform = options.platform ?? process.platform
  const sweeper = options.sweeper ?? createDefaultSweeper(platform)
  const incarnations = new Map<number, Incarnation>()
  /** The incarnation each id's output belongs to: the last one spawned under it. */
  const current = new Map<string, Incarnation>()
  const streams = new Map<string, Stream>()
  /** Per id, the timer that puts its holds back when its keystroke window closes. */
  const reholds = new Map<string, ReturnType<typeof setTimeout>>()
  /** Set while an `inject` sends its own bytes, which no process printed. */
  let injecting = false
  let link: Link | undefined

  const post = (message: HostToMain): void => port.postMessage(versioned(message))
  const postWindow = (l: Link, message: HostToWindow): void => {
    try {
      l.port.postMessage(versioned(message))
    } catch {
      // The document went away between the check and the post: its close is on the way.
    }
  }

  /** The screen of each PTY: it lasts with the stream, across a respawn under the same id. */
  const screens = createScreenHost({
    worker: options.screenWorker,
    notice: post,
    holds: (id) => {
      const inc = current.get(id)
      if (inc && !inc.exited) applyHolds(inc)
    }
  })

  const flusher = createPtyFlusher({
    // Monotonic: a wall clock stepped backwards would hold a keystroke window open.
    now: () => performance.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    onFlush: (id, data, seq, fast) => {
      let stream = streams.get(id)
      if (!stream) streams.set(id, (stream = { sent: 0, acked: 0 }))
      stream.sent = seq
      screens.write(id, data, seq, replyTo(current.get(id)))
      // Hidden: the model, the reveal buffer and main's copy still get it, the window does not.
      const to = deliveryOf(id)
      const deliver = !to.hidden
      const prev = to.given
      if (deliver) to.given = seq
      else to.withheld = true
      post({
        type: 'data',
        id,
        incarnation: current.get(id)?.incarnation ?? 0,
        data,
        seq,
        fast,
        deliver,
        prev,
        ...(injecting ? { injected: true as const } : {})
      })
      // The same chunk, with the same offset, to the window: main's copy above is what main keeps.
      if (deliver && link?.routing) postWindow(link, { type: 'data', id, data, seq, prev, fast })
      weigh(id)
    }
  })

  /** The window's document and, per PTY, what it is sent (S-5b). */
  let windowDoc: string | undefined
  /** The document has sent a hidden set, an empty one included. */
  let setsHeard = false
  /**
   * `rev`: the last set applied. `given`: the offset the last chunk for the window ended at.
   * `withheld`: a chunk was kept from this document.
   */
  interface Delivery {
    hidden: boolean
    rev: number
    given: number
    withheld: boolean
  }
  const delivery = new Map<string, Delivery>()

  function deliveryOf(id: string): Delivery {
    let to = delivery.get(id)
    if (!to) delivery.set(id, (to = { hidden: false, rev: 0, given: 0, withheld: false }))
    return to
  }

  /** A document was replaced or said its name: all is delivered until it sends a set. */
  function newDocument(doc: string | null): void {
    windowDoc = doc ?? undefined
    setsHeard = false
    for (const to of delivery.values()) {
      to.hidden = false
      to.rev = 0
      to.withheld = false
    }
  }

  /** Stops delivery of the listed PTYs. A set of another document, or an older one, does nothing. */
  function setDelivery(set: DeliverySet): void {
    if (set.doc !== windowDoc) return
    setsHeard = true
    for (const id of set.hidden) {
      if (!current.has(id)) continue
      const to = deliveryOf(id)
      if (set.rev <= to.rev) continue
      to.rev = set.rev
      to.hidden = true
    }
  }

  /** What the timer and a burst call to drain a stream. */
  const drain = (id: string): void => flusher.flush(id)

  /**
   * How the screen model writes a query's reply: to the process that asked, not as operator input,
   * so no keystroke window opens.
   */
  function replyTo(inc: Incarnation | undefined): (data: string) => boolean {
    return (data) => {
      if (!inc || inc.exited) return false
      try {
        inc.proc.write(data)
      } catch {
        // the PTY is already gone
        return false
      }
      return true
    }
  }

  function applyHolds(inc: Incarnation): void {
    // The model's backlog is the PTY's, whichever process prints under its id now.
    const behind = current.get(inc.id) === inc && screens.behind(inc.id)
    const waiting = inc.heldByRenderer || behind || link?.paused.has(inc.id) === true
    const typing = waiting && flusher.windowOpen(inc.id, performance.now())
    if (typing) rehold(inc.id)
    const want =
      inc.heldByMainModel ||
      inc.heldByCopy ||
      // Too far behind for a keystroke to let it print on; input still reaches it.
      (behind && screens.overHard(inc.id)) ||
      (waiting && !typing)
    if (want === inc.paused) return
    inc.paused = want
    try {
      if (want) inc.proc.pause()
      else inc.proc.resume()
    } catch {
      // the PTY is already gone
    }
  }

  /** Look at the holds of `id` again once its keystroke window is over. */
  function rehold(id: string): void {
    if (reholds.has(id)) return
    const look = (): void => {
      reholds.delete(id)
      const inc = current.get(id)
      if (!inc || inc.exited) return
      if (flusher.windowOpen(id, performance.now())) {
        reholds.set(id, setTimeout(look, KEY_WINDOW_MS / 4))
        return
      }
      weigh(id)
    }
    reholds.set(id, setTimeout(look, KEY_WINDOW_MS))
  }

  /** Hold or free the process of `id` by how much of its output copy is unacknowledged. */
  function weigh(id: string): void {
    const inc = current.get(id)
    if (!inc || inc.exited) return
    const stream = streams.get(id)
    const unacked = stream ? stream.sent - stream.acked : 0
    inc.heldByCopy =
      unacked > COPY_HARD_BYTES ||
      (unacked > COPY_PAUSE_BYTES && !flusher.windowOpen(id, performance.now()))
    applyHolds(inc)
  }

  function forget(inc: Incarnation): void {
    incarnations.delete(inc.incarnation)
    if (current.get(inc.id) === inc) current.delete(inc.id)
  }

  function start(message: Extract<MainToHost, { type: 'spawn' }>): void {
    const { id, incarnation } = message
    let proc: IPty
    try {
      proc = spawn(message.file, message.args, message.options as Parameters<typeof spawn>[2])
    } catch (err) {
      post({
        type: 'spawned',
        id,
        incarnation,
        error: err instanceof Error ? err.message : String(err)
      })
      return
    }
    const before = current.get(id)
    if (before?.exited) forget(before)
    const inc: Incarnation = {
      id,
      incarnation,
      proc,
      startedAt: Date.now(),
      exited: false,
      released: false,
      heldByRenderer: false,
      heldByMainModel: false,
      heldByCopy: false,
      paused: false,
      printed: false,
      portWrites: 0,
      deferredMarks: []
    }
    incarnations.set(incarnation, inc)
    current.set(id, inc)
    if (message.background && setsHeard) deliveryOf(id).hidden = true
    // node-pty's own grid when none is asked for.
    screens.open(id, message.options.cols ?? 80, message.options.rows ?? 24)
    // Answered before the handlers attach, so no output or exit can precede the pid.
    post({ type: 'spawned', id, incarnation, pid: proc.pid })
    // A PTY born after the activation: the preload may send its input once it knows the name.
    if (link?.routing) postWindow(link, { type: 'open', id, incarnation })

    proc.onData((data) => {
      if (inc.exited || current.get(id) !== inc) return
      flusher.push(id, data, drain)
      weigh(id)
      if (inc.printed) return
      inc.printed = true
      if (inc.deferredMarks.length === 0) return
      // The held resizes take effect now: their marks follow the output that released them.
      drain(id)
      for (const size of inc.deferredMarks.splice(0)) mark(inc, size.cols, size.rows)
    })
    proc.onExit((evt) => {
      // The final drain: `exited` is the last thing said about this incarnation.
      drain(id)
      inc.exited = true
      post({
        type: 'exited',
        id,
        incarnation,
        exitCode: evt.exitCode,
        signal: evt.signal,
        livedMs: Date.now() - inc.startedAt
      })
      // A stream already released, or a process already replaced, has nothing left to keep.
      if (current.get(id) !== inc) {
        forget(inc)
      } else if (inc.released) {
        flusher.drop(id)
        streams.delete(id)
        forget(inc)
      }
    })
    // A process born while its model is still behind starts paused.
    applyHolds(inc)
  }

  /** A resize at its place in the output. */
  function mark(inc: Incarnation, cols: number, rows: number): void {
    screens.resize(inc.id, cols, rows)
    post({ type: 'resized', id: inc.id, incarnation: inc.incarnation, cols, rows })
  }

  function escalate(inc: Incarnation): void {
    setTimeout(() => {
      if (inc.exited) return
      try {
        inc.proc.kill('SIGKILL')
      } catch {
        // the PTY is already gone
      }
    }, KILL_ESCALATE_MS)
  }

  /** The process a request names, while it runs. */
  function running(message: { incarnation: number }): Incarnation | undefined {
    const inc = incarnations.get(message.incarnation)
    return inc && !inc.exited ? inc : undefined
  }

  function forgetScreen(id: string): void {
    screens.release(id)
    clearTimeout(reholds.get(id))
    reholds.delete(id)
  }

  /**
   * The whole screen of a PTY about to be released, unasked (`request: 0`), for a document that was
   * not sent all of it: its terminal may stay on screen after the model is gone. A model that
   * cannot answer sends nothing, and the window's wait for it ends on its own.
   */
  function sendFinalScreen(id: string): void {
    const doc = windowDoc
    screens.reveal(id, 'snapshot', (revealed) => {
      if (!revealed) return
      const out = {
        type: 'revealed' as const,
        id,
        request: 0,
        ...(doc === undefined ? {} : { doc }),
        ...revealed
      }
      if (link?.routing) postWindow(link, out)
      else post(out)
    })
  }

  function release(id: string): void {
    link?.paused.delete(id)
    // Asked before the model is released, which keeps it until it has answered.
    if (delivery.get(id)?.withheld) sendFinalScreen(id)
    delivery.delete(id)
    flusher.drop(id)
    streams.delete(id)
    forgetScreen(id)
    const inc = current.get(id)
    if (!inc) return
    if (inc.exited) {
      forget(inc)
      return
    }
    inc.released = true
    inc.heldByCopy = false
    applyHolds(inc)
  }

  /** The quit: end every PTY and the session of each, then say so. */
  function killAll(entries: readonly QuitEntry[]): void {
    if (link) endLink(link)
    const live: Incarnation[] = []
    for (const inc of incarnations.values()) {
      flusher.drop(inc.id)
      if (inc.exited) continue
      inc.released = true
      live.push(inc)
    }
    streams.clear()
    // No worker is started from here on, and nothing waits for the one that runs.
    screens.close()
    for (const timer of reholds.values()) clearTimeout(timer)
    reholds.clear()
    // Read before the first signal: a shell that has just been hung up may already be gone.
    const starts = sweeper.startTimes(live.map((inc) => inc.proc.pid))
    const targets = new Map<number, SweepTarget>()
    for (const inc of live)
      targets.set(inc.proc.pid, { pid: inc.proc.pid, start: starts.get(inc.proc.pid) })
    // Main's frozen list wins: it saw the shell's start while the shell was still its own.
    for (const entry of entries) targets.set(entry.pid, { pid: entry.pid, start: entry.start })
    const hangUp = (): void => {
      for (const inc of live) {
        try {
          inc.proc.kill()
        } catch {
          // ignore: one dead PTY must not keep the others running
        }
      }
    }
    // Windows ends the trees first and the PTYs after; elsewhere the shell is hung up at once.
    if (platform !== 'win32') hangUp()
    void sweeper.sweep([...targets.values()]).then(() => {
      if (platform === 'win32') hangUp()
      post({ type: 'killedAll' })
    })
  }

  /** The link is over: its port is closed and its pauses are released. Never touches a PTY otherwise. */
  function endLink(l: Link): void {
    if (link === l) link = undefined
    try {
      l.port.close()
    } catch {
      // already closed
    }
    const held = [...l.paused]
    l.paused.clear()
    for (const id of held) {
      const inc = current.get(id)
      if (inc && !inc.exited) applyHolds(inc)
    }
  }

  function connectWindow(message: { link: number }, ports: HostDataPort[] | undefined): void {
    const dataPort = ports?.[0]
    if (!dataPort) {
      console.error(`[pty-host] link ${message.link} came without a port`)
      return
    }
    if (link) endLink(link)
    const l: Link = {
      link: message.link,
      port: dataPort,
      welcomed: false,
      routing: false,
      paused: new Set()
    }
    link = l
    dataPort.onMessage((raw) => fromWindow(l, raw as Versioned<WindowToHost>))
    dataPort.onClose?.(() => {
      // The document went away: its pauses go with it.
      if (link === l) endLink(l)
    })
  }

  /** A message on the data port: checked for its version before anything else. */
  function fromWindow(l: Link, message: Versioned<WindowToHost>): void {
    if (link !== l) return
    const mismatch = versionError(message)
    if (mismatch) {
      // Only this port ends: the host, its PTYs and the control route are not touched.
      console.error(`[pty-host] ${mismatch}`)
      endLink(l)
      return
    }
    if (message.type === 'hello') {
      l.welcomed = true
      postWindow(l, { type: 'welcome', link: l.link })
      return
    }
    if (!l.welcomed) return
    switch (message.type) {
      case 'write': {
        // A PTY already released gets nothing and no note.
        const inc = current.get(message.id)
        if (!inc || inc.exited || inc.released) return
        post({
          type: 'wrote',
          id: inc.id,
          incarnation: inc.incarnation,
          data: message.data,
          operator: message.operator === true,
          at: Date.now(),
          count: ++inc.portWrites
        })
        handle({
          type: 'write',
          id: inc.id,
          incarnation: inc.incarnation,
          data: message.data,
          operator: message.operator === true
        })
        return
      }
      case 'resize': {
        const inc = current.get(message.id)
        if (!inc || inc.exited || inc.released) return
        const cols = Math.max(1, message.cols)
        const rows = Math.max(1, message.rows)
        post({ type: 'resizeRequested', id: inc.id, incarnation: inc.incarnation, cols, rows })
        handle({ type: 'resize', id: inc.id, incarnation: inc.incarnation, cols, rows })
        return
      }
      case 'flow': {
        if (message.paused) l.paused.add(message.id)
        else l.paused.delete(message.id)
        const inc = current.get(message.id)
        if (inc && !inc.exited) applyHolds(inc)
        return
      }
      case 'setDelivery':
        setDelivery(message)
        return
      case 'reveal':
        reveal(message, l)
    }
  }

  function cutover(message: { link: number; paused: string[] }): void {
    const l = link
    if (!l || l.link !== message.link || !l.welcomed || l.routing) return
    l.routing = true
    // The renderer's pauses are the link's before main drops its own flag at the activation.
    for (const id of message.paused) {
      l.paused.add(id)
      const inc = current.get(id)
      if (inc && !inc.exited) applyHolds(inc)
    }
    const live = [...current.values()]
      .filter((inc) => !inc.exited)
      .map((inc) => ({
        id: inc.id,
        incarnation: inc.incarnation,
        // The window's floor: the last chunk meant for it, not the end of the stream.
        seq: delivery.get(inc.id)?.given ?? 0
      }))
    post({ type: 'linkActive', link: l.link, live })
  }

  /**
   * The answer goes back on the route the request came by: the port of `from`, or main. A window's
   * reveal is what turns delivery on again.
   */
  function reveal(message: Extract<MainToHost, { type: 'reveal' }>, from?: Link): void {
    const { id, request, fromSeq, doc, rev = 0 } = message
    let to: { hidden: boolean; rev: number } | undefined
    if (doc !== undefined) {
      if (doc !== windowDoc) return
      if (current.has(id)) {
        to = deliveryOf(id)
        if (rev <= to.rev) return
      }
    }
    // What is pending goes out first, so the model has all of it and the answer ends on it. A
    // hidden PTY is still hidden here: those bytes reach the window in the answer alone.
    drain(id)
    if (to) {
      to.rev = rev
      to.hidden = false
    }
    const answer = (
      revealed: Omit<Extract<HostToMain, { type: 'revealed' }>, 'type' | 'id' | 'request' | 'doc'>
    ): void => {
      const out = {
        type: 'revealed' as const,
        id,
        request,
        ...(doc === undefined ? {} : { doc }),
        ...revealed
      }
      if (!from) post(out)
      // A port replaced since the request takes no answer: the window asks again.
      else if (link === from) postWindow(from, out)
    }
    const none = { data: '', cols: 0, rows: 0 }
    // An observer with no terminal wants only the offset the live output starts after.
    if (fromSeq === 'live' && current.has(id)) {
      answer({ kind: 'suffix', endSeq: streams.get(id)?.sent ?? 0, ...none })
      return
    }
    screens.reveal(id, fromSeq === 'live' ? 'none' : fromSeq, (revealed) =>
      answer(revealed ?? { kind: 'gone', endSeq: 0, ...none })
    )
  }

  function handle(message: MainToHost, ports?: HostDataPort[]): void {
    switch (message.type) {
      case 'spawn':
        start(message)
        return
      case 'write': {
        const inc = running(message)
        if (!inc) return
        if (message.ifPortWrites !== undefined && message.ifPortWrites !== inc.portWrites) return
        if (message.operator) {
          flusher.noteInput(inc.id, performance.now())
          weigh(inc.id)
        }
        inc.proc.write(message.data)
        return
      }
      case 'resize': {
        const inc = running(message)
        if (!inc) return
        // What the process printed at the old size is sent before the mark.
        drain(inc.id)
        try {
          inc.proc.resize(message.cols, message.rows)
        } catch {
          // The process has exited: it never had this size, so there is nothing to mark.
          return
        }
        // Windows node-pty holds a resize until the process has printed, so the mark waits too.
        if (platform === 'win32' && !inc.printed) {
          inc.deferredMarks.push({ cols: message.cols, rows: message.rows })
          return
        }
        mark(inc, message.cols, message.rows)
        return
      }
      case 'kill': {
        const inc = running(message)
        if (!inc) return
        // A throw reaches the caller of an inline host, which is how a park learns it failed.
        inc.proc.kill()
        // Windows node-pty takes no signal and ends the process with its own kill.
        if (message.escalate && platform !== 'win32') escalate(inc)
        return
      }
      case 'pause':
      case 'resume': {
        const inc = running(message)
        if (!inc) return
        const held = message.type === 'pause'
        if (message.source === 'renderer') inc.heldByRenderer = held
        else inc.heldByMainModel = held
        applyHolds(inc)
        return
      }
      case 'flush':
        drain(message.id)
        post({ type: 'flushed', id: message.id, request: message.request })
        return
      case 'copyAck': {
        const stream = streams.get(message.id)
        if (!stream) return
        stream.acked = Math.max(stream.acked, Math.min(message.seq, stream.sent))
        weigh(message.id)
        return
      }
      case 'inject':
        drain(message.id)
        injecting = true
        try {
          flusher.inject(message.id, message.data)
        } finally {
          injecting = false
        }
        return
      case 'release':
        release(message.id)
        return
      case 'theme':
        screens.theme(message.looks)
        return
      case 'reveal':
        reveal(message)
        return
      case 'document':
        newDocument(message.doc)
        return
      case 'setDelivery':
        setDelivery(message)
        return
      case 'killAll':
        killAll(message.entries ?? [])
        return
      case 'ping':
        post({ type: 'pong' })
        return
      case 'connectWindow':
        connectWindow(message, ports)
        return
      case 'disconnectWindow':
        if (link && link.link === message.link) endLink(link)
        return
      case 'cutover':
        cutover(message)
    }
  }

  port.onMessage((message, ports) => {
    const mismatch = versionError(message)
    if (mismatch) {
      post({ type: 'refused', error: mismatch })
      return
    }
    handle(message, ports)
  })
}
