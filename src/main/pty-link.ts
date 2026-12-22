/**
 * Main's side of the PTY data port (spec 2026-12-09 typing path, S-4a). A _link_ is one data port
 * between the window's current document and the PTY host process: keystrokes and output go over
 * it without passing through main's event loop. Main keeps the output copy and the host's notes;
 * what it decides here is when a link is made, when it carries the traffic and when it ends.
 *
 * The link is the default on a utility host (`HARNU_PTY_HOST` not `0`): it is made unless
 * `HARNU_PTY_PORT=0`. With the switch at `0`, or in inline mode, no port is made and everything stays
 * on the IPC route, as in S-3b-2.
 *
 * A link, in order. Main makes it when the document has loaded and the host is ready, and sends
 * its two ends (`connectWindow` to the host, `pty:port` to the window). The preload and the host
 * greet each other on the port; the preload then sends `pty:cutover`, which main forwards; the host
 * answers `linkActive`, ordered with the output copy, and main relays `pty:data` for every chunk
 * before it and none after. A link ends with its document, with a lost host, or at the cutover
 * deadline, which drops the link and never touches the host.
 *
 * No electron import here: the shell (`registerPtyLink`) gets what it needs from `index.ts`.
 */
import {
  PTY_HOST_PROTOCOL_VERSION,
  ptyHideEnabled,
  ptyHostEnabled,
  type DeliverySet,
  type RevealAnswer,
  type WindowReveal,
  type LiveEntry
} from './pty-host/protocol'
import type { LinkEvent } from './pty-host/client'
import type { TerminalRegistry } from './terminal-registry'
import type { TypingSignal } from '../shared/operator-input'

/** A host that sends no `linkActive` this long after the cutover loses its link, not its life. */
export const CUTOVER_DEADLINE_MS = 10_000

/** Whether this run makes data links at all: on a utility host, unless `HARNU_PTY_PORT=0` (S-4b). */
export function ptyPortEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ptyHostEnabled(env) && env.HARNU_PTY_PORT !== '0'
}

/** What main needs of the window: its two ways to speak to the page. */
export interface LinkWindow {
  send(channel: string, payload: unknown): void
  postMessage(channel: string, payload: unknown, transfer: unknown[]): void
}

export interface PtyLinkDeps {
  enabled(): boolean
  isHostReady(): boolean
  window(): LinkWindow | null
  /** A new channel: the end the host keeps and the end the page gets. */
  makeChannel(): { hostEnd: unknown; windowEnd: unknown }
  host: {
    connectWindow(link: number, port: unknown): void
    cutover(link: number, paused: string[]): void
    disconnectWindow(link: number): void
    /** The window's document, or null once it is gone (S-5b): its delivery set ends with it. */
    setDocument?(doc: string | null): void
  }
  /** The renderer's pause belongs to the document that sent it, so it ends with it. */
  clearRendererPauses(): void
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(timer: unknown): void
  /** Runs `fn` after what is already queued has been read, once. */
  yieldOnce(fn: () => void): void
  log(message: string): void
}

export interface PtyLink {
  /** The main frame finished loading: a new document, so a new link. */
  documentLoaded(): void
  /** The host is up (first start or a restart): a loaded document gets a link to it. */
  hostReady(): void
  /** The host is gone; said before the exits of the PTYs it held. */
  hostLost(): void
  /** The document was replaced or destroyed. Not a blocked or same-document navigation. */
  documentGone(): void
  /** `pty:cutover` from the preload: forwarded to the host, and the deadline starts. */
  onCutover(link: number, paused: string[]): void
  /** `pty:linkAbort` from the preload: it gave up on a link before any switch. */
  onAbort(link: number): void
  /** The host's activation. */
  onLinkActive(link: number, live: LiveEntry[]): void
  /** Whether `pty:data` goes over IPC: until a link is active, and again after it ends. */
  relaysData(): boolean
  currentLink(): number | undefined
}

interface Current {
  link: number
  active: boolean
  deadline?: unknown
}

