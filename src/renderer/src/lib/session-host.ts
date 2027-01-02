/**
 * The live session terminals, shared by every `TerminalPane` host (tabs shell S-2).
 *
 * Everything here used to be module state of `TerminalPane.vue`: the cache of live terminals, the
 * create dedup, the background boot queue (BUG-23), the wake queue (T215), re-adoption after a
 * reload (I4/I5), the agent pre-prompt injection gate and its watchdog, and the close / reload /
 * park / migrate handlers. It lives in a plain module so it no longer depends on one component
 * instance being mounted (BUG-103), and so more than one host can show sessions from the same set.
 *
 * Detach-not-dispose: switching what a host shows moves `term.element` between hosts; the
 * Terminal and its PTY keep running. Full teardown happens only on an explicit close, a reload of
 * the session, a park, or app quit (main's `killAllPtys`).
 *
 * Nothing here touches `window.api` or a store at import time: `installSessionHost()` wires the
 * subscriptions once, lazily, from the first host's setup.
 */
import { effectScope, nextTick, shallowReactive, watch } from 'vue'
import { Terminal } from '@xterm/xterm'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { ImageAddon } from '@xterm/addon-image'
import { liveTerminalPtyId, registerLivePtyResolver } from './live-pty-resolver'
import { operatorInput } from './operator-input'
import { createKeyProvenance } from './key-provenance'
import { resizeWhenShown, trackShown, whenFitted } from './terminal-shown'
import { resetKeepingPlace } from './terminal-reading-place'
import {
  hideUnconsumed,
  createPtyStream,
  forgetPty,
  holdDelivery,
  type HeldChunk,
  type PtyStream
} from './pty-delivery'
import {
  acquireGpuRenderer,
  releaseGpuRenderer,
  type GpuRendererState
} from './terminal-gpu-renderer'
import { useSessionsStore } from '../stores/sessions'
import { getMcpApi } from '../stores/command-dispatch'
import { resolveSpawnSpec } from '../components/spawn-spec'
import { useThemeStore } from '../stores/theme'
import { useUiStore } from '../stores/ui'
import { usePrStackStore } from '../stores/pr-stack'
import { parseGithubPrUrl } from '../../../main/github-remote'
import { displayAlias } from '../components/folder-alias'
import { DEFAULT_TERMINAL_FONT_SIZE, useSettingsStore } from '../stores/settings'
import { registerFocusedPane, unregisterFocusedPane } from '../composables/useTerminalFocus'
import {
  ensureTerminalFontLoaded,
  measureCells,
  measureXtermCells,
  type CellDims
} from './terminalMetrics'
import { publishTerminalLooks, themeFromCss } from './terminalTheme'
import { silenceTerminalQueries } from './terminal-query-silencer'
import { dedupeAfterSeq } from './adoptDedupe'
import { shouldDisposeOnPark } from './adopt-pty'
import { installTerminalKeymap } from './terminalKeymap'
import { registerWriter, unregisterWriter } from './terminal-bus'
import { pasteAndSubmit } from '../components/prompt-inject'
import { isSpawnRefused } from './cloud-session'
import { refusalText } from './automations-view'
import {
  acquireInjectionTargetWithRetry,
  createInjectGate,
  isComposerReadyHook
} from '../components/prompt-inject-gate'
import { injectionVerdict } from '../stores/injection-watchdog'
import { injectionLedger } from '../stores/injection-ledger'
import { registerFileLinkProvider } from './terminal-file-links'
import { useHelpersStore } from '../stores/helpers'
import { useClientsStore } from '../stores/clients'
import { unsupportedText } from './client-choice'
import { i18n } from '../i18n'
import { hostViews, sessionsOnScreen } from './visible-sessions'
import { TERMINAL_LINE_HEIGHT } from './terminal-line-height'
import { drawnRowHeight, estimateRowHeight, type SessionBoot } from './boot-light'

/**
 * Per-session live state. The Terminal, its PTY and its IPC cleanups stay alive even when the
 * session is not in the DOM. The ResizeObserver watches the host the terminal is attached to;
 * a detached terminal observes nothing and re-measures when it is attached again.
 */
interface LiveTerminal {
  /** Logical session key this terminal is registered under. Updated on migrate. */
  sessionId: string
  term: Terminal
  ptyId: string
  cleanups: Array<() => void>
  resizeObserver: ResizeObserver | null
  resizeTimer: ReturnType<typeof setTimeout> | null
  /**
   * Renderer-side backpressure (T-3.6): bytes handed to `term.write(data, cb)` whose parser
   * callback has not fired yet. Over `HIGH_WATERMARK` main pauses the PTY; under
   * `LOW_WATERMARK` it resumes.
   */
  pendingBytes: number
  paused: boolean
  /** Disposer of the focus listeners; `null` while detached (T-4.5). */
  focusCleanup: (() => void) | null
  /** While non-null (adoption, I4) live chunks queue here so the replayed scrollback lands first. */
  adoptQueue: { data: string; seq: number }[] | null
  /** The end offset of the replay this terminal adopted (-1: none): a chunk at or below it is painted. */
  replayFloor: number
  /** Screen detection (A2): only a folder terminal snapshots its screen. */
  screenMode: boolean
  /** Latest OSC title seen — the classifier's title signal. */
  lastTitle: string | null
  /** Debounce handle for the bottom-buffer snapshot. */
  snapshotTimer: ReturnType<typeof setTimeout> | null
  /**
   * Set when the process exits on its own (BUG-24). The entry stays cached so its scrollback
   * stays viewable; a respawn attempt disposes it instead of re-attaching it.
   */
  dead: boolean
  /** S-5b: how this terminal gets output when it can be hidden; null when it cannot. */
  stream: PtyStream | null
  /** The host's grid is being given to xterm: the PTY is not told. */
  sizing: boolean
  /** WebGL renderer slot (BUG-267): held only while attached. */
  gpu: GpuRendererState['gpu']
  /** The host this terminal's element is in, or null while detached. */
  hostId: string | null
  /** The pane-focus id its focus listeners report (the host's region). */
  focusRegionId: string
}

/** How a host takes part in the shared set. */
export interface HostOptions {
  /** The pane-focus region id its terminals report when they own DOM focus. */
  focusRegionId: string
  /** The host background boots and re-adoption open into (the main terminal pane). */
  primary?: boolean
  /** Whether another view sits over it right now (see {@link setHostCovered}). */
  covered?: boolean
}

/**
 * A place a session terminal can be shown. A host wants at most one session; a session is
 * attached in at most one host, the one that asked for it last.
 */
interface Host {
  id: string
  el: HTMLElement
  focusRegionId: string
  primary: boolean
  /** The session this host asks to show, or null. */
  want: string | null
  /** When it asked (a counter, not a clock): the latest asker of a session wins it. */
  askedAt: number
  /** Another view sits over it: its session is on screen but not visible. */
  covered: boolean
}

/** Every live terminal, keyed by session id. */
const liveTerminals = new Map<string, LiveTerminal>()

/**
 * A create in flight: its launch can take seconds, and its row can go away meanwhile. A close marks
 * it: it then starts nothing, and kills what main answers.
 */
interface PendingCreate {
  closed: boolean
  done: Promise<LiveTerminal | undefined>
  /** The id main knows the launch by. */
  launchedAs: string
  /** The id its row took while it started (T545 F5). */
  movedTo?: string
  /** T545 stp-11: main's ticket, when this is the start it asked for. */
  agentStart?: string
}

/** In-flight creates, keyed by session id, so two shows of one id never spawn two PTYs (I1). */
const creatingTerminals = new Map<string, PendingCreate>()

/** Every registered host, by id. */
const hosts = new Map<string, Host>()
let askCounter = 0

/** One-shot re-adoption guard (I4/I5): only a real renderer reload runs `doReadopt` for real. */
let readoptPromise: Promise<void> | null = null

/**
 * Background boot queue (BUG-23): ids that must boot a PTY regardless of selection. Drained
 * SERIALLY by `drainBgBoot`, so concurrent creates never race on the host.
 */
const bgBootQueue: string[] = []
let bgBootRunning = false

