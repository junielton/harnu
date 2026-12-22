/**
 * The host thread's side of the screen models (spec 2026-12-09 typing path, S-5a2).
 *
 * The models parse and serialize on a worker thread. Here stays what has to be quick or must not be
 * lost: every write to a process, the reveal's offsets, and a journal per model, which is both the
 * reveal buffer and what a replacement worker is rebuilt from. Without a worker source the same
 * messages go to models in this thread.
 *
 * A journal holds, in the order the host saw them, the chunks sent (with their offsets and the
 * process a reply goes to), the resizes and theme changes between them, and the snapshots asked and
 * not yet answered. A chunk is finished once parsed, once its queries are given up, or when it was
 * made while no worker ran; only finished chunks leave the journal.
 */
import { createSequenceTracker, INERT_OPENER, replayable } from './open-sequence'
import type { HostToMain, TerminalLooks } from './protocol'
import { serveScreenModels } from './screen-model'
import type { FromScreen, ScreenWorker, ScreenWorkerSource, ToScreen } from './screen-protocol'

/** How much of the stream a suffix can come from (D-7). */
export const REVEAL_BUFFER_BYTES = 1024 * 1024
/** Unparsed bytes that pause the process, and the level that frees it. */
export const BACKLOG_HIGH = 4 * 1024 * 1024
export const BACKLOG_LOW = 1024 * 1024
/** Unparsed bytes past which no keystroke window lets the process print on. */
export const BACKLOG_HARD = 16 * 1024 * 1024
/** A worker that does not say `ready`, or owes work and says nothing, is given up after this. */
const SILENT_MS = 10_000
const CHECK_MS = 1_000
/** A check later than this: this thread stalled, so the worker could not be heard. */
const LATE_MS = 1_000
/** Deaths are judged over this long, and no more than {@link MAX_RESTARTS} restarts fit in it. */
const WINDOW_MS = 60_000
const MAX_RESTARTS = 3

export interface ScreenReveal {
  /** `suffix`: the bytes after the offset asked for. `snapshot`: reset, then write `data`. */
  kind: 'suffix' | 'snapshot'
  data: string
  /** The offset `data` brings a terminal to. */
  endSeq: number
  cols: number
  rows: number
}

export type ScreensNotice = Extract<HostToMain, { type: 'screens' }>

/** Answer a query to the process that printed it; false if it has ended. */
export type Reply = (data: string) => boolean

export interface ScreenHostOptions {
  /** How to start the model worker. Without it the models are in this thread. */
  worker?: ScreenWorkerSource
  notice(message: ScreensNotice): void
  /** {@link ScreenHost.behind} or {@link ScreenHost.overHard} of the id may have changed. */
  holds(id: string): void
}

export interface ScreenHost {
  /** The model of a PTY that has a process: made now, or brought to its grid. */
  open(id: string, cols: number, rows: number): void
  /** A chunk as it was sent, `seq` the offset just after it. */
  write(id: string, data: string, seq: number, reply: Reply): void
  resize(id: string, cols: number, rows: number): void
  theme(looks: TerminalLooks): void
  /**
   * The state at the offset written so far, for a terminal that has applied the stream up to
   * `fromSeq`. A suffix is answered at once; a snapshot once the model has parsed up to it. Null if
   * there is no screen to give.
   */
  reveal(
    id: string,
    fromSeq: number | 'none' | 'snapshot',
    answer: (reveal: ScreenReveal | null) => void
  ): void
  /** The PTY is past the backlog mark and not yet back under the low one. */
  behind(id: string): boolean
  /** So far behind that not even a keystroke window may let it print. */
  overHard(id: string): boolean
  /** The PTY is gone for good: its model answers nothing more and holds nothing. */
  release(id: string): void
  close(): void
}

interface Grid {
  cols: number
  rows: number
}