export function createPtyLink(deps: PtyLinkDeps): PtyLink {
  let counter = 0
  let current: Current | undefined
  let loaded = false

  function stopDeadline(): void {
    if (current?.deadline !== undefined) deps.clearTimer(current.deadline)
    if (current) current.deadline = undefined
  }

  /** Ends the current link. `window`: what the page is told, if anything. */
  function end(window?: { reason: 'deadline' | 'hostLost' }): void {
    const ended = current
    if (!ended) return
    stopDeadline()
    current = undefined
    if (window) deps.window()?.send('pty:linkDown', { link: ended.link, reason: window.reason })
  }

  function make(): void {
    if (!deps.enabled() || !deps.isHostReady()) return
    const window = deps.window()
    if (!window) return
    // The app has one window, so at most one link is live: a new one disconnects the old first.
    if (current) {
      deps.host.disconnectWindow(current.link)
      end()
    }
    const link = ++counter
    const { hostEnd, windowEnd } = deps.makeChannel()
    current = { link, active: false }
    deps.host.connectWindow(link, hostEnd)
    window.postMessage('pty:port', { v: PTY_HOST_PROTOCOL_VERSION, link }, [windowEnd])
  }

  function dropAtDeadline(link: number): void {
    // A `linkActive` queued behind a stall is read first.
    deps.yieldOnce(() => {
      if (current?.link !== link || current.active) return
      deps.log(
        `[pty-link] link ${link} got no linkActive within ${CUTOVER_DEADLINE_MS} ms and is dropped; the host keeps running`
      )
      deps.host.disconnectWindow(link)
      end({ reason: 'deadline' })
    })
  }

  return {
    documentLoaded() {
      loaded = true
      make()
    },
    hostReady() {
      if (loaded) make()
    },
    hostLost() {
      end({ reason: 'hostLost' })
    },
    documentGone() {
      loaded = false
      if (current) {
        deps.host.disconnectWindow(current.link)
        end()
      }
      // Every PTY is delivered again, until the next document sends a set of its own.
      deps.host.setDocument?.(null)
      deps.clearRendererPauses()
    },
    onCutover(link, paused) {
      if (current?.link !== link || current.deadline !== undefined || current.active) return
      deps.host.cutover(link, paused)
      current.deadline = deps.setTimer(() => dropAtDeadline(link), CUTOVER_DEADLINE_MS)
    },
    onAbort(link) {
      if (current?.link !== link) return
      deps.host.disconnectWindow(link)
      end()
    },
    onLinkActive(link, live) {
      // Late for a link already dropped or replaced: ignored, as is everything of that link.
      if (current?.link !== link || current.active) return
      stopDeadline()
      current.active = true
      // The host holds the renderer's pauses from the cutover on; main's own flag is no longer theirs.
      deps.clearRendererPauses()
      deps.window()?.send('pty:linkActive', { link, live })
    },
    relaysData: () => current?.active !== true,
    currentLink: () => current?.link
  }
}

/** A delivery set as the preload sends it on IPC, or null for anything else. */
function deliverySetOf(payload: unknown): DeliverySet | null {
  const set = payload as { doc?: unknown; rev?: unknown; hidden?: unknown } | null
  if (typeof set?.doc !== 'string' || typeof set.rev !== 'number') return null
  if (!Array.isArray(set.hidden)) return null
  return {
    doc: set.doc,
    rev: set.rev,
    hidden: set.hidden.filter((id): id is string => typeof id === 'string')
  }
}

/** A `pty:reveal` of the page, or nothing when it is not one. */
function revealOf(payload: unknown): WindowReveal | undefined {
  const value = payload as Partial<WindowReveal> | null
  if (!value) return undefined
  const { id, request, fromSeq, doc, rev } = value
  if (typeof id !== 'string' || typeof doc !== 'string') return undefined
  if (typeof request !== 'number' || typeof rev !== 'number') return undefined
  if (typeof fromSeq !== 'number' && fromSeq !== 'none' && fromSeq !== 'live') return undefined
  return { id, request, fromSeq, doc, rev }
}

/** Gives the link the host's word on it: the activation, and the host being lost. */
export function connectLinkToHost(
  host: { onLink(listener: (event: LinkEvent) => void): void },
  link: PtyLink
): void {
  host.onLink((event) => {
    if (event.type === 'active') link.onLinkActive(event.link, event.live)
    else link.hostLost()
  })
}

/** What a navigation event says about the document: replaced for good, or kept. */
export interface NavigationDetails {
  isMainFrame: boolean
  isSameDocument: boolean
  url: string
}