/**
 * T215: ids in {@link bgBootQueue} that came from `session.wake`. The drain lets them past the
 * synthetic guard (a parked session is a real one) and stamps the spawn `wakeGesture:
 * 'peer-message'`, so the park ledger records that an agent woke it.
 */
const wakeIds = new Set<string>()

let installed = false

/**
 * The boot of each CLI session that had to start a process, by session id: what the boot light
 * reads. Shallow, so a change sets a new object and never mutates the old one.
 */
const boots = shallowReactive(new Map<string, SessionBoot>())
let bootCounter = 0

/** The boot record of a session, or undefined when nothing was ever booted for it. */
export function sessionBoot(sessionId: string | null): SessionBoot | undefined {
  return sessionId ? boots.get(sessionId) : undefined
}

/**
 * Record that `sessionId` starts booting, when there is a CLI to wait for: a shell prints at once
 * and a refused session starts nothing. Returns the boot's id.
 */
function startBoot(sessionId: string): number | undefined {
  const entry = useSessionsStore().allSessions.find((s) => s.sessionId === sessionId)
  const { kind } = resolveSpawnSpec(entry, sessionId)
  if (kind === 'shell' || isSpawnRefused(entry)) {
    boots.delete(sessionId)
    return undefined
  }
  const id = ++bootCounter
  const size = useSettingsStore().terminalFontSize
  const rowHeight = estimateRowHeight(size, window.devicePixelRatio || 1)
  boots.set(sessionId, { id, done: false, rowHeight })
  return id
}

/** A boot by its own id, under the session id it has now. */
function bootById(bootId: number): [string, SessionBoot] | undefined {
  for (const entry of boots) if (entry[1].id === bootId) return entry
  return undefined
}

/** End a boot. Found by its own id, so it still works after the session id changed. */
function endBoot(bootId: number | undefined): void {
  if (bootId === undefined) return
  const [sessionId, boot] = bootById(bootId) ?? []
  if (sessionId !== undefined && boot && !boot.done) boots.set(sessionId, { ...boot, done: true })
}

/**
 * While the boot lasts, keep its row height at what `t` draws: the skeleton's lines sit on those rows, and a
 * zoom or another screen changes them. Returns the read, for the moment the terminal is first sized.
 */
function followRowHeight(bootId: number | undefined, t: Terminal): () => void {
  if (bootId === undefined) return () => {}
  const read = (): void => {
    const [sessionId, boot] = bootById(bootId) ?? []
    // Over: nothing follows the terminal, and the fading lines stay where they are.
    if (sessionId === undefined || !boot || boot.done) return drawing?.dispose()
    const rowHeight = drawnRowHeight(t)
    if (rowHeight !== null && rowHeight !== boot.rowHeight) {
      boots.set(sessionId, { ...boot, rowHeight })
    }
  }
  const drawing = t.onRender?.(read)
  return read
}

/**
 * The PTY id of a session's live terminal, or null when it has none (never opened, closed, or
 * exited on its own). Lets a non-PTY pane address a session's terminal without the cache.
 */
export function livePtyIdFor(sessionKey: string): string | null {
  return liveTerminalPtyId(liveTerminals.get(sessionKey))
}
// Stores that deliver text to a session ask for the PTY through this registration.
registerLivePtyResolver(livePtyIdFor)

/**
 * A park is a resource decision, not a lifecycle outcome (BUG-70 §3.3): only a natural exit
 * paints `[session ended]` and flips the task-state dot. An absent reason still means natural.
 */
export function shouldMarkExited(reason?: 'natural' | 'park'): boolean {
  return reason !== 'park'
}

/** Bottom rows of the live screen to snapshot for screen detection (A2). */
const SCREEN_SNAPSHOT_LINES = 30
/** Debounce after output settles before snapshotting. */
const SCREEN_SNAPSHOT_DEBOUNCE_MS = 200

/** Renderer backpressure watermarks (T-3.6, findings/04 §6). */
const HIGH_WATERMARK = 1024 * 1024
const LOW_WATERMARK = 256 * 1024

const utf8Encoder = new TextEncoder()
function byteLength(s: string): number {
  return utf8Encoder.encode(s).length
}

/**
 * Echo probe (spec 2026-12-09 typing path, S-1): `performance` marks for each operator key and for
 * each echo token the terminal has parsed, which `scripts/dev/echo-latency-live.mjs` pairs by number.
 * Compiled in only by a build with `VITE_HARNU_ECHO_PROBE=1`; any other build drops it as dead code.
 */
const ECHO_PROBE = import.meta.env.VITE_HARNU_ECHO_PROBE === '1'
/** `ESC ] 7777 ; <n> BEL`, the reply of `tests/fixtures/echo-token.mjs`. */
// eslint-disable-next-line no-control-regex
const ECHO_TOKEN = /\x1b\]7777;(\d+)\x07/g
/** Operator keys marked so far, per PTY. */
const probedKeys = /* @__PURE__ */ new Map<string, number>()

function markKey(ptyId: string): void {
  const n = (probedKeys.get(ptyId) ?? 0) + 1
  probedKeys.set(ptyId, n)
  performance.mark(`harnu-key:${ptyId}:${n}`)
}

function markEchoes(ptyId: string, chunk: string): void {
  for (const token of chunk.matchAll(ECHO_TOKEN)) {
    performance.mark(`harnu-echo:${ptyId}:${token[1]}`)
  }
}

/**
 * The last lines a session's terminal holds, for the packaged smoke (AC-44): a canvas renderer
 * gives the page no text to read. Null for a session with no terminal.
 */
function screenText(sessionId: string): string | null {
  const buffer = liveTerminals.get(sessionId)?.term.buffer.active
  if (!buffer) return null
  const lines: string[] = []
  for (let y = Math.max(0, buffer.length - 200); y < buffer.length; y++) {
    lines.push(buffer.getLine(y)?.translateToString(true) ?? '')
  }
  return lines.join('\n')
}

function clearResizeTimer(live: LiveTerminal): void {
  if (live.resizeTimer) {
    clearTimeout(live.resizeTimer)
    live.resizeTimer = null
  }
}

// WebLinksAddon's default handler calls `window.open()` with no URL, which Electron's
// `setWindowOpenHandler` denies; route through the main process instead.
function openTerminalLink(event: MouseEvent, uri: string): void {
  // Option+click on a PR link may route to the PR Stack canvas; a plain click opens the browser.
  if (event.altKey) {
    void openPrLinkOrExternal(uri)
    return
  }
  void window.api.shellOpenExternal(uri)
}

/**
 * Option+click on a link to an OPEN pull request of this session's repo shows that card on the
 * PR Stack canvas (opt-in). Anything else falls back to the browser, so the click is never lost.
 */
async function openPrLinkOrExternal(uri: string): Promise<void> {
  try {
    const sessions = useSessionsStore()
    const prStack = usePrStackStore()
    const folderPath = sessions.activeFolderPath
    if (folderPath && parseGithubPrUrl(uri)) {
      const prefs = await prStack.ensurePrefs()
      if (prefs?.openPrLinksInCanvas === true) {
        const pr = parseGithubPrUrl(uri)!
        const known = prStack.holdsOpenPr(folderPath, pr.number)
        const resolved = known
          ? { prNumber: pr.number }
          : await window.api.prStackResolveLink(folderPath, uri)
        if (resolved) {
          const folder = sessions.findFolderByPath(folderPath)
          const label = folder
            ? displayAlias(folder, sessions.aliasFromBranchPaths.has(folder.path))
            : (folderPath.split('/').filter(Boolean).pop() ?? folderPath)
          prStack.focusPr(resolved.prNumber, folderPath)
          useUiStore().openPrStack(folderPath, label)
          return
        }
      }
    }
  } catch {
    /* fall through to the browser */
  }
  void window.api.shellOpenExternal(uri)
}

/**
 * Option+click a path printed in the transcript reveals it in the Explorer pane of the active
 * folder, which is both the confinement root and the cwd relative paths resolve against.
 */
function fileLinkContext(): Parameters<typeof registerFileLinkProvider>[1] {
  const sessions = useSessionsStore()
  return {
    root: () => sessions.activeFolderPath ?? '',
    cwd: () => sessions.activeFolderPath ?? '',
    resolve: (root, cwd, candidates) => window.api.explorerResolve(root, cwd, candidates),
    onReveal: (path) => {
      const wt = sessions.activeFolderPath
      if (!wt) return
      useHelpersStore().revealInExplorer(wt, wt, path)
    }
  }
}

