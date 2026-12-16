/**
 * Which PTYs this window is sent, and how a terminal comes back to one it was not (spec 2026-12-09
 * typing path, S-5b; only with `HARNU_PTY_HIDE=1`).
 *
 * The host stops sending a PTY the window lists as hidden. Only a reveal turns it on again: it
 * answers with what the terminal missed (`suffix`) or with the whole screen (`snapshot`). Live
 * chunks that arrive meanwhile wait behind the answer, so nothing is written over a gap.
 *
 * Offsets are UTF-8 bytes of the PTY's output, and each chunk carries the one it ends at.
 */

/** A request unanswered this long is given up and sent again. */
export const REVEAL_RETRY_MS = 2_000
/**
 * The answer is written in pieces of at most 64 KiB, one per task. A UTF-16 unit is at most three
 * UTF-8 bytes, so this many units never pass the limit.
 */
const PIECE_UNITS = Math.floor((64 * 1024) / 3)

export interface Revealed {
  request: number
  kind: 'suffix' | 'snapshot' | 'gone'
  data: string
  endSeq: number
  cols: number
  rows: number
}

export interface DeliveryApi {
  ptySetDelivery(hidden: string[]): void
  ptyReveal(ptyId: string, fromSeq: number | 'none' | 'live'): number
  onPtyRevealed(ptyId: string, cb: (answer: Revealed) => void): () => void
  onPtyRouteDropped(cb: () => void): () => void
}

/** A chunk that counts toward the terminal's flow pause until it is written or dropped. */
export interface HeldChunk {
  write(done?: () => void): void
  drop(): void
}

export interface PtyStreamDeps {
  ptyId: string
  api: DeliveryApi
  take(data: string): HeldChunk
  /** Fit the pane, sending `pty:resize` when the grid changes; then `done`. */
  fit(done: () => void): void
  /** Empty the terminal before a snapshot. */
  reset(): void
  /** Give the terminal the host's grid without telling the PTY. */
  size(cols: number, rows: number): void
  /** Write a piece of an answer. */
  write(data: string, done: () => void): void
}

/** One terminal's view of one PTY. */
export interface PtyStream {
  data(data: string, seq: number): void
  /** The PTY is no longer sent to the window: the next `show` reveals it. */
  hide(): void
  /** The terminal wants the output: reveal it when it was hidden. */
  show(): void
  /** True while a fit must wait for the answer; one is then run after it. */
  deferFit(): boolean
  /** Write `line` after everything already on its way (the exit line). */
  end(line: string): void
  dispose(): void
}

/* ---- the hidden set, one per window ---- */

const hidden = new Set<string>()

/** Ask the host to stop sending `ptyId`. */
export function hidePty(api: DeliveryApi, ptyId: string): void {
  if (hidden.has(ptyId)) return
  hidden.add(ptyId)
  api.ptySetDelivery([...hidden])
}

/** `ptyId` is wanted again, or gone. The host turns it on only for a reveal. */
export function unhidePty(ptyId: string): void {
  hidden.delete(ptyId)
}

/** `text` in pieces, never splitting a surrogate pair. */
function piecesOf(text: string): string[] {
  const pieces: string[] = []
  for (let at = 0; at < text.length;) {
    let end = Math.min(text.length, at + PIECE_UNITS)
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--
    pieces.push(text.slice(at, end))
    at = end
  }
  return pieces
}