/**
 * Whether a navigation replaces the renderer document: a main-frame, not same-document navigation
 * to the renderer's own URL. A navigation main blocks (a dropped file, a redirect) leaves the
 * document and its xterms as they are.
 */
export function isRendererNavigation(
  details: NavigationDetails,
  isRendererUrl: (url: string) => boolean
): boolean {
  return details.isMainFrame && !details.isSameDocument && isRendererUrl(details.url)
}

interface Emitter {
  on(event: string, listener: (...args: never[]) => void): unknown
}

/**
 * Binds a window's events to its link. `did-finish-load` makes one; a replaced or destroyed
 * document, a gone render process and a closed window end it. The window's `close` is not
 * listened to: the quit guard can cancel it.
 */
export function watchLinkWindow(
  contents: Emitter,
  win: Emitter,
  link: PtyLink,
  isRendererUrl: (url: string) => boolean
): void {
  contents.on('did-finish-load', () => link.documentLoaded())
  contents.on('render-process-gone', () => link.documentGone())
  contents.on('destroyed', () => link.documentGone())
  contents.on('did-start-navigation', ((details: NavigationDetails) => {
    if (isRendererNavigation(details, isRendererUrl)) link.documentGone()
  }) as (...args: never[]) => void)
  win.on('closed', () => link.documentGone())
}

/* ---- The live-check probe ----------------------------------------------------------------------- */

/**
 * Compiled in only by a build with `VITE_HARNU_ECHO_PROBE=1` (the same switch as the renderer's echo
 * probe): what main heard of the data port, for the live check that main is out of the typing path.
 * It reads `globalThis.__harnuPtyLinkProbe` over the main inspector; any other build drops it.
 */
declare global {
  interface ImportMetaEnv {
    readonly VITE_HARNU_ECHO_PROBE?: string
  }
}
const PROBE = import.meta.env.VITE_HARNU_ECHO_PROBE === '1'

export interface PtyLinkProbe {
  /** The host's notes of writes that went on the port, newest last (2,000 at most). */
  wrote: { id: string; data: string; operator: boolean; at: number }[]
  /** `pty:data` messages main relayed over IPC, per PTY. */
  relayed: Record<string, number>
  /** Chunks of main's output copy, per PTY, as the host stamped them for the window (S-5b). */
  copy: Record<string, { delivered: number; hidden: number }>
}

const probe: PtyLinkProbe = { wrote: [], relayed: {}, copy: {} }
if (PROBE) (globalThis as { __harnuPtyLinkProbe?: PtyLinkProbe }).__harnuPtyLinkProbe = probe

/** Main relayed one `pty:data` of `id` over IPC. */
export function probeRelayed(id: string): void {
  if (PROBE) probe.relayed[id] = (probe.relayed[id] ?? 0) + 1
}

/** One chunk of `id` reached main's copy, delivered to the window or not. */
export function probeCopied(id: string, delivered: boolean): void {
  if (!PROBE) return
  const count = (probe.copy[id] ??= { delivered: 0, hidden: 0 })
  if (delivered) count.delivered++
  else count.hidden++
}

/** The host posted a note of a write that went on the port. */
export function probeWrote(id: string, data: string, operator: boolean, at: number): void {
  if (!PROBE) return
  probe.wrote.push({ id, data, operator, at })
  if (probe.wrote.length > 2000) probe.wrote.shift()
}

/* ---- What main does with the host's notes ------------------------------------------------------- */

/**
 * What `pty:write` records, shared with the note the host posts for a write that went on the port:
 * the registry's stamp, the operator-typing signal and the time of the last Ctrl+C, all at `at`,
 * the time the host accepted the write.
 */
export function applyWriteNote(
  ctx: {
    registry: Pick<TerminalRegistry, 'hasPty' | 'noteOperatorWrite'>
    typing: Pick<TypingSignal, 'note'>
    rec: { lastCtrlCAt?: number }
  },
  id: string,
  data: string,
  at: number
): void {
  // A registered terminal remembers when the operator last typed; every other PTY pays one lookup.
  if (ctx.registry.hasPty(id)) ctx.registry.noteOperatorWrite(id, data, at)
  // The background completion of head-only sessions runs only while the operator is not typing.
  ctx.typing.note(data, at)
  if (data.includes('\x03')) ctx.rec.lastCtrlCAt = at
}