/** The xterm options every session terminal is built with. */
function newTerminal(): Terminal {
  const settings = useSettingsStore()
  const t = new Terminal({
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim(),
    fontSize: settings.terminalFontSize,
    lineHeight: TERMINAL_LINE_HEIGHT,
    cursorBlink: true,
    allowTransparency: false,
    // Option+click is Harnu's "reveal this path" gesture; xterm's default would also move the
    // cursor with escape sequences that land in Claude's composer.
    altClickMovesCursor: false,
    // ...and a mouse-tracking TUI would also receive the click and open the URL a second time.
    macOptionClickForcesSelection: true,
    // OSC 8 hyperlinks bypass WebLinksAddon; xterm's default handler is denied by Electron.
    linkHandler: { activate: openTerminalLink },
    scrollback: 10000,
    theme: themeFromCss()
  })
  t.loadAddon(new WebLinksAddon(openTerminalLink))
  t.loadAddon(new ImageAddon())
  // After the addons: the PTY host answers every query, this terminal none.
  silenceTerminalQueries(t)
  return t
}

/**
 * The bottom `n` rows of a terminal's LIVE screen (scroll-independent), the input to the
 * main-side screen detector (A2).
 */
function readBottomLines(t: Terminal, n: number): string[] {
  const buf = t.buffer.active
  const end = Math.min(buf.length - 1, buf.baseY + t.rows - 1)
  if (end < 0) return []
  const start = Math.max(0, end - n + 1)
  const out: string[] = []
  for (let i = start; i <= end; i++) {
    const line = buf.getLine(i)
    out.push(line ? line.translateToString(true) : '')
  }
  return out
}

/** Debounced bottom-buffer snapshot for a screen-mode terminal; runs attached or not. */
function scheduleScreenSnapshot(live: LiveTerminal): void {
  if (live.snapshotTimer) clearTimeout(live.snapshotTimer)
  live.snapshotTimer = setTimeout(() => {
    live.snapshotTimer = null
    try {
      window.api.paneScreenSnapshot({
        sessionId: live.sessionId,
        lines: readBottomLines(live.term, SCREEN_SNAPSHOT_LINES),
        title: live.lastTitle
      })
    } catch {
      /* IPC gone / terminal disposed mid-debounce — drop this snapshot */
    }
  }, SCREEN_SNAPSHOT_DEBOUNCE_MS)
}

/**
 * Bind `focusin` / `focusout` on the xterm element so the shared `terminalFocused` set says
 * whether a terminal owns DOM focus (⌘W backs off while it does, T-4.5). They bubble from
 * xterm's hidden textarea. Returns the disposer.
 */
function installFocusListeners(live: LiveTerminal): (() => void) | null {
  const el = live.term.element
  if (!el) return null
  const region = live.focusRegionId
  const onFocusIn = (): void => registerFocusedPane(region)
  const onFocusOut = (): void => unregisterFocusedPane(region)
  el.addEventListener('focusin', onFocusIn)
  el.addEventListener('focusout', onFocusOut)
  return () => {
    el.removeEventListener('focusin', onFocusIn)
    el.removeEventListener('focusout', onFocusOut)
  }
}

/** Keep the grid sized to `host`, with the trailing 150 ms debounce of T-3.3. */
function attachResizeObserver(live: LiveTerminal, host: HTMLElement): void {
  if (live.resizeObserver) {
    live.resizeObserver.disconnect()
    live.resizeObserver = null
  }
  clearResizeTimer(live)
  live.resizeObserver = new ResizeObserver(() => {
    clearResizeTimer(live)
    live.resizeTimer = setTimeout(() => {
      live.resizeTimer = null
      refitToRenderer(live, host)
    }, 150)
  })
  live.resizeObserver.observe(host)
}

/**
 * Create a brand-new live terminal for `sessionId`, opened into `host`: measure, spawn the PTY,
 * wire data / exit / input / resize. `term.open()` is one-shot per Terminal; later attaches
 * move `term.element`.
 */
/**
 * The one create of `sessionId`, started when none is running. One whose row was closed still has to
 * answer, and be killed, before the next starts: main would answer the next with that doomed PTY.
 */
function createOnce(
  sessionId: string,
  into: Host,
  wakeGesture?: 'select' | 'peer-message'
): Promise<LiveTerminal | undefined> {
  const prior = creatingTerminals.get(sessionId)
  if (prior && !prior.closed) return prior.done
  const state: Omit<PendingCreate, 'done'> = { closed: false, launchedAs: sessionId }
  const agentStart = useSessionsStore().takeAgentStart(
    sessionId,
    wakeGesture === 'select' ? 'screen' : 'queue'
  )
  if (agentStart) state.agentStart = agentStart
  const start = (): Promise<LiveTerminal | undefined> =>
    createLiveTerminal(sessionId, into, state, wakeGesture)
  const pending: PendingCreate = Object.assign(state, {
    done: prior ? prior.done.then(start, start) : start()
  })
  creatingTerminals.set(sessionId, pending)
  void pending.done.finally(() => {
    const key = pending.movedTo ?? sessionId
    if (creatingTerminals.get(key) === pending) creatingTerminals.delete(key)
  })
  return pending.done
}

async function createLiveTerminal(
  sessionId: string,
  into: Host,
  pending: Omit<PendingCreate, 'done'>,
  wakeGesture?: 'select' | 'peer-message'
): Promise<LiveTerminal | undefined> {
  // A second start can be closed while it waits for the first one to answer.
  if (pending.closed) return undefined
  // Before the first await, and before the xterm: the light is up in the tick that asked.
  const bootId = startBoot(sessionId)
  let live: LiveTerminal | undefined
  try {
    live = await buildLiveTerminal(sessionId, into, bootId, pending, wakeGesture)
    return live
  } finally {
    // No terminal came out of it (spawn failed, refused late, threw): nothing left to wait for.
    if (!live) endBoot(bootId)
  }
}

