/**
 * The preload's side of the PTY data port (spec 2026-12-09 typing path, S-4a), kept apart from the
 * electron bridge so it can be driven by hand: it is given the IPC send, the two deliveries and a
 * timer, and a port as `{ postMessage, onMessage, close }`.
 *
 * The page starts on the IPC route. A port arrives (`pty:port`), the preload greets the host on it
 * (`hello`) and, once welcomed, holds its input and sends `pty:cutover` as the last thing on the
 * IPC pipe. Port output is buffered until main's `pty:linkActive` says the host switched; on it the
 * buffer is delivered and the held input goes out on the port, an id at a time once the host named
 * it (`live`, then `open`). A link ends with the document, with the host (`pty:linkDown`, reason
 * `hostLost`: the PTYs are gone) or at the cutover deadline (reason `deadline`: the host lives, so
 * held input goes out on IPC). Behind a link that engaged, output is delivered only above the last
 * offset delivered for its id, on either route, so no chunk is shown twice.
 *
 * An exit is main's decision and travels on IPC. Before a link is active, or after it is down, IPC
 * order is enough. While one is active it waits until the output through its `seq` was delivered,
 * never longer than 1 s, and a park does not wait.
 */
import {
  PTY_HOST_PROTOCOL_VERSION,
  versionError,
  type HostToWindow,
  type LiveEntry,
  type RevealAnswer,
  type WindowReveal
} from '../main/pty-host/protocol'

export interface PreloadPort {
  postMessage(message: unknown): void
  onMessage(listener: (message: unknown) => void): void
  close(): void
}

export interface LinkDataPayload {
  id: string
  data: string
  seq: number
  /** S-5b: where the last chunk given to this window for the PTY ended. */
  prev?: number
  fast?: boolean
}

export interface LinkExitPayload {
  id: string
  exitCode: number
  signal?: number
  reason?: 'natural' | 'park'
  hostRestart?: boolean
  /** The last offset main sent the window for the PTY. */
  seq?: number
  /** Output was kept from this document: its last screen comes first (S-5b). */
  catchUp?: boolean
}

export interface PreloadLinkDeps {
  /** `ipcRenderer.send`. */
  send(channel: string, ...args: unknown[]): void
  deliverData(payload: LinkDataPayload): void
  deliverExit(payload: LinkExitPayload): void
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(timer: unknown): void
  log(message: string): void
  deliverRevealed(answer: RevealAnswer): void
  /** The link a reveal may be in flight on was lost. */
  routeDropped?(): void
  /**
   * This document's random id, when hidden terminals get no output (S-5b; unless `HARNU_PTY_HIDE=0`);
   * left out, no delivery set is ever sent.
   */
  doc?: string
}

export interface PreloadLink {
  onPort(info: { v: number; link: number }, port: PreloadPort): void
  onLinkActive(message: { link: number; live: LiveEntry[] }): void
  onLinkDown(message: { link: number; reason?: 'deadline' | 'hostLost' }): void
  onIpcData(payload: LinkDataPayload): void
  onIpcExit(payload: LinkExitPayload): void
  write(id: string, data: string, operator?: boolean): void
  resize(id: string, cols: number, rows: number): void
  pause(id: string): void
  resume(id: string): void
  /** The renderer is done with `id`. */
  forget(id: string): void
  /** Stop sending these PTYs to this window (S-5b). One left out keeps its state. */
  setDelivery(hidden: readonly string[]): void
  /**
   * Asks for what `id` printed after `fromSeq` and turns its delivery on again (S-5b). The number
   * returned is on the answer.
   */
  reveal(id: string, fromSeq: WindowReveal['fromSeq']): number
  onIpcRevealed(answer: RevealAnswer): void
}

/** A host that does not welcome the port within this long loses it. */
export const WELCOME_DEADLINE_MS = 10_000
/** An exit waits this long at most for the output before it. */
export const EXIT_WAIT_MS = 1_000

type Held =
  | { kind: 'write'; id: string; data: string; operator: boolean }
  | { kind: 'resize'; id: string; cols: number; rows: number }
  | { kind: 'flow'; id: string; paused: boolean }
  | { kind: 'reveal'; id: string; request: number; fromSeq: WindowReveal['fromSeq'] }

/** `ipc`: no link. `handshake`: a port is here, not welcomed. `cutting`: input held. `dropped`: back on IPC. */
type Mode = 'ipc' | 'handshake' | 'cutting' | 'active' | 'dropped'

