/**
 * Which PTYs this window is sent, and how a terminal comes back to one it was not (spec 2026-12-09
 * typing path, S-5b; on unless `HARNU_PTY_HIDE=0`, S-5c).
 *
 * The host stops sending a PTY the window lists as hidden. Only a reveal turns it on again: it
 * answers with what the terminal missed (`suffix`) or with the whole screen (`snapshot`). Live
 * chunks that arrive meanwhile wait behind the answer, so nothing is written over a gap.
 *
 * Offsets are UTF-8 bytes of the PTY's output, and each chunk carries the one it ends at.
 */

/** Compiled in only by a build with `VITE_HARNU_ECHO_PROBE=1`, for the packaged smoke (AC-44). */
const PROBE = import.meta.env.VITE_HARNU_ECHO_PROBE === '1'

/** A request unanswered this long is given up and sent again. */
export const REVEAL_RETRY_MS = 2_000
/**
 * The answer is written in pieces of at most 64 KiB, one per task. One code unit of a JS string is at
 * most three UTF-8 bytes, so this many units never pass the limit.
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
  /** Empty the terminal before a snapshot. The result, if any, runs once the snapshot is written. */
  reset(): (() => void) | void
  /** Give the terminal the host's grid without telling the PTY. */
  size(cols: number, rows: number): void
  /** Write a piece of an answer. */
  write(data: string, done: () => void): void
  /** A new terminal on a PTY that already ran: it asks for everything, shown or not. */
  adopt?: boolean
  /** Read while no one looks (screen mode): never hidden. */
  pinned?: boolean
}

/** One terminal's view of one PTY. */
export interface PtyStream {
  data(data: string, seq: number): void
  /** The terminal is on screen and not covered, or is not: hide or reveal its PTY. */
  setShown(shown: boolean): void
  /** True while a fit must wait for the answer; one is then run after it. */
  deferFit(): boolean
  /**
   * The PTY has exited: nothing more is asked of it. `line` is written after everything already on
   * its way, a final screen included.
   */
  end(line?: string): void
  dispose(): void
}

/* ---- who wants each PTY's output, one record per window ---- */

/** A terminal of this window on a PTY, as the hidden set sees it. */
interface View {
  /** On screen and not covered, or one that is read while no one looks, or still adopting. */
  wants(): boolean
  show(): void
  hide(): void
}

interface Gate {
  views: Set<View>
  /** Prompts being pasted or submitted. */
  holds: number
}

const gates = new Map<string, Gate>()
const hidden = new Set<string>()

function gateOf(ptyId: string): Gate {
  let gate = gates.get(ptyId)
  if (!gate) gates.set(ptyId, (gate = { views: new Set(), holds: 0 }))
  return gate
}

/** Ask the host to stop sending `ptyId`. */
export function hidePty(api: DeliveryApi, ptyId: string): void {
  if (hidden.has(ptyId)) return
  hidden.add(ptyId)
  api.ptySetDelivery([...hidden])
}

/** Hide `ptyId` unless a terminal or a paste of this document already has it. */
export function hideUnconsumed(api: DeliveryApi, ptyId: string): void {
  const gate = gates.get(ptyId)
  if (!gate || (gate.views.size === 0 && gate.holds === 0)) hidePty(api, ptyId)
}

/** `ptyId` is gone. */
export function forgetPty(ptyId: string): void {
  hidden.delete(ptyId)
  gates.delete(ptyId)
}

/** Tell the host, and each terminal of `ptyId`, whether its output is wanted. */
function settle(api: DeliveryApi, ptyId: string): void {
  const gate = gateOf(ptyId)
  const views = [...gate.views]
  if (gate.holds > 0 || views.some((view) => view.wants())) {
    // The host turns delivery on only for a reveal, which each terminal that needs one asks.
    hidden.delete(ptyId)
    for (const view of views) view.show()
    return
  }
  for (const view of views) view.hide()
  hidePty(api, ptyId)
}

/** A prompt going into a PTY, which must be delivered until it is submitted. */
export interface DeliveryHold {
  /** A chunk arrived, ending at `seq`. */
  data(seq: number): void
  release(): void
}