/** The body of {@link createLiveTerminal}. */
async function buildLiveTerminal(
  sessionId: string,
  into: Host,
  bootId: number | undefined,
  pending: Omit<PendingCreate, 'done'>,
  wakeGesture?: 'select' | 'peer-message'
): Promise<LiveTerminal | undefined> {
  const sessions = useSessionsStore()
  const settings = useSettingsStore()
  const host = into.el
  const t = newTerminal()
  t.open(host)
  const readRowHeight = followRowHeight(bootId, t)
  await nextTick()

  // Measure only once the bundled Nerd Font is loaded, or the cell width is the fallback's.
  await ensureTerminalFontLoaded()

  // First pass: span estimate so the PTY spawns at a sane size; second pass: xterm's real metrics.
  const fs = settings.terminalFontSize
  const initial = measureCells(host, undefined, fs)
  t.resize(initial.cols, initial.rows)
  await nextTick()
  const real = measureXtermCells(host, fs)
  if (real && (real.cols !== t.cols || real.rows !== t.rows)) {
    t.resize(real.cols, real.rows)
  }
  readRowHeight()

  // Closed while the font loaded: ask main for nothing.
  if (pending.closed) {
    t.dispose()
    return undefined
  }

  const prefs = sessions.getPrefs(sessionId)
  const sessionEntry = sessions.allSessions.find((s) => s.sessionId === sessionId)

  // A cloud/bridge stub with no local transcript cannot be resumed (BUG-198 G4).
  if (isSpawnRefused(sessionEntry)) {
    t.dispose()
    return undefined
  }

  // Pure spawn decision (kind + claudeSessionId + one-shot bootOverride), see `spawn-spec.ts`.
  const spec = resolveSpawnSpec(sessionEntry, sessionId)
  const cwd = sessionEntry?.projectPath

  // BUG-59: start the agent correlation window at the moment the PTY spawns, not at enqueue.
  sessions.armAgentCorrelationForBoot(sessionId)

  // Before the PTY exists, so its host model can answer the program's first query.
  publishTerminalLooks(t)

  let ptyId: string
  const launched = sessions.beginLaunch(sessionId)
  try {
    ptyId = await window.api.ptyCreate({
      cols: t.cols,
      rows: t.rows,
      kind: spec.kind,
      claudeSessionId: spec.claudeSessionId,
      ...(spec.cmd ? { cmd: spec.cmd, args: spec.args ?? [] } : {}),
      cwd,
      noFlicker: prefs.noFlicker === true,
      sessionKey: sessionId,
      bootOverride: spec.bootOverride,
      // Agent-created sessions spawn with --mcp-config withheld (BLOCKER-1).
      agentControlled: spec.agentControlled,
      // T123: the mode this session was born in.
      mode: spec.mode,
      // T215: who caused this session, as its row was made. A row that names nobody is the operator's,
      // also when it is woken: a walk or a comment of theirs does that too (T545 stp-11).
      spawnedBy: spec.spawnedBy ?? 'operator',
      ...(pending.agentStart ? { agentStart: pending.agentStart } : {}),
      // BUG-70 §4: stamp the park ledger with the real gesture.
      ...(wakeGesture ? { wakeGesture } : {}),
      // T545 D2: another client's row launches through its adapter.
      ...(spec.agent ? { agent: { ...spec.agent } } : {})
    })
  } catch (e) {
    // A closed launch is refused by main: that is what the close asked for.
    // BUG-43: main says why in English; the operator reads it in their language.
    const unsupported = unsupportedText(
      spec.agent && useClientsStore().infoFor(spec.agent.provider),
      i18n.global.t
    )
    const message = unsupported ?? spawnFailureText(e)
    const cardWaited = launched(!pending.closed, refusalText(message))
    if (!pending.closed && !cardWaited) {
      useUiStore().pushToast({
        kind: 'danger',
        title: i18n.global.t('terminalPane.spawnFailed'),
        description: message
      })
    }
    t.dispose()
    return undefined
  }
  // Also when it was closed: the terminal opened, so its first prompt may have run.
  if (sessionEntry?.synthetic === true) sessionEntry.launched = true

  // Closed while main's answer was on the way: no row shows this process, so it ends here.
  if (pending.closed) {
    launched(false)
    window.api.ptyDestroy(ptyId)
    t.dispose()
    return undefined
  }

  const live = wireLiveTerminal(sessionId, t, ptyId, into, bootId)
  launched(false)
  live.cleanups.push(registerFileLinkProvider(t, fileLinkContext()))
  if (pending.movedTo !== undefined) moveLiveTerminal(live, pending.movedTo)
  return live
}

/** Let go of a terminal that is still on its way: main starts nothing for it. False when there is none. */
function dropCreating(sessionId: string): boolean {
  const pending = creatingTerminals.get(sessionId)
  if (!pending || pending.closed) return false
  pending.closed = true
  window.api.ptyCancelCreate(pending.launchedAs)
  return true
}

/**
 * A synthetic got its real uuid (U-1.6): move the same live terminal under the new key.
 *
 * T545 F5: that row can have a terminal already, when `/resume` opened its conversation in it. One that
 * has ended makes way for the running one (of two, the moved one stays), and this returns true.
 */
function moveLiveTerminal(live: LiveTerminal, toId: string): boolean {
  const sessions = useSessionsStore()
  const fromId = live.sessionId
  const there = toId === fromId ? undefined : liveTerminals.get(toId)
  const goes = there?.dead ? there : there && live.dead ? live : undefined
  if (goes) disposeLiveTerminal(goes)
  liveTerminals.delete(fromId)
  if (goes === live) return true
  liveTerminals.set(toId, live)
  live.sessionId = toId
  sessions.unregisterLiveSession(fromId)
  sessions.registerLiveSession(toId)
  rekeyInjectionWatchdog(fromId, toId)
  unregisterWriter(fromId)
  registerWriter(toId, (data) => window.api.ptyWrite(live.ptyId, data))
  window.api.ptyRekey(fromId, toId)
  return goes !== undefined
}

/**
 * What a rejected `pty:create` is shown as. A host that is down refuses with a key, worded here:
 * main has no localized text.
 */
export function spawnFailureText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('pty.hostDown') ? i18n.global.t('pty.hostDown') : message
}

/**
 * Build the `LiveTerminal` record for an open xterm `t` and a spawned (or adopted) `ptyId`: wire
 * data / exit / input / resize with backpressure, register it, observe `host` and its focus.
 * `bootId` is the boot the first output ends; an adopted process has none.
 */
function wireLiveTerminal(
  sessionId: string,
  t: Terminal,
  ptyId: string,
  into: Host,
  bootId?: number,
  adopt = false
): LiveTerminal {
  const host = into.el
  const sessions = useSessionsStore()
  const settings = useSettingsStore()
  const cleanups: Array<() => void> = []
  const screenMode =
    sessions.allSessions.find((s) => s.sessionId === sessionId)?.isShellTerminal === true
  // Every later fit waits until xterm draws the terminal (S-12 delta 3, `terminal-shown.ts`).
  cleanups.push(trackShown(t))
  const live: LiveTerminal = {
    sessionId,
    term: t,
    ptyId,
    cleanups,
    resizeObserver: null,
    resizeTimer: null,
    pendingBytes: 0,
    paused: false,
    focusCleanup: null,
    adoptQueue: null,
    replayFloor: -1,
    screenMode,
    lastTitle: null,
    snapshotTimer: null,
    dead: false,
    stream: null,
    sizing: false,
    gpu: null,
    hostId: into.id,
    focusRegionId: into.focusRegionId
  }

  if (screenMode) {
    const titleSub = t.onTitleChange((title) => {
      live.lastTitle = title
    })
    cleanups.push(() => titleSub.dispose())
  }

  /** Count a chunk toward the flow pause, until it is written or dropped. */
  const take = (data: string): HeldChunk => {
    const n = byteLength(data)
    live.pendingBytes += n
    if (!live.paused && live.pendingBytes >= HIGH_WATERMARK) {
      live.paused = true
      window.api.ptyPauseFlow(live.ptyId)
    }
    const release = (): void => {
      live.pendingBytes -= n
      if (live.pendingBytes < 0) live.pendingBytes = 0
      if (live.paused && live.pendingBytes <= LOW_WATERMARK) {
        live.paused = false
        window.api.ptyResumeFlow(live.ptyId)
      }
    }
    return {
      drop: release,
      write: (done) => {
        t.write(data, () => {
          if (ECHO_PROBE) markEchoes(live.ptyId, data)
          release()
          done?.()
        })
        if (live.screenMode) scheduleScreenSnapshot(live)
      }
    }
  }

  // S-5b: a terminal that can be hidden gets its output through a stream that can reveal it.
  if (window.api.ptyHideEnabled === true) {
    const stream = createPtyStream({
      ptyId,
      api: window.api,
      adopt,
      pinned: screenMode,
      take,
      fit: (done) => {
        const shownIn = live.hostId ? hosts.get(live.hostId) : undefined
        if (!shownIn) return done()
        refitToRenderer(live, shownIn.el)
        whenFitted(t, done)
      },
      reset: () => resetKeepingPlace(t),
      size: (cols, rows) => {
        live.sizing = true
        t.resize(cols, rows)
        live.sizing = false
      },
      write: (data, done) => {
        // What a hidden terminal missed comes through here, not through `onPtyData`: it ends a boot too.
        endBoot(bootId)
        t.write(data, done)
        if (screenMode) scheduleScreenSnapshot(live)
      }
    })
    live.stream = stream
    cleanups.push(() => stream.dispose())
  }

  cleanups.push(
    window.api.onPtyData(ptyId, (data, seq) => {
      // The first byte ends the boot; every later chunk is a no-op.
      endBoot(bootId)
      // During adoption, hold live chunks until the replayed scrollback is written (I4).
      if (live.adoptQueue) {
        live.adoptQueue.push({ data, seq })
        return
      }
      // The replay's offset is a floor: a chunk that ends at or below it is inside the replay,
      // however late it comes (the data port is not ordered with the replay's reply, S-4a).
      if (seq <= live.replayFloor) return
      if (live.stream) live.stream.data(data, seq)
      else take(data).write()
    }),
    window.api.onPtyExit(ptyId, (evt) => {
      endBoot(bootId)
      // BUG-70 §3.3: a park paints nothing and leaves the task-state dot alone.
      if (shouldMarkExited(evt.reason)) {
        const words = evt.hostRestart ? i18n.global.t('terminal.hostRestarted') : '[session ended]'
        const line = `\r\n\x1b[2m${words}\x1b[0m\r\n`
        // An exit during an adoption: the replayed scrollback and the queued output still go first (I4).
        if (live.adoptQueue) {
          live.adoptQueue.push({ data: line, seq: Number.MAX_SAFE_INTEGER })
        } else if (live.stream) {
          live.stream.end(line)
        } else {
          t.write(line)
        }
      } else {
        // A park paints nothing, and its PTY is gone: a reveal still out is not asked again.
        live.stream?.end()
      }
      // The entry stays cached (scrollback stays viewable); a respawn attempt disposes it.
      live.dead = true
      sessions.unregisterLiveSession(live.sessionId)
      unregisterWriter(live.sessionId)
      if (shouldMarkExited(evt.reason)) {
        // The id it has now: a migration moves the terminal under the session's real one.
        sessions.markSessionExited(live.sessionId, evt.exitCode)
      }
    })
  )

  const provenance = createKeyProvenance(t)
  cleanups.push(() => provenance.dispose())
  t.onData((data) => {
    // The operator's own typing, for the "do not interleave a delivered user turn" deferral (T573).
    operatorInput.note(ptyId, data)
    const operator = provenance.isOperatorKey(data)
    if (ECHO_PROBE && operator) markKey(ptyId)
    window.api.ptyWrite(ptyId, data, operator)
  })
  t.onResize(({ cols, rows }) => {
    if (!live.sizing) window.api.ptyResize(ptyId, cols, rows)
  })

  installTerminalKeymap(t, {
    write: (data) => {
      if (ECHO_PROBE) markKey(ptyId)
      window.api.ptyWrite(ptyId, data, true)
    },
    pasting: provenance.pasting,
    fontStep: (delta) => settings.setFontSize(settings.terminalFontSize + delta),
    fontReset: () => settings.setFontSize(DEFAULT_TERMINAL_FONT_SIZE)
  })

  liveTerminals.set(sessionId, live)
  registerWriter(sessionId, (data) => window.api.ptyWrite(ptyId, data))
  sessions.registerLiveSession(sessionId)
  armInjectionWatchdog(sessionId)
  attachResizeObserver(live, host)
  live.focusCleanup = installFocusListeners(live)
  // BUG-267: paint through WebGL instead of the DOM renderer (falls back itself).
  acquireGpuRenderer(live.term, live, undefined, () => refitToRenderer(live, host))
  refitToRenderer(live, host)
  return live
}