interface Chunk {
  type: 'chunk'
  /** The chunk's number in its model. */
  n: number
  start: number
  end: number
  data: string
  bytes: number
  reply: Reply
  done: boolean
  /** Never parsed into a model again: kept for suffixes only. */
  dead: boolean
  /** A sequence was open after it: the journal cannot start at the next chunk. */
  open: boolean
}

interface Snapshot {
  type: 'snapshot'
  request: number
  endSeq: number
  /** The sequence open at `endSeq`, which the snapshot does not hold. */
  tail: string
  answer(reveal: ScreenReveal | null): void
}

type Entry =
  | Chunk
  | Snapshot
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'theme'; looks: TerminalLooks }

interface Model {
  model: number
  id: string
  /** Its PTY was released: kept only until it has delivered the snapshots it owes. */
  released: boolean
  /** The grid and theme where a replay starts. */
  base: Grid & { looks?: TerminalLooks }
  size: Grid
  entries: Entry[]
  /** The chunks sent and not yet parsed, oldest first. */
  pending: Chunk[]
  chunks: number
  owed: number
  tracker: ReturnType<typeof createSequenceTracker>
  endSeq: number
  /** The offset the last resize took its place at. */
  resizedAt?: number
  unparsed: number
  backlogged: boolean
  hard: boolean
}

interface Link {
  post(message: ToScreen): void
  /** The worker behind it; none for the models of this thread. */
  worker?: { handle: ScreenWorker; ready: boolean; startedAt: number }
}