export function createPreloadLink(deps: PreloadLinkDeps): PreloadLink {
  let mode: Mode = 'ipc'
  /** A port arrived in this document: from here output is deduplicated by offset. */
  let engaged = false
  let link = 0
  let port: PreloadPort | undefined
  let welcomeTimer: unknown
  const delivered = new Map<string, number>()
  const buffered: Extract<HostToWindow, { type: 'data' }>[] = []
  const held: Held[] = []
  const named = new Set<string>()
  const paused = new Set<string>()
  const waiting = new Map<string, { payload: LinkExitPayload; timer: unknown }>()
  const exited = new Set<string>()
  /** PTYs whose final screen has passed (S-5b). */
  const screened = new Set<string>()

  const post = (message: object): void =>
    port?.postMessage({ v: PTY_HOST_PROTOCOL_VERSION, ...message })

  /* ---- the delivery set (S-5b) ---- */

  /** The last set the page asked for, and the number of the last send of it. */
  let hidden: string[] | undefined
  let rev = 0
  // Before anything else, so main names this document to the host ahead of its first set.
  if (deps.doc !== undefined) deps.send('pty:doc', { doc: deps.doc })

  /**
   * The latest set, on the route in use. While a link cuts over it waits for the activation, and
   * every change of route sends it again, so a send lost with a route is made good.
   */
  function sendDelivery(): void {
    if (deps.doc === undefined || hidden === undefined || mode === 'cutting') return
    const set = { doc: deps.doc, rev: ++rev, hidden }
    if (mode === 'active') post({ type: 'setDelivery', ...set })
    else deps.send('pty:setDelivery', set)
  }

  function stopWelcome(): void {
    if (welcomeTimer !== undefined) deps.clearTimer(welcomeTimer)
    welcomeTimer = undefined
  }

  /* ---- reveal (S-5b) ---- */

  let requests = 0

  /** Numbered when it leaves, so it and the sets are in the order they were sent. */
  const numbered = (item: Extract<Held, { kind: 'reveal' }>): WindowReveal => ({
    id: item.id,
    request: item.request,
    fromSeq: item.fromSeq,
    doc: deps.doc!,
    rev: ++rev
  })

  /** An answer for another document's reveal never reaches the page. */
  function giveRevealed(answer: RevealAnswer): void {
    if (deps.doc === undefined || answer.doc !== deps.doc) return
    deps.deliverRevealed(answer)
    if (answer.request !== 0) return
    screened.add(answer.id)
    checkExit(answer.id)
  }

  /* ---- output ---- */

  function giveData(payload: LinkDataPayload): void {
    if (engaged) {
      if (payload.seq <= (delivered.get(payload.id) ?? 0)) return
      delivered.set(payload.id, payload.seq)
    }
    deps.deliverData(payload)
    if (waiting.has(payload.id)) checkExit(payload.id)
  }

  function giveExit(payload: LinkExitPayload): void {
    const pending = waiting.get(payload.id)
    if (pending) deps.clearTimer(pending.timer)
    waiting.delete(payload.id)
    // Behind a link, once per PTY: a second exit of the same id (the other route) is not shown again.
    if (engaged) {
      if (exited.has(payload.id)) return
      exited.add(payload.id)
    }
    deps.deliverExit(payload)
  }

  /** The exit still waits for the last screen. A park leaves no terminal to show it in. */
  const owesScreen = (payload: LinkExitPayload): boolean =>
    payload.catchUp === true && payload.reason !== 'park' && !screened.has(payload.id)

  /** The output before the exit is still in flight: only a link orders them apart. */
  const owesOutput = (payload: LinkExitPayload): boolean =>
    mode === 'active' &&
    payload.reason !== 'park' &&
    payload.seq !== undefined &&
    (delivered.get(payload.id) ?? 0) < payload.seq

  function checkExit(id: string): void {
    const pending = waiting.get(id)
    if (pending && !owesScreen(pending.payload) && !owesOutput(pending.payload)) {
      giveExit(pending.payload)
    }
  }

  /** Everything that was held back goes now, in the order it arrived. */
  function releaseExits(): void {
    for (const pending of [...waiting.values()]) {
      // A last screen comes by either route: that wait is not the lost link's.
      if (!owesScreen(pending.payload)) giveExit(pending.payload)
    }
  }

  function flushBuffered(contiguousOnly = false): void {
    // Ids whose buffered output starts beyond what was delivered: main's copy still owes the bytes in
    // between, so the rest of that id waits for the IPC route (it carries every byte, in order).
    const gapped = new Set<string>()
    for (const chunk of buffered.splice(0)) {
      if (contiguousOnly) {
        if (gapped.has(chunk.id)) continue
        const have = delivered.get(chunk.id) ?? 0
        if (chunk.seq <= have) continue
        // Not where this chunk starts: what a hidden PTY printed was never sent (S-5b).
        if (chunk.prev > have) {
          gapped.add(chunk.id)
          continue
        }
      }
      giveData({ id: chunk.id, data: chunk.data, seq: chunk.seq, fast: chunk.fast })
    }
  }

  /* ---- input ---- */

  const sendHeldOnPort = (item: Held): void => {
    if (item.kind === 'write') {
      post({ type: 'write', id: item.id, data: item.data, operator: item.operator })
    } else if (item.kind === 'resize') {
      post({ type: 'resize', id: item.id, cols: item.cols, rows: item.rows })
    } else if (item.kind === 'reveal') {
      post({ type: 'reveal', ...numbered(item) })
    } else {
      post({ type: 'flow', id: item.id, paused: item.paused })
    }
  }

  /** What `held` holds for named ids goes on the port, in held order; the rest keeps waiting. */
  function flushHeld(): void {
    const keep: Held[] = []
    for (const item of held.splice(0)) {
      if (named.has(item.id)) sendHeldOnPort(item)
      else keep.push(item)
    }
    held.push(...keep)
  }

  /** Back on IPC: the pauses first, then the held writes and resizes in held order. */
  function releaseHeldOnIpc(): void {
    // Main's own pause flag is whatever the IPC route last told it, which predates the cutover. A pause
    // the page lifted while the link was cutting over is held, so main must hear that resume now.
    const lastFlow = new Map<string, boolean>()
    for (const item of held) if (item.kind === 'flow') lastFlow.set(item.id, item.paused)
    for (const id of paused) deps.send('pty:flow:pause', id)
    for (const [id, isPaused] of lastFlow) if (!isPaused) deps.send('pty:flow:resume', id)
    for (const item of held.splice(0)) {
      if (item.kind === 'write') deps.send('pty:write', item.id, item.data, item.operator)
      else if (item.kind === 'resize') deps.send('pty:resize', item.id, item.cols, item.rows)
      else if (item.kind === 'reveal') deps.send('pty:reveal', numbered(item))
    }
  }

  function input(item: Held, ipc: () => void): void {
    if (mode === 'cutting') {
      held.push(item)
    } else if (mode === 'active') {
      if (named.has(item.id)) sendHeldOnPort(item)
      else held.push(item)
    } else {
      ipc()
    }
  }

  /* ---- the port ---- */

  function fromPort(from: PreloadPort, raw: unknown): void {
    if (from !== port) return
    const mismatch = versionError(raw)
    if (mismatch) {
      deps.log(`[pty-link] ${mismatch}`)
      const wasHandshake = mode === 'handshake'
      stopWelcome()
      from.close()
      if (wasHandshake) {
        mode = 'dropped'
        deps.send('pty:linkAbort', { link })
      } else {
        // Only this port is refused: the host is alive and the IPC route works. Show what the port
        // buffered where it continues the page, release held input in order, and tell main to relay again.
        flushBuffered(true)
        mode = 'dropped'
        releaseHeldOnIpc()
        sendDelivery()
        releaseExits()
        deps.send('pty:linkAbort', { link })
        deps.routeDropped?.()
      }
      return
    }
    const message = raw as HostToWindow
    switch (message.type) {
      case 'welcome':
        if (mode !== 'handshake') return
        stopWelcome()
        mode = 'cutting'
        deps.send('pty:cutover', { link, paused: [...paused] })
        return
      case 'data':
        if (mode === 'cutting' || mode === 'handshake') buffered.push(message)
        else giveData({ id: message.id, data: message.data, seq: message.seq, fast: message.fast })
        return
      case 'revealed': {
        const { type: _type, ...answer } = message
        giveRevealed(answer)
        return
      }
      case 'open':
        named.add(message.id)
        if (mode === 'active') flushHeld()
    }
  }

  /** The link ended while a page is looking at it. */
  function dropToIpc(reason: 'deadline' | 'hostLost'): void {
    stopWelcome()
    // A deadline leaves main alive and relaying: what the port buffered is shown only where it continues
    // what the page has. A lost host relays nothing more, so everything it buffered is shown.
    flushBuffered(reason === 'deadline')
    mode = 'dropped'
    if (reason === 'deadline') {
      releaseHeldOnIpc()
      try {
        port?.close()
      } catch {
        // already closed
      }
    } else {
      // The PTYs the held input was for are gone with the host.
      held.length = 0
    }
    sendDelivery()
    releaseExits()
    deps.routeDropped?.()
  }

  return {
    onPort(info, next) {
      const old = port
      port = next
      engaged = true
      mode = 'handshake'
      link = info.link
      // A new link closes the old port: what the old one buffered is shown first (where it continues the
      // page; the rest comes over IPC), so nothing it held is dropped.
      flushBuffered(true)
      // Input still held for the old link has no port to go to: it goes on IPC in order (a lost host
      // cleared it already, rightly). Input typed from now on follows on IPC until this link cuts over,
      // so the order holds.
      if (held.length > 0) releaseHeldOnIpc()
      named.clear()
      old?.close()
      stopWelcome()
      const mismatch = versionError({ v: info.v })
      if (mismatch) {
        deps.log(`[pty-link] ${mismatch}`)
        next.close()
        mode = 'dropped'
        deps.send('pty:linkAbort', { link })
        return
      }
      next.onMessage((raw) => fromPort(next, raw))
      // Back on IPC until this link cuts over.
      sendDelivery()
      post({ type: 'hello', link })
      welcomeTimer = deps.setTimer(() => {
        welcomeTimer = undefined
        if (mode !== 'handshake' || port !== next) return
        deps.log(`[pty-link] link ${link} was not welcomed in time`)
        next.close()
        mode = 'dropped'
        deps.send('pty:linkAbort', { link })
      }, WELCOME_DEADLINE_MS)
    },

    onLinkActive(message) {
      if (message.link !== link || (mode !== 'cutting' && mode !== 'active')) return
      mode = 'active'
      for (const entry of message.live) {
        named.add(entry.id)
        delivered.set(entry.id, Math.max(delivered.get(entry.id) ?? 0, entry.seq))
      }
      flushBuffered()
      flushHeld()
      sendDelivery()
      for (const id of [...waiting.keys()]) checkExit(id)
    },

    onLinkDown(message) {
      if (message.link !== link || mode === 'ipc' || mode === 'dropped') return
      dropToIpc(message.reason === 'deadline' ? 'deadline' : 'hostLost')
    },

    onIpcData(payload) {
      giveData(payload)
    },

    onIpcExit(payload) {
      if (!owesScreen(payload) && !owesOutput(payload)) {
        giveExit(payload)
        return
      }
      const timer = deps.setTimer(() => giveExit(payload), EXIT_WAIT_MS)
      waiting.set(payload.id, { payload, timer })
    },

    write(id, data, operator) {
      input({ kind: 'write', id, data, operator: operator === true }, () =>
        deps.send('pty:write', id, data, operator === true)
      )
    },

    resize(id, cols, rows) {
      input({ kind: 'resize', id, cols, rows }, () => deps.send('pty:resize', id, cols, rows))
    },

    pause(id) {
      paused.add(id)
      input({ kind: 'flow', id, paused: true }, () => deps.send('pty:flow:pause', id))
    },

    resume(id) {
      paused.delete(id)
      input({ kind: 'flow', id, paused: false }, () => deps.send('pty:flow:resume', id))
    },

    setDelivery(next) {
      hidden = [...next]
      sendDelivery()
    },

    reveal(id, fromSeq) {
      const request = ++requests
      if (deps.doc === undefined) return request
      // Sent again on a change of route, the set must not hide what was just asked for.
      if (hidden) hidden = hidden.filter((h) => h !== id)
      const item: Held = { kind: 'reveal', id, request, fromSeq }
      input(item, () =>
        deps.send('pty:reveal', numbered(item as Extract<Held, { kind: 'reveal' }>))
      )
      return request
    },

    onIpcRevealed(answer) {
      giveRevealed(answer)
    },

    forget(id) {
      if (hidden) hidden = hidden.filter((h) => h !== id)
      delivered.delete(id)
      named.delete(id)
      paused.delete(id)
      exited.delete(id)
      screened.delete(id)
      const pending = waiting.get(id)
      if (pending) deps.clearTimer(pending.timer)
      waiting.delete(id)
      for (let i = held.length - 1; i >= 0; i--) if (held[i]!.id === id) held.splice(i, 1)
    }
  }
}