/**
 * Re-adopt an already-running PTY after a renderer reload (I4/I5): a fresh xterm at the PTY's
 * size, the main-side ring buffer replayed, then live, deduped by `seq`. Never calls `ptyCreate`.
 */
async function adoptLiveTerminal(
  livePty: { sessionKey: string; ptyId: string; cols: number; rows: number },
  into: Host
): Promise<LiveTerminal | undefined> {
  const host = into.el
  const t = newTerminal()
  t.open(host)
  await nextTick()
  await ensureTerminalFontLoaded()

  t.resize(livePty.cols, livePty.rows)
  await nextTick()
  const fs = useSettingsStore().terminalFontSize
  const real = measureXtermCells(host, fs) ?? measureCells(host, undefined, fs)
  if (real.cols !== t.cols || real.rows !== t.rows) {
    t.resize(real.cols, real.rows)
    window.api.ptyResize(livePty.ptyId, real.cols, real.rows)
  }

  const live = wireLiveTerminal(livePty.sessionKey, t, livePty.ptyId, into, undefined, true)
  live.cleanups.push(registerFileLinkProvider(t, fileLinkContext()))
  // S-5b: adoption is a reveal. It is asked here and not waited for, so a silent one holds nothing.
  if (live.stream) {
    live.stream.setShown(true)
    return live
  }
  live.adoptQueue = []

  // A failing replay must never leave the gate engaged: default to an empty replay.
  let replay: { data: string; seq: number } = { data: '', seq: 0 }
  try {
    replay = await window.api.ptyReplay(livePty.ptyId)
  } catch {
    // No history available — proceed with whatever live data we queued.
  }
  if (replay.data) t.write(replay.data)
  const queued = live.adoptQueue ?? []
  live.replayFloor = replay.seq > 0 ? replay.seq : -1
  live.adoptQueue = null
  for (const chunk of dedupeAfterSeq(queued, replay.seq)) {
    t.write(chunk.data)
  }
  return live
}

/**
 * One-shot re-adoption of every live Claude PTY (I4/I5), with scrollback, each left detached;
 * the hosts then attach the ones they show. Re-entrant via the cached promise.
 */
export function ensureReadopted(): Promise<void> {
  // Without a host there is nothing to open into yet; do not spend the one-shot.
  if (!openingHost()) return Promise.resolve()
  if (!readoptPromise) readoptPromise = doReadopt()
  return readoptPromise
}
async function doReadopt(): Promise<void> {
  const sessions = useSessionsStore()
  let live: Awaited<ReturnType<typeof window.api.ptyListLive>>
  try {
    live = await window.api.ptyListLive()
  } catch {
    return // main not ready / no live PTYs — the normal create path handles it
  }
  for (const p of live) {
    if (liveTerminals.has(p.sessionKey)) continue
    // Only adopt PTYs the store surfaces as a session; a vanished synthetic would leak forever.
    if (!sessions.allSessions.some((s) => s.sessionId === p.sessionKey)) continue
    const host = openingHost()
    if (!host) return
    try {
      const adopted = await adoptLiveTerminal(p, host)
      if (adopted) detachLiveTerminal(adopted)
    } catch {
      // One PTY failing must not poison the rest; the create path resumes it instead.
    }
  }
  reconcile()
}

/** Grid size for `live` in `host`, from the WebGL cell size when active (BUG-267). */
function measureLive(live: LiveTerminal, host: HTMLElement, fs: number): CellDims {
  return (
    measureXtermCells(host, fs, undefined, live.gpu ? live.term : undefined) ??
    measureCells(host, undefined, fs)
  )
}

/**
 * Resize xterm + PTY when the grid no longer matches `host` at the current renderer: at once while xterm draws the
 * terminal, otherwise once it does (a terminal put back on the page; see `terminal-shown.ts`).
 */
function refitToRenderer(live: LiveTerminal, host: HTMLElement): void {
  resizeWhenShown(
    live.term,
    () => measureLive(live, host, useSettingsStore().terminalFontSize),
    (next) => {
      // Not while an answer is being fetched or written (S-5b): it runs once, after.
      if (live.stream?.deferFit()) return
      live.term.resize(next.cols, next.rows)
      window.api.ptyResize(live.ptyId, next.cols, next.rows)
    }
  )
}

/**
 * Re-attach a live terminal to `host`: move its element in, take a WebGL context, refit,
 * observe, focus, and force a full repaint (a moved element does not repaint by itself).
 */
function attachLiveTerminal(live: LiveTerminal, into: Host): void {
  if (!live.term.element) return
  const host = into.el
  host.appendChild(live.term.element)
  live.hostId = into.id
  live.focusRegionId = into.focusRegionId
  if (!acquireGpuRenderer(live.term, live, undefined, () => refitToRenderer(live, host))) {
    // The DOM renderer was built off the page (BUG-337), where every glyph measures 0 wide, so it
    // holds a whole cell of letter spacing. Setting an option makes it measure again, before the
    // fit below reads that spacing.
    live.term.options.theme = themeFromCss()
  }
  refitToRenderer(live, host)
  attachResizeObserver(live, host)
  if (live.focusCleanup) {
    live.focusCleanup()
    live.focusCleanup = null
  }
  live.focusCleanup = installFocusListeners(live)
  // An answer ends with the colours the program set: the reapply must come before it (S-5b).
  if (live.stream) live.term.options.theme = themeFromCss()
  requestAnimationFrame(() => {
    try {
      // Reapply the theme too (BUG-7 / T60): a switch made while detached is healed here.
      if (!live.stream) live.term.options.theme = themeFromCss()
      live.term.refresh(0, live.term.rows - 1)
    } catch {
      // ignore — detached or disposed between attach and the next frame
    }
  })
}