export function createPtyStream(deps: PtyStreamDeps): PtyStream {
  const { api, ptyId } = deps
  /**
   * `live`: chunks are written as they come. `asking`: a request is out, chunks queue. `writing`:
   * its answer was accepted and is being written, chunks queue. `gap`: something was missed and
   * no request is out, chunks are dropped (the next answer covers them).
   */
  let mode: 'live' | 'asking' | 'writing' | 'gap' = 'live'
  /** The offset the terminal was given up to. */
  let offset: number | 'none' = 'none'
  /** It was hidden since the last request, so showing it takes a reveal. */
  let behind = false
  let wanted = true
  let disposed = false
  let frozen = false
  let fitPending = false
  /** The request out, and the number of the attempt it belongs to. */
  let request = 0
  let attempt = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let piece: ReturnType<typeof setTimeout> | undefined
  let queue: { seq: number; chunk: HeldChunk }[] = []
  /** Lines that follow what is being written. */
  let after: string[] = []

  const stopTimers = (): void => {
    clearTimeout(retry)
    clearTimeout(piece)
  }

  const dropQueue = (): void => {
    for (const item of queue.splice(0)) item.chunk.drop()
  }

  /** Fits wait no longer; the one that was asked for meanwhile runs. */
  function thaw(): void {
    frozen = false
    if (!fitPending) return
    fitPending = false
    deps.fit(() => {})
  }

  function ask(): void {
    mode = 'asking'
    behind = false
    request = 0
    const mine = ++attempt
    stopTimers()
    // The fit goes first, so its `pty:resize` reaches the host's model ahead of the request.
    deps.fit(() => {
      if (mine !== attempt || mode !== 'asking' || disposed) return
      frozen = true
      fitPending = false
      request = api.ptyReveal(ptyId, offset)
      retry = setTimeout(giveUp, REVEAL_RETRY_MS)
    })
  }

  /** No answer in time: what queued is in the next one, which is asked for while still wanted. */
  function giveUp(): void {
    dropQueue()
    mode = 'gap'
    request = 0
    thaw()
    if (wanted) ask()
  }

  function accept(answer: Revealed): void {
    stopTimers()
    mode = 'writing'
    frozen = true
    offset = answer.endSeq
    if (answer.kind === 'snapshot') deps.reset()
    if (answer.cols > 0 && answer.rows > 0) deps.size(answer.cols, answer.rows)
    const pieces = piecesOf(answer.data)
    const next = (i: number): void => {
      if (disposed) return
      if (i >= pieces.length) return flush()
      deps.write(pieces[i]!, () => {
        if (i + 1 >= pieces.length) flush()
        else piece = setTimeout(() => next(i + 1), 0)
      })
    }
    next(0)
  }

  /** The chunks that queued behind the answer, then those that queued behind them. */
  function flush(): void {
    if (disposed) return
    const ready = queue.splice(0).filter((item) => {
      if (typeof offset === 'number' && item.seq <= offset) {
        item.chunk.drop()
        return false
      }
      offset = item.seq
      return true
    })
    if (ready.length === 0) return finish()
    ready.forEach((item, i) => item.chunk.write(i === ready.length - 1 ? flush : undefined))
  }

  function finish(): void {
    for (const line of after.splice(0)) deps.write(line, () => {})
    mode = behind ? 'gap' : 'live'
    frozen = false
    fitPending = false
    // Once: the grid the answer gave is not necessarily the pane's.
    deps.fit(() => {})
    if (mode === 'gap' && wanted) ask()
  }

  const offAnswer = api.onPtyRevealed(ptyId, (answer) => {
    if (mode !== 'asking' || answer.request !== request || answer.kind === 'gone') return
    accept(answer)
  })
  // A lost link lifts the freeze at once; the request is sent again when it is due.
  const offRoute = api.onPtyRouteDropped(() => {
    if (mode === 'asking') thaw()
  })

  return {
    data(data, seq) {
      if (mode === 'gap') return
      if (mode === 'live') {
        if (typeof offset === 'number' && seq <= offset) return
        offset = seq
        deps.take(data).write()
        return
      }
      queue.push({ seq, chunk: deps.take(data) })
    },

    hide() {
      wanted = false
      behind = true
      if (mode !== 'asking') return
      attempt++
      stopTimers()
      dropQueue()
      mode = 'gap'
      request = 0
      frozen = false
      fitPending = false
    },

    show() {
      wanted = true
      // An accepted answer is written to its end first; `finish` asks again when this one is stale.
      if (behind && mode !== 'writing' && mode !== 'asking') ask()
    },

    deferFit() {
      if (frozen) fitPending = true
      return frozen
    },

    end(line) {
      if (mode === 'writing') {
        after.push(line)
        return
      }
      attempt++
      stopTimers()
      dropQueue()
      request = 0
      mode = 'live'
      frozen = false
      deps.write(line, () => {})
    },

    dispose() {
      disposed = true
      attempt++
      stopTimers()
      dropQueue()
      offAnswer()
      offRoute()
    }
  }
}