export function createScreenHost(options: ScreenHostOptions): ScreenHost {
  const source = options.worker
  /** Every model that has a journal, released ones that owe a snapshot included. */
  const models = new Map<number, Model>()
  const byId = new Map<string, Model>()
  let looks: TerminalLooks | undefined
  let numbers = 0
  let requests = 0

  /* ---- The thread the models are in -------------------------------------------------------------- */

  let link: Link | undefined
  let inThread = false
  /** Too many restarts: no worker until the window has passed. */
  let stopped = false
  let closed = false
  /** When each replacement was started. */
  let restarts: number[] = []
  /** Deaths after `ready`, and deaths before it in a row. */
  let deaths: number[] = []
  let unready = 0
  /** The PTYs main was told this worker answered. */
  let answered = new Set<string>()
  /** Chunks not parsed and snapshots not answered, over every model. */
  let owing = 0
  let heardAt = 0
  let checkedAt = 0
  let check: ReturnType<typeof setInterval> | undefined
  let resume: ReturnType<typeof setTimeout> | undefined

  const recent = (times: number[]): number[] => {
    const since = performance.now() - WINDOW_MS
    return times.filter((at) => at > since)
  }

  function start(): void {
    if (closed) return
    if (!source || inThread) {
      const serve = serveScreenModels(heard)
      link = { post: serve }
      replay()
      return
    }
    let handle: ScreenWorker
    try {
      handle = source.start()
    } catch (error) {
      console.error('[pty-host] the screen model worker did not start', error)
      return died(false)
    }
    const worker = { handle, ready: false, startedAt: performance.now() }
    const mine: Link = { post: (message) => handle.postMessage(message), worker }
    link = mine
    answered = new Set()
    handle.on('message', (message) => {
      if (link !== mine) return
      heardAt = performance.now()
      if (message.type !== 'ready') return heard(message)
      worker.ready = true
      unready = 0
      options.notice({ type: 'screens', state: 'up', path: source.path })
    })
    const lost = (error?: unknown): void => {
      if (link !== mine) return
      if (error instanceof Error) console.error('[pty-host] the screen model worker failed', error)
      handle.terminate()
      died(worker.ready)
    }
    handle.on('error', lost)
    handle.on('exit', () => lost())
    heardAt = worker.startedAt
    replay()
    watch()
  }

  /** The worker is gone, or never started. */
  function died(wasReady: boolean): void {
    link = undefined
    unwatch()
    if (closed) return
    if (!wasReady) unready++
    else deaths = [...recent(deaths), performance.now()]
    if (unready >= 2) {
      // This build or machine cannot run the worker: the models stay here from now on.
      inThread = true
      report('inThread', 0)
      return start()
    }
    restarts = recent(restarts)
    if (restarts.length >= MAX_RESTARTS) {
      stopped = true
      report('stopped', giveUp())
      resume = setTimeout(
        () => {
          stopped = false
          restarts = [...recent(restarts), performance.now()]
          if (byId.size > 0) start()
        },
        restarts[0]! + WINDOW_MS - performance.now()
      )
      return
    }
    restarts.push(performance.now())
    // A second death soon after a first: what killed it is probably in the journals.
    report('restarted', wasReady && deaths.length >= 2 ? giveUp() : 0)
    start()
  }

  const report = (state: 'restarted' | 'stopped' | 'inThread', unanswered: number): void =>
    options.notice({ type: 'screens', state, ptys: byId.size, unanswered })

  /**
   * Start every journal again from its end: nothing before is parsed again, the queries not yet
   * answered and the snapshots owed are given up. The number of chunks given up.
   */
  function giveUp(): number {
    let given = 0
    const owed: Snapshot[] = []
    for (const model of models.values()) {
      const kept: Entry[] = []
      for (const entry of model.entries) {
        if (entry.type === 'chunk') {
          if (!entry.done) given++
          entry.done = entry.dead = true
          kept.push(entry)
        } else if (entry.type === 'snapshot') owed.push(entry)
        else fold(model, entry)
      }
      model.entries = kept
      model.pending = []
      model.owed = 0
      model.unparsed = 0
      weigh(model)
      if (model.released) models.delete(model.model)
    }
    owing = 0
    for (const snapshot of owed) snapshot.answer(null)
    return given
  }

  /** A new thread gets every journal, in the host's order. */
  function replay(): void {
    for (const model of models.values()) {
      create(model, model.base)
      for (const entry of model.entries) {
        if (entry.type === 'chunk') {
          if (!entry.dead) send(model, entry)
        } else if (entry.type === 'snapshot') {
          link?.post({ type: 'snapshot', model: model.model, request: entry.request })
        } else if (entry.type === 'resize') {
          link?.post({ type: 'resize', model: model.model, cols: entry.cols, rows: entry.rows })
        } else {
          link?.post({ type: 'theme', model: model.model, looks: entry.looks })
        }
      }
    }
  }

  const create = (model: Model, at: Model['base']): void => {
    link?.post({
      type: 'create',
      model: model.model,
      cols: at.cols,
      rows: at.rows,
      looks: at.looks
    })
  }

  const send = (model: Model, chunk: Chunk): void => {
    link?.post({ type: 'write', model: model.model, n: chunk.n, data: chunk.data })
  }

  /* ---- A worker that says nothing ---------------------------------------------------------------- */

  function watch(): void {
    if (check || !link?.worker || (link.worker.ready && owing === 0)) return
    checkedAt = performance.now()
    check = setInterval(() => {
      const now = performance.now()
      const worker = link?.worker
      if (!worker) return unwatch()
      if (now - checkedAt > CHECK_MS + LATE_MS) heardAt = worker.startedAt = now
      checkedAt = now
      if (worker.ready && owing === 0) return unwatch()
      const waited = now - (worker.ready ? heardAt : worker.startedAt)
      if (waited < SILENT_MS) return
      console.error('[pty-host] the screen model worker is silent: giving it up')
      worker.handle.terminate()
      died(worker.ready)
    }, CHECK_MS)
  }

  function unwatch(): void {
    clearInterval(check)
    check = undefined
  }

  /** Something is about to be owed: the worker's silence counts from here. */
  function owe(): void {
    if (owing++ === 0) heardAt = performance.now()
  }

  /* ---- What the models say ----------------------------------------------------------------------- */

  function heard(message: FromScreen): void {
    if (message.type === 'ready') return
    const model = models.get(message.model)
    if (!model) return
    if (message.type === 'parsed') {
      const chunk = model.pending[0]
      // A chunk replayed to rebuild a model: its queries were answered the first time.
      if (chunk?.n !== message.n) return
      model.pending.shift()
      chunk.done = true
      owing--
      model.unparsed -= chunk.bytes
      if (!model.released) answer(model, chunk, message.replies)
      trim(model)
      weigh(model)
      return
    }
    const at = model.entries.findIndex(
      (e) => e.type === 'snapshot' && e.request === message.request
    )
    if (at < 0) return
    const [snapshot] = model.entries.splice(at, 1) as [Snapshot]
    model.owed--
    owing--
    snapshot.answer(
      message.data === null
        ? null
        : {
            kind: 'snapshot',
            data: message.data + snapshot.tail,
            endSeq: snapshot.endSeq,
            cols: message.cols,
            rows: message.rows
          }
    )
    if (model.released && model.owed === 0) dispose(model)
    else trim(model)
  }

  function answer(model: Model, chunk: Chunk, replies: string[]): void {
    let wrote = false
    for (const reply of replies) wrote = chunk.reply(reply) || wrote
    if (!wrote || !link?.worker || answered.has(model.id)) return
    answered.add(model.id)
    options.notice({ type: 'screens', state: 'answered', id: model.id })
  }

  /* ---- The journal ------------------------------------------------------------------------------- */

  /** A resize or theme change that leaves the journal moves where a replay starts. */
  function fold(model: Model, entry: Entry): void {
    if (entry.type === 'resize') {
      model.base.cols = entry.cols
      model.base.rows = entry.rows
    } else if (entry.type === 'theme') model.base.looks = entry.looks
  }

  /**
   * Drop finished chunks from the front that are more than a reveal buffer behind the oldest owed
   * snapshot (or the last offset), up to a chunk that leaves no sequence open. A sequence that would
   * keep more than another buffer's worth is cut anyway.
   */
  function trim(model: Model): void {
    // Looked for only when one is owed: this runs for every chunk.
    const owed = model.owed > 0 ? model.entries.find((e) => e.type === 'snapshot') : undefined
    const mark = owed?.endSeq ?? model.endSeq
    let cut = 0
    for (let i = 0; i < model.entries.length; i++) {
      const entry = model.entries[i]!
      if (entry.type === 'snapshot') break
      if (entry.type !== 'chunk') continue
      const behind = mark - entry.end
      if (!entry.done || behind < REVEAL_BUFFER_BYTES || entry.end === model.endSeq) break
      if (!entry.open || behind >= 2 * REVEAL_BUFFER_BYTES) cut = i + 1
    }
    if (cut === 0) return
    for (const entry of model.entries.splice(0, cut)) fold(model, entry)
  }

  const chunksOf = (model: Model): Chunk[] =>
    model.entries.filter((e): e is Chunk => e.type === 'chunk')

  /** Where the buffer a suffix comes from begins. */
  function floor(model: Model): number {
    const first = model.entries.find((e): e is Chunk => e.type === 'chunk')
    return first ? Math.max(first.start, model.endSeq - REVEAL_BUFFER_BYTES) : model.endSeq
  }

  /** The stream from `from`, an offset on a code point, to here. */
  function since(model: Model, from: number): string {
    let out = ''
    for (const chunk of chunksOf(model)) {
      if (chunk.end <= from) continue
      out +=
        chunk.start >= from
          ? chunk.data
          : Buffer.from(chunk.data, 'utf8')
              .subarray(from - chunk.start)
              .toString('utf8')
    }
    return out
  }

  /* ---- Backlog and release ----------------------------------------------------------------------- */

  function weigh(model: Model): void {
    const backlogged = model.backlogged
      ? model.unparsed >= BACKLOG_LOW
      : model.unparsed > BACKLOG_HIGH
    const hard = model.unparsed > BACKLOG_HARD
    if (backlogged === model.backlogged && hard === model.hard) return
    model.backlogged = backlogged
    model.hard = hard
    if (!model.released) options.holds(model.id)
  }

  function dispose(model: Model): void {
    // What it had not parsed yet is owed no more.
    owing -= model.pending.length
    model.pending = []
    models.delete(model.model)
    link?.post({ type: 'dispose', model: model.model })
  }

  function resize(id: string, cols: number, rows: number): void {
    const model = byId.get(id)
    if (!model || (cols === model.size.cols && rows === model.size.rows)) return
    model.size = { cols, rows }
    model.resizedAt = model.endSeq
    const entry = { type: 'resize', cols, rows } as const
    if (stopped) return fold(model, entry)
    model.entries.push(entry)
    link?.post({ type: 'resize', model: model.model, cols, rows })
  }

  return {
    open(id, cols, rows) {
      if (byId.has(id)) return resize(id, cols, rows)
      const model: Model = {
        model: ++numbers,
        id,
        released: false,
        base: { cols, rows, looks },
        size: { cols, rows },
        entries: [],
        pending: [],
        chunks: 0,
        owed: 0,
        tracker: createSequenceTracker(),
        endSeq: 0,
        unparsed: 0,
        backlogged: false,
        hard: false
      }
      byId.set(id, model)
      models.set(model.model, model)
      // A thread that starts now gets this model with the others.
      if (link) create(model, model.base)
      else if (!stopped) start()
    },
    write(id, data, seq, reply) {
      const model = byId.get(id)
      if (!model) return
      const bytes = Buffer.byteLength(data, 'utf8')
      const start = seq - bytes
      model.tracker.read(data, start)
      model.endSeq = seq
      const chunk: Chunk = {
        type: 'chunk',
        n: ++model.chunks,
        start,
        end: seq,
        data,
        bytes,
        reply,
        done: stopped,
        dead: stopped,
        open: model.tracker.open() !== undefined
      }
      model.entries.push(chunk)
      if (!stopped) {
        owe()
        model.pending.push(chunk)
        model.unparsed += bytes
        send(model, chunk)
        watch()
      }
      trim(model)
      weigh(model)
    },
    resize,
    theme(next) {
      looks = next
      for (const model of byId.values()) {
        const entry = { type: 'theme', looks: next } as const
        if (stopped) {
          fold(model, entry)
          continue
        }
        model.entries.push(entry)
        link?.post({ type: 'theme', model: model.model, looks: next })
      }
    },
    reveal(id, fromSeq, respond) {
      const model = byId.get(id)
      if (!model) return respond(null)
      const at = model.endSeq
      const held = floor(model)
      const { resizedAt } = model
      // `snapshot`: the whole screen whatever the buffer holds, for a PTY about to be released.
      const suffix =
        fromSeq === 'snapshot'
          ? false
          : fromSeq === 'none'
            ? resizedAt === undefined && held === 0
            : fromSeq >= held && fromSeq <= at && (resizedAt === undefined || resizedAt < fromSeq)
      if (suffix) {
        const data = since(model, typeof fromSeq === 'number' ? fromSeq : 0)
        return respond({ kind: 'suffix', data, endSeq: at, ...model.size })
      }
      if (stopped) return respond(null)
      const open = model.tracker.open()
      const tail = !open
        ? ''
        : open.start >= held
          ? replayable(open.kind, since(model, open.start))
          : INERT_OPENER[open.kind]
      const request = ++requests
      owe()
      model.owed++
      model.entries.push({ type: 'snapshot', request, endSeq: at, tail, answer: respond })
      link?.post({ type: 'snapshot', model: model.model, request })
      watch()
    },
    behind: (id) => byId.get(id)?.backlogged ?? false,
    overHard: (id) => byId.get(id)?.hard ?? false,
    release(id) {
      const model = byId.get(id)
      if (!model) return
      byId.delete(id)
      model.released = true
      if (model.owed === 0) dispose(model)
    },
    close() {
      closed = true
      unwatch()
      clearTimeout(resume)
      if (link?.worker) link.worker.handle.terminate()
      else for (const model of models.values()) link?.post({ type: 'dispose', model: model.model })
      link = undefined
      models.clear()
      byId.clear()
    }
  }
}