/**
 * Detach `live` from the DOM without disposing: stop observing, drop focus listeners and the
 * WebGL context. The Terminal + PTY keep running.
 *
 * The order matters (BUG-337): the element leaves the page BEFORE WebGL is dropped. Disposing
 * the addon puts xterm back on its DOM renderer, which draws every row at once; on the page,
 * each width it measures forces a style recalculation of the whole document.
 */
function detachLiveTerminal(live: LiveTerminal): void {
  if (live.resizeObserver) {
    live.resizeObserver.disconnect()
    live.resizeObserver = null
  }
  clearResizeTimer(live)
  if (live.focusCleanup) {
    live.focusCleanup()
    live.focusCleanup = null
  }
  unregisterFocusedPane(live.focusRegionId)
  if (live.term.element && live.term.element.parentNode) {
    live.term.element.parentNode.removeChild(live.term.element)
  }
  releaseGpuRenderer(live)
  live.hostId = null
}

/** Dispose `live` entirely: kill the PTY, drop the subscriptions, dispose the Terminal. */
function disposeLiveTerminal(live: LiveTerminal): void {
  const sessions = useSessionsStore()
  detachLiveTerminal(live)
  forgetPty(live.ptyId)
  if (live.snapshotTimer) {
    clearTimeout(live.snapshotTimer)
    live.snapshotTimer = null
  }
  if (live.screenMode) {
    try {
      window.api.paneScreenDetach(live.sessionId)
    } catch {
      /* main gone — nothing to clean up */
    }
  }
  boots.delete(live.sessionId)
  sessions.unregisterLiveSession(live.sessionId)
  unregisterWriter(live.sessionId)
  disarmInjectionWatchdog(live.sessionId)
  for (const fn of live.cleanups) {
    try {
      fn()
    } catch {
      /* swallow */
    }
  }
  live.cleanups = []
  try {
    window.api.ptyDestroy(live.ptyId)
  } catch {
    /* already dead */
  }
  try {
    live.term.dispose()
  } catch {
    /* already disposed */
  }
  live.pendingBytes = 0
  live.paused = false
}

// ---- Agent pre-prompt injection (T25 / T75 / BUG-17 / BUG-64 / BUG-85) ----

/** Wait for ~500 ms of output silence after the banner before pasting, capped at 2.5 s. */
const INJECT_BANNER_QUIET_MS = 500
const INJECT_READY_CAP_MS = 2500
/**
 * BUG-85: with `requireComposerReadyHook` the cap is how long Harnu waits for a composer-ready
 * hook before giving the prompt back; a cold `claude` takes far longer than 2.5 s.
 */
const INJECT_HOOK_WAIT_MS = 30_000

/** BUG-85: session ids with an inject gate armed and waiting; the watchdog reads it. */
const armedInjectGates = new Set<string>()

// A failed target resolve is almost always a transient MCP reconnect.
const INJECT_TARGET_RETRY_MS = 400
const INJECT_TARGET_MAX_ATTEMPTS = 5

/**
 * BUG-64: whether per-session hook injection is wired (read once, lazily). A failed call
 * degrades to `false`, so a broken IPC call can never make the gate hang.
 */
let hooksInjectPerSessionEnabled: Promise<boolean> | null = null
function hooksInjectPerSession(): Promise<boolean> {
  if (!hooksInjectPerSessionEnabled) {
    hooksInjectPerSessionEnabled = Promise.resolve()
      .then(() => window.api.hooksStatus())
      .then((s) => s.injectPerSession)
      .catch(() => false)
  }
  return hooksInjectPerSessionEnabled
}

/**
 * Inject an agent session's queued pre-prompt, gated on composer readiness: a composer-ready
 * hook, else output quiescence, else a hard cap (see `createInjectGate`). The target is
 * resolved BEFORE the one-shot prompt is consumed, so a session that cannot be reached yet
 * keeps its prompt queued.
 */
async function armInjectGate(sessionKey: string): Promise<void> {
  const sessions = useSessionsStore()
  const mcp = getMcpApi()
  const target = await acquireInjectionTargetWithRetry(
    {
      hasPrompt: () => sessions.hasAgentPrompt(sessionKey),
      resolvePtyId: async () =>
        liveTerminals.get(sessionKey)?.ptyId ?? (await mcp.ptyIdForSession?.(sessionKey)) ?? null,
      takePrompt: () => sessions.takeAgentPrompt(sessionKey),
      setTimer: (cb, ms) => setTimeout(cb, ms),
      record: (event) => injectionLedger.record(sessionKey, event)
    },
    { retryMs: INJECT_TARGET_RETRY_MS, maxAttempts: INJECT_TARGET_MAX_ATTEMPTS }
  )
  if (!target) return
  const { ptyId: resolvedPtyId, prompt } = target

  // The session id whose composer-ready hooks count; follows the synth→real migration.
  let watchedId = sessionKey
  const disposers: Array<() => void> = []
  const teardown = (): void => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        /* a dead subscription must never break the gate teardown */
      }
    }
  }

  const requireComposerReadyHook = await hooksInjectPerSession()

  armedInjectGates.add(sessionKey)
  const gate = createInjectGate({
    inject: () =>
      pasteAndSubmit(resolvedPtyId, prompt, (event) => injectionLedger.record(watchedId, event)),
    requeue: () => sessions.requeueAgentPrompt(watchedId, prompt),
    onSettled: () => {
      // Delete by the CURRENT id: after a migration the entry lives under the real uuid.
      armedInjectGates.delete(watchedId)
      teardown()
    },
    quietMs: INJECT_BANNER_QUIET_MS,
    capMs: requireComposerReadyHook ? INJECT_HOOK_WAIT_MS : INJECT_READY_CAP_MS,
    setTimer: (cb, ms) => setTimeout(cb, ms),
    clearTimer: (h) => clearTimeout(h),
    record: (event) => injectionLedger.record(watchedId, event),
    requireComposerReadyHook
  })

  const offHook = window.api.onHook?.(({ sessionId, taskState, event }) => {
    if (sessionId === watchedId && isComposerReadyHook(event, taskState)) gate.signalReady()
  })
  if (offHook) disposers.push(offHook)
  disposers.push(
    sessions.registerMigrateHandler((fromId, toId) => {
      if (fromId !== watchedId) return
      // Re-key the armed entry before `watchedId`, or the watchdog escalates a waiting gate.
      armedInjectGates.delete(fromId)
      armedInjectGates.add(toId)
      watchedId = toId
      // BUG-64: a hook for the real uuid that fired before this migrate was dropped above.
      if (requireComposerReadyHook) {
        void window.api
          .hooksStateFor?.(toId)
          ?.then((st) => {
            if (st === 'idle') gate.signalReady()
          })
          .catch(() => {})
      }
    })
  )
  if (window.api.ptyHideEnabled === true) {
    // S-5b: delivered until the gate settles; the quiet timer starts on output after the reveal.
    const hold = holdDelivery(window.api, resolvedPtyId, () => gate.onData())
    disposers.push(window.api.onPtyData(resolvedPtyId, (_data, seq) => hold.data(seq)))
    disposers.push(() => hold.release())
  } else {
    disposers.push(window.api.onPtyData(resolvedPtyId, () => gate.onData()))
  }
  disposers.push(window.api.onPtyExit(resolvedPtyId, () => gate.cancel()))
}

/**
 * Injection watchdog (docs/specs/2026-07-15-preprompt-injection-watchdog.md): re-arms
 * `armInjectGate` on a backoff and escalates to `markPromptUndelivered` when the budget is spent.
 */
const INJECTION_WATCHDOG_TICK_MS = 250
const INJECTION_WATCHDOG_RETRY_MS = 750
const INJECTION_WATCHDOG_MAX_ATTEMPTS = 4

interface InjectionWatchdogEntry {
  timer: ReturnType<typeof setInterval>
  armedAt: number
  attempts: number
}
const injectionWatchdogs = new Map<string, InjectionWatchdogEntry>()

function disarmInjectionWatchdog(sessionId: string): void {
  const w = injectionWatchdogs.get(sessionId)
  if (!w) return
  clearInterval(w.timer)
  injectionWatchdogs.delete(sessionId)
}