/** What `pty:resize` records before the resize itself: the size asked for, at once. */
export function applyResizeNote(
  ctx: {
    registry: Pick<TerminalRegistry, 'hasPty' | 'noteResize'>
    rec: { cols: number; rows: number }
  },
  id: string,
  cols: number,
  rows: number
): { cols: number; rows: number } {
  const safe = { cols: Math.max(1, cols), rows: Math.max(1, rows) }
  ctx.rec.cols = safe.cols
  ctx.rec.rows = safe.rows
  if (ctx.registry.hasPty(id)) ctx.registry.noteResize(id, safe.cols, safe.rows)
  return safe
}

/* ---- The electron shell ------------------------------------------------------------------------- */

export interface PtyLinkShell {
  ipcMain: { on(channel: string, listener: (event: unknown, payload: unknown) => void): unknown }
  MessageChannelMain: new () => { port1: unknown; port2: unknown }
  getWindow(): {
    isDestroyed(): boolean
    webContents: { send(channel: string, payload: unknown): void; postMessage(...a: never[]): void }
  } | null
  host: PtyLinkDeps['host'] & {
    onLink(listener: (event: LinkEvent) => void): void
    setDelivery?(set: DeliverySet): void
    reveal?(message: WindowReveal): void
    onRevealed?(listener: (answer: RevealAnswer) => void): void
  }
  isHostReady(): boolean
  clearRendererPauses(): void
}

let appLink: PtyLink | undefined

/** Whether `pty:data` still goes through main for this chunk (always, with no link). */
export const relaysPtyData = (): boolean => appLink?.relaysData() ?? true

/** The app's link: the handlers of the preload's two messages, and the link itself. */
export function registerPtyLink(shell: PtyLinkShell): PtyLink {
  const link = createPtyLink({
    enabled: () => ptyPortEnabled(),
    isHostReady: shell.isHostReady,
    window: () => {
      const win = shell.getWindow()
      if (!win || win.isDestroyed()) return null
      return {
        send: (channel, payload) => win.webContents.send(channel, payload),
        postMessage: (channel, payload, transfer) =>
          (win.webContents.postMessage as (c: string, p: unknown, t: unknown[]) => void)(
            channel,
            payload,
            transfer
          )
      }
    },
    makeChannel: () => {
      const channel = new shell.MessageChannelMain()
      return { hostEnd: channel.port1, windowEnd: channel.port2 }
    },
    host: shell.host,
    clearRendererPauses: shell.clearRendererPauses,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    yieldOnce: (fn) => void setImmediate(fn),
    log: (message) => console.warn(message)
  })
  connectLinkToHost(shell.host, link)
  const linkOf = (payload: unknown): number | undefined => {
    const value = (payload as { link?: unknown } | null)?.link
    return typeof value === 'number' ? value : undefined
  }
  shell.ipcMain.on('pty:cutover', (_e, payload) => {
    const id = linkOf(payload)
    if (id === undefined) return
    const paused = (payload as { paused?: unknown }).paused
    link.onCutover(
      id,
      Array.isArray(paused) ? paused.filter((v): v is string => typeof v === 'string') : []
    )
  })
  shell.ipcMain.on('pty:linkAbort', (_e, payload) => {
    const id = linkOf(payload)
    if (id !== undefined) link.onAbort(id)
  })
  // Hidden terminals get no output (S-5b), unless `HARNU_PTY_HIDE=0` (S-5c).
  if (ptyHideEnabled()) {
    shell.ipcMain.on('pty:doc', (_e, payload) => {
      const doc = (payload as { doc?: unknown } | null)?.doc
      if (typeof doc === 'string') shell.host.setDocument?.(doc)
    })
    shell.ipcMain.on('pty:setDelivery', (_e, payload) => {
      const set = deliverySetOf(payload)
      if (set) shell.host.setDelivery?.(set)
    })
    // A reveal asked over IPC, and its answer back the same way.
    shell.ipcMain.on('pty:reveal', (_e, payload) => {
      const reveal = revealOf(payload)
      if (reveal) shell.host.reveal?.(reveal)
    })
    shell.host.onRevealed?.((answer) => {
      const win = shell.getWindow()
      if (win && !win.isDestroyed()) win.webContents.send('pty:revealed', answer)
    })
  }
  appLink = link
  return link
}