/** The longest a paste's timers wait for its reveal. */
const HOLD_ANSWER_MS = 5_000

/**
 * Keep `ptyId` delivered and call `onOutput` for output newer than what was printed before the
 * hold. The terminal of the PTY, if it was hidden, catches up first; the watcher then asks an
 * observer's reveal (`live`), which settles neither the terminal's offset nor its request.
 */
export function holdDelivery(api: DeliveryApi, ptyId: string, onOutput: () => void): DeliveryHold {
  gateOf(ptyId).holds++
  settle(api, ptyId)

  let answered = false
  let released = false
  let floor = 0
  let latest = -1
  let request = 0
  let retry: ReturnType<typeof setTimeout> | undefined

  const stopAsking = (): void => {
    clearTimeout(retry)
    clearTimeout(giveUp)
    off()
  }
  const answer = (endSeq: number): void => {
    if (answered) return
    answered = true
    floor = endSeq
    stopAsking()
    if (latest > floor) onOutput()
  }
  const ask = (): void => {
    request = api.ptyReveal(ptyId, 'live')
    retry = setTimeout(ask, REVEAL_RETRY_MS)
  }
  const off = api.onPtyRevealed(ptyId, (revealed) => {
    if (revealed.request === request) answer(revealed.endSeq)
  })
  const giveUp = setTimeout(() => answer(0), HOLD_ANSWER_MS)
  ask()

  return {
    data(seq) {
      if (!answered) latest = Math.max(latest, seq)
      else if (seq > floor) onOutput()
    },
    release() {
      if (released) return
      released = true
      stopAsking()
      // No record: the PTY is gone, and its id is not used again.
      const gate = gates.get(ptyId)
      if (!gate) return
      gate.holds--
      settle(api, ptyId)
    }
  }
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
  /** It starts without the PTY's past: an adoption, or a PTY hidden before it existed. */
  const missed = !!deps.adopt || hidden.has(ptyId)
  /**
   * `live`: chunks are written as they come. `asking`: a request is out, chunks queue. `writing`:
   * its answer was accepted and is being written, chunks queue. `gap`: something was missed and
   * no request is out, chunks are dropped (the next answer covers them).
   */
  let mode: 'live' | 'asking' | 'writing' | 'gap' = missed ? 'gap' : 'live'
  /** The offset the terminal was given up to. */
  let offset: number | 'none' = 'none'
  /** It was hidden since the last request, so showing it takes a reveal. */
  let behind = missed
  let shown = !deps.adopt
  /** Adopting: wanted until the first answer is written. */
  let adopting = !!deps.adopt
  let wanted = !deps.adopt
  let disposed = false
  let frozen = false
  let fitPending = false
  /** The request out, and the number of the attempt it belongs to. */
  let request = 0
  let attempt = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let piece: ReturnType<typeof setTimeout> | undefined
  const queue: { seq: number; chunk: HeldChunk }[] = []
  /** Lines that follow what is being written. */
  const after: string[] = []
  /** The offset xterm has parsed up to (`offset` is what it was handed). */
  let applied = 0
  /** Live writes xterm has not parsed yet. */
  let unparsed = 0
  /** The final screen, waiting for the answer being written. */
  let final: Revealed | undefined
  /** The PTY is gone: it is asked nothing more. */
  let over = false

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
    if (over) return
    mode = 'asking'
    behind = false
    request = 0
    const mine = ++attempt
    stopTimers()
    // A terminal taken off the page before xterm drew it never finishes its fit: ask again.
    retry = setTimeout(giveUp, REVEAL_RETRY_MS)
    // The fit goes first, so its `pty:resize` reaches the host's model ahead of the request.
    deps.fit(() => {
      if (mine !== attempt || mode !== 'asking' || disposed) return
      frozen = true
      fitPending = false
      if (PROBE) performance.mark(`harnu-reveal:${ptyId}:request`)
      request = api.ptyReveal(ptyId, offset)
      clearTimeout(retry)
      retry = setTimeout(giveUp, REVEAL_RETRY_MS)
    })
  }

  /** The PTY is gone and no answer is coming: what queued is written, then the lines. */
  function close(): void {
    attempt++
    stopTimers()
    request = 0
    flush()
  }

  /** No answer in time: what queued is in the next one, which is asked for while still wanted. */
  function giveUp(): void {
    if (over) return close()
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
    const pieces = piecesOf(answer.data)
    let restore: (() => void) | void
    const next = (i: number): void => {
      if (disposed) return
      if (i >= pieces.length) return done()
      deps.write(pieces[i]!, () => {
        if (i + 1 >= pieces.length) done()
        else piece = setTimeout(() => next(i + 1), 0)
      })
    }
    const done = (): void => {
      if (PROBE) performance.mark(`harnu-reveal:${ptyId}:applied`)
      restore?.()
      flush()
    }
    const start = (): void => {
      if (disposed) return
      if (answer.kind === 'snapshot') restore = deps.reset()
      if (answer.cols > 0 && answer.rows > 0) deps.size(answer.cols, answer.rows)
      next(0)
    }
    // A reset is immediate and a write is not: what xterm still holds is parsed first.
    if (answer.kind === 'snapshot' && unparsed > 0) deps.write('', start)
    else start()
  }

  /** Main's last screen of a PTY it is releasing. */
  function acceptFinal(answer: Revealed): void {
    if (over) return
    if (mode === 'writing') {
      final = answer
      return
    }
    // A terminal shown and caught up already has it.
    if (mode === 'live' && wanted && applied >= answer.endSeq) return
    attempt++
    stopTimers()
    dropQueue()
    request = 0
    behind = false
    accept(answer)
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
    if (typeof offset === 'number') applied = offset
    const last = final
    final = undefined
    if (last && applied < last.endSeq) return accept(last)
    for (const line of after.splice(0)) deps.write(line, () => {})
    mode = behind ? 'gap' : 'live'
    frozen = false
    fitPending = false
    // Once: the grid the answer gave is not necessarily the pane's.
    deps.fit(() => {})
    if (adopting) {
      adopting = false
      return settle(api, ptyId)
    }
    if (mode === 'gap' && wanted) ask()
  }

  const offAnswer = api.onPtyRevealed(ptyId, (answer) => {
    if (answer.request === 0) return acceptFinal(answer)
    if (mode !== 'asking' || answer.request !== request) return
    // `gone`: no screen held. It is asked again when due, unless the PTY itself is gone.
    if (answer.kind !== 'gone') accept(answer)
    else if (over) close()
  })
  // A lost link lifts the freeze at once; the request is sent again when it is due.
  const offRoute = api.onPtyRouteDropped(() => {
    if (mode === 'asking') thaw()
  })

  const view: View = {
    wants: () => shown || adopting || !!deps.pinned,
    hide() {
      wanted = false
      behind = true
      // A PTY that ended keeps waiting: what queued has no later answer to come back in.
      if (mode !== 'asking' || over) return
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
    }
  }
  gateOf(ptyId).views.add(view)

  return {
    data(data, seq) {
      if (mode === 'gap') return
      if (mode === 'live') {
        if (typeof offset === 'number' && seq <= offset) return
        offset = seq
        unparsed++
        deps.take(data).write(() => {
          unparsed--
          applied = seq
        })
        return
      }
      queue.push({ seq, chunk: deps.take(data) })
    },

    setShown(next) {
      // An adopting terminal asks on its first report, shown or not.
      shown = next
      settle(api, ptyId)
    },

    deferFit() {
      if (frozen) fitPending = true
      return frozen
    },

    end(line) {
      over = true
      if (line) after.push(line)
      // An end follows the answer being written, or the one a request that is out still gets.
      if (mode !== 'writing' && !(mode === 'asking' && request !== 0)) close()
    },

    dispose() {
      disposed = true
      attempt++
      stopTimers()
      dropQueue()
      offAnswer()
      offRoute()
      gates.get(ptyId)?.views.delete(view)
    }
  }
}