function tickInjectionWatchdog(sessionId: string): void {
  const w = injectionWatchdogs.get(sessionId)
  if (!w) return
  const sessions = useSessionsStore()
  const live = liveTerminals.get(sessionId)
  const verdict = injectionVerdict({
    promptQueued: sessions.hasAgentPrompt(sessionId),
    injected: injectionLedger.wasInjected(sessionId),
    gateArmed: armedInjectGates.has(sessionId),
    ptyLive: !!live && !live.dead,
    elapsedMs: Date.now() - w.armedAt,
    attempts: w.attempts,
    retryEveryMs: INJECTION_WATCHDOG_RETRY_MS,
    maxAttempts: INJECTION_WATCHDOG_MAX_ATTEMPTS
  })
  if (verdict === 'delivered') {
    disarmInjectionWatchdog(sessionId)
    return
  }
  if (verdict === 'undelivered') {
    disarmInjectionWatchdog(sessionId)
    sessions.markPromptUndelivered(sessionId)
    return
  }
  if (verdict === 'retry') {
    w.attempts++
    void armInjectGate(sessionId)
  }
}

/** Arm the watchdog for a session whose PTY just went live; no-op when nothing is queued. */
function armInjectionWatchdog(sessionId: string): void {
  if (injectionWatchdogs.has(sessionId)) return
  if (!useSessionsStore().hasAgentPrompt(sessionId)) return
  injectionWatchdogs.set(sessionId, {
    timer: setInterval(() => tickInjectionWatchdog(sessionId), INJECTION_WATCHDOG_TICK_MS),
    armedAt: Date.now(),
    attempts: 0
  })
}

/** Carry an armed watchdog across the synth→real migration, preserving its budget. */
function rekeyInjectionWatchdog(fromId: string, toId: string): void {
  const w = injectionWatchdogs.get(fromId)
  if (!w) return
  injectionWatchdogs.delete(fromId)
  injectionWatchdogs.set(toId, w)
}

// ---- Showing sessions in hosts ----

/** The on-screen set main last heard, joined, so an unchanged set is not sent again. */
let lastOnScreen: string | null = null

/**
 * Report a host's view to the visible set, then tell main which sessions are on screen
 * (tabs shell S-2). Synchronous, so it reaches main before any create the change leads to.
 */
function publishView(host: Host | null, removedId?: string): void {
  if (host) {
    hostViews.set(host.id, { hostId: host.id, sessionId: host.want, covered: host.covered })
  }
  if (removedId) hostViews.delete(removedId)
  const keys = sessionsOnScreen(hostViews.values())
  const joined = keys.join('\n')
  if (joined === lastOnScreen) return
  lastOnScreen = joined
  window.api.ptySetOnScreen?.(keys)
}

/** Mark host `hostId` as covered by another view (or uncovered). Its session stays on screen. */
export function setHostCovered(hostId: string, covered: boolean): void {
  const host = hosts.get(hostId)
  if (!host || host.covered === covered) return
  host.covered = covered
  publishView(host)
  syncDelivery()
}

/**
 * Make host `hostId` the primary one, or not (tabs shell S-5: the active tab group). Background boots open into the
 * primary host, and a session shown there takes the keyboard.
 */
export function setHostPrimary(hostId: string, primary: boolean): void {
  const host = hosts.get(hostId)
  if (!host || host.primary === primary) return
  host.primary = primary
  if (primary) void drainBgBoot()
}

/** The host a terminal nobody asked for opens into: the primary one, else any. */
function openingHost(): Host | null {
  for (const host of hosts.values()) if (host.primary) return host
  return hosts.values().next().value ?? null
}

/** Of the hosts that ask for `sessionId`, the one that asked last, or null. */
function winnerFor(sessionId: string): Host | null {
  let best: Host | null = null
  for (const host of hosts.values()) {
    if (host.want === sessionId && (!best || host.askedAt > best.askedAt)) best = host
  }
  return best
}

/**
 * Put every live terminal where it belongs. Terminals whose host no longer wins them are
 * detached first, so a host never holds two; then each goes to the host that wins it, if any.
 * Moving a terminal never restarts it: its element changes parent and it repaints.
 */
function reconcile(): void {
  const moves: Array<[LiveTerminal, Host]> = []
  for (const live of liveTerminals.values()) {
    const winner = winnerFor(live.sessionId)
    // Compare the element too: a host remounted under the same id has a new one, and a
    // terminal created into the old one must still move.
    const inPlace = winner
      ? live.hostId === winner.id && live.term.element?.parentNode === winner.el
      : live.hostId === null
    if (inPlace) continue
    if (live.hostId) detachLiveTerminal(live)
    if (winner) moves.push([live, winner])
  }
  for (const [live, host] of moves) attachLiveTerminal(live, host)
  syncDelivery()
}

/**
 * Delivery follows the terminal that writes the bytes (S-5b): one in no host, or in a covered one,
 * is hidden, and one shown again is revealed.
 */
function syncDelivery(): void {
  for (const live of liveTerminals.values()) {
    if (!live.stream || live.dead) continue
    const host = live.hostId ? hosts.get(live.hostId) : undefined
    live.stream.setShown(!!host && !host.covered)
  }
}

/**
 * Ask host `hostId` to show `sessionId` (null: show nothing). The terminal is reused when it
 * is live, created on first request otherwise; if another host showed it, it moves here. What
 * this host showed before is detached, never disposed, or goes back to a host still asking.
 */
export async function showInHost(hostId: string, sessionId: string | null): Promise<void> {
  const host = hosts.get(hostId)
  if (!host) return
  host.want = sessionId
  host.askedAt = ++askCounter
  publishView(host)
  if (!sessionId) {
    reconcile()
    return
  }
  const sessions = useSessionsStore()

  // T119: tell main what the operator is looking at BEFORE the create below, so a session can
  // never be parked by the cap check its own spawn triggers.
  window.api.ptyTouchFocus(sessionId)

  let live = liveTerminals.get(sessionId)
  // Zombie-synthetic fix: a dead synthetic has nothing to resume; respawn it fresh.
  if (live?.dead && sessions.findSessionById(sessionId)?.synthetic === true) {
    disposeLiveTerminal(live)
    liveTerminals.delete(sessionId)
    live = undefined
  }
  // Clear the host (or move the terminal in) before a create opens into it.
  reconcile()
  if (!live) {
    // BUG-70 §4: a selection IS the operator's wake gesture.
    live = await createOnce(sessionId, host, 'select')
    if (!live) return
    // Staleness guard (T17): whoever asks for it now gets it; a host that moved on does not.
    reconcile()
  }
  // A keyboard user walking a tab strip with the arrows keeps the focus there until Enter.
  const onStrip = (document.activeElement as Element | null)?.closest?.('[role="tablist"]')
  // BUG-21: nor from the selection. Another folder mounts on the session it showed last before the clicked one's tab
  // comes forward; its `focusin` would select it. With none selected (a folder), the session shown is about to be (D-3).
  const selected = sessions.selectedId
  const otherSelected = !!selected && selected !== live.sessionId
  if (live.hostId === hostId && host.primary && !onStrip && !otherSelected) live.term.focus()
  // T119: it has a live PTY again, so it is no longer parked.
  sessions.clearHibernated(live.sessionId)
}

/** The session whose terminal is in host `hostId` right now, or null. */
export function sessionInHost(hostId: string): string | null {
  for (const live of liveTerminals.values()) if (live.hostId === hostId) return live.sessionId
  return null
}

/** Focus the terminal shown in host `hostId` (the F6 ring's focus action). */
export function focusHost(hostId: string): void {
  const id = sessionInHost(hostId)
  if (id) liveTerminals.get(id)?.term.focus()
}

/**
 * Register a host element. Re-registering an id (a remount) keeps what it asked for. Drains a
 * boot that waited for a host.
 */
export function registerHost(hostId: string, el: HTMLElement, opts: HostOptions): void {
  const prev = hosts.get(hostId)
  if (prev && prev.el !== el) {
    for (const live of liveTerminals.values()) if (live.hostId === hostId) detachLiveTerminal(live)
  }
  const host: Host = {
    id: hostId,
    el,
    focusRegionId: opts.focusRegionId,
    primary: opts.primary === true,
    want: prev?.want ?? null,
    askedAt: prev?.askedAt ?? 0,
    covered: opts.covered === true
  }
  hosts.set(hostId, host)
  publishView(host)
  reconcile()
  void drainBgBoot()
}

/**
 * Forget a host. What it showed is detached, never disposed, or goes to another host that
 * still asks for it.
 */
export function unregisterHost(hostId: string): void {
  if (!hosts.delete(hostId)) return
  publishView(null, hostId)
  reconcile()
}

/**
 * Boot the queued background sessions (BUG-23) one at a time, so two boots never race on a
 * host. Each opens into the primary host and lands detached unless a host asks for it.
 */
async function drainBgBoot(): Promise<void> {
  if (bgBootRunning) return
  bgBootRunning = true
  const sessions = useSessionsStore()
  try {
    while (bgBootQueue.length > 0) {
      const id = bgBootQueue.shift()
      if (!id) continue
      // T215: claim the wake tag up front and clear it on every exit path (the requeue restores it).
      const viaWake = wakeIds.delete(id)
      const stale = liveTerminals.get(id)
      if (stale) {
        // A dead entry means a prior PTY exited (or was parked): dispose and spawn fresh.
        if (stale.dead) {
          disposeLiveTerminal(stale)
          liveTerminals.delete(id)
        } else {
          continue // already booted (a host asked / prior drain)
        }
      }
      const entry = sessions.allSessions.find((s) => s.sessionId === id)
      if (!entry) continue
      // T215: a wake resumes a REAL session, so it is exempt from the synthetic guard.
      if (entry.synthetic !== true && !viaWake) continue
      const host = openingHost()
      if (!host) {
        // No host to open into yet; requeue and stop — registering a host drains again.
        bgBootQueue.unshift(id)
        if (viaWake) wakeIds.add(id)
        break
      }
      const live = await createOnce(id, host, viaWake ? 'peer-message' : undefined)
      if (!live) continue // spawn failed (toasted) — the reaper surfaces it as FAILED
      reconcile()
    }
  } finally {
    bgBootRunning = false
  }
}

/**
 * S-5b: a new document has no consumer yet, and some live PTYs never get one (a row that did not
 * come back). Each is hidden until something shows it, which reveals it.
 */
async function hideLivePtys(): Promise<void> {
  let live: string[]
  try {
    live = await window.api.ptyIds()
  } catch {
    return // main not ready: nothing to hide yet
  }
  for (const id of live) hideUnconsumed(window.api, id)
}

/**
 * Wire the store handlers, the boot and wake queues and the theme / font broadcast, once.
 * Called from the first host's setup; the watchers run in a detached effect scope so they
 * outlive that component.
 */
export function installSessionHost(): void {
  if (installed) return
  installed = true
  if (window.api.ptyHideEnabled === true) void hideLivePtys()
  if (ECHO_PROBE) (window as { __harnuScreen?: typeof screenText }).__harnuScreen = screenText
  const sessions = useSessionsStore()
  const theme = useThemeStore()
  const settings = useSettingsStore()

  // Close: dispose the session's terminal (⌘W selection close does not come here).
  sessions.registerCloseHandler((sessionId: string) => {
    // Before the early return: a boot that failed has a record and no terminal.
    boots.delete(sessionId)
    // No terminal yet: the launch is still being prepared, and must not end up running (D3-1).
    dropCreating(sessionId)
    const live = liveTerminals.get(sessionId)
    if (!live) return
    disposeLiveTerminal(live)
    liveTerminals.delete(sessionId)
  })

  // Rows that went away with their folder: a start nobody can see any more is let go.
  sessions.registerRowsGoneHandler((ids) => ids.forEach(dropCreating))

  /**
   * Restart a session's `claude` (`reloadSession`): dispose, and respawn right away when it is
   * the attached, selected one; otherwise the next show respawns it.
   */
  sessions.registerReloadHandler(async (sessionId: string) => {
    const live = liveTerminals.get(sessionId)
    let shownIn = live?.hostId ?? null
    if (!live && creatingTerminals.has(sessionId)) {
      // Still starting: start it over where it is asked for. Out of sight it is new already.
      shownIn = [...hosts.values()].find((h) => h.want === sessionId)?.id ?? null
      if (shownIn) dropCreating(sessionId)
    }
    if (live) {
      disposeLiveTerminal(live)
      liveTerminals.delete(sessionId)
    }
    if (shownIn && hosts.get(shownIn)?.want === sessionId) {
      await showInHost(shownIn, sessionId)
    }
  })

  // Main parked this session (T119): drop its terminal; the next show resumes it.
  window.api.onPtyHibernated((notice) => {
    const { sessionKey } = notice
    const live = liveTerminals.get(sessionKey)
    if (!live) return
    // A park of an older terminal arriving after the session woke a new one leaves the new one.
    if (!shouldDisposeOnPark(live.ptyId, notice)) return
    disposeLiveTerminal(live)
    liveTerminals.delete(sessionKey)
    sessions.markHibernated(sessionKey)
  })

  sessions.registerMigrateHandler((fromId: string, toId: string) => {
    const live = liveTerminals.get(fromId)
    const pending = creatingTerminals.get(fromId)
    const starting = pending !== undefined && !pending.closed
    if (!live && !starting) return
    let madeWay = false
    if (live) madeWay = moveLiveTerminal(live, toId)
    else if (starting) {
      // Moved once it is there: main still knows it by the id it was launched with.
      pending.movedTo = toId
      creatingTerminals.delete(fromId)
      creatingTerminals.set(toId, pending)
    }
    // After the move: the terminal that made way took its own boot with it.
    const boot = boots.get(fromId)
    if (boot) {
      boots.delete(fromId)
      boots.set(toId, boot)
    }
    for (const host of hosts.values()) {
      if (host.want !== fromId) continue
      host.want = toId
      publishView(host)
    }
    if (madeWay) reconcile()
  })

  const mcp = getMcpApi()
  if (typeof mcp.onSessionReady === 'function') {
    mcp.onSessionReady(({ sessionKey }) => void armInjectGate(sessionKey))
  }

  // Retry an undelivered pre-prompt (spec §5.5) with a fresh watchdog budget.
  sessions.registerPromptRetryHandler((sessionId: string) => {
    disarmInjectionWatchdog(sessionId)
    armInjectionWatchdog(sessionId)
    void armInjectGate(sessionId)
  })

  effectScope(true).run(() => {
    // Claim the store's pending background boots into the serial runner.
    watch(
      () => sessions.agentBootQueue.length,
      () => {
        const ids = sessions.takeAgentBoots()
        for (const id of ids) if (!bgBootQueue.includes(id)) bgBootQueue.push(id)
        void drainBgBoot()
      },
      { immediate: true }
    )
    // T215: claim the pending wakes into the same runner, tagged as agent-driven.
    watch(
      () => sessions.sessionWakeQueue.length,
      () => {
        const ids = sessions.takeSessionWakes()
        for (const id of ids) {
          wakeIds.add(id)
          if (!bgBootQueue.includes(id)) bgBootQueue.push(id)
        }
        void drainBgBoot()
      },
      { immediate: true }
    )
    // Theme reapply (T-3.5): every live terminal, attached or not, then a full repaint.
    watch(
      () => theme.current,
      async () => {
        await nextTick()
        const next = themeFromCss()
        for (const live of liveTerminals.values()) {
          live.term.options.theme = next
          try {
            live.term.refresh(0, live.term.rows - 1)
          } catch {
            // ignore — detached or already disposed
          }
        }
      }
    )
    // Font size broadcast: every live terminal takes the size; the attached ones refit now.
    watch(
      () => settings.terminalFontSize,
      async (size) => {
        await nextTick()
        for (const live of liveTerminals.values()) {
          live.term.options.fontSize = size
        }
        // One frame for xterm to repaint at the new size before measuring.
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        for (const live of liveTerminals.values()) {
          const host = live.hostId ? hosts.get(live.hostId) : undefined
          if (!host) continue
          refitToRenderer(live, host.el)
          // A new font size is a new cell size.
          publishTerminalLooks(live.term)
        }
      }
    )
  })

  // On reload the PTYs keep running in main and are re-adopted (I4): only detach here.
  window.addEventListener('beforeunload', () => {
    for (const live of liveTerminals.values()) detachLiveTerminal(live)
  })
}
