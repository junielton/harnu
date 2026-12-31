<script lang="ts">
/**
 * Module-scoped state shared across ALL `HelperPane` instances. This MUST live
 * in a plain `<script>` block (which runs once, at module import), NOT in
 * `<script setup>` (whose body re-runs on every component instance). A worktree
 * switch unmounts the leaving worktree's panes and mounts the next worktree's,
 * so a cache declared in `<script setup>` is empty on every remount — the
 * detach/reattach contract (issue #10) only holds if the cache is a genuine
 * module-level singleton shared between the unmounting and remounting instances.
 */
import { Terminal } from '@xterm/xterm'
import type { GpuRendererState } from '../lib/terminal-gpu-renderer'

/**
 * Live per-pane state that must outlive a component unmount. The xterm
 * `Terminal`, the PTY id, and the IPC data/exit disposers stay alive while
 * the pane is off-screen; only the `ResizeObserver` and focus listeners are
 * torn down on detach and re-installed on re-attach (they bind to the host /
 * `term.element`, which the next mount supplies fresh).
 */
interface LiveHelper extends GpuRendererState {
  term: Terminal
  ptyId: string
  /**
   * Set for an agent terminal (T474): main owns its PTY, so unload and removal never destroy it
   * from here — see `releaseHelperPty`.
   */
  terminalId?: string
  /** IPC `onPtyData` / `onPtyExit` disposers — kept across detach so the PTY
   * keeps streaming into the xterm buffer while the pane is hidden. */
  ioDisposers: Array<() => void>
  resizeObserver: ResizeObserver | null
  /** T628: cancels the observer's pending trailing refit (see `createReflowGate`). */
  reflowCancel?: () => void
  focusCleanup: (() => void) | null
  /** S-5b: how this xterm gets output when it can be hidden; null when it cannot. */
  stream: PtyStream | null
  /** The pane is not on screen, as the tab layer told it last. */
  concealed: boolean
  /** The host's grid is being given to xterm: the PTY is not told. */
  sizing: boolean
  /** On screen as `syncHelperShown` saw it last: a GPU context is taken as a shell comes on screen. */
  onScreen: boolean
  /** Its DOM renderer was rebuilt off the screen, where every glyph measures 0 wide (BUG-337). */
  domUnmeasured: boolean
  /** Its render service was paused by hand as it left the screen: shown again, resume it. */
  renderPaused: boolean
}

/**
 * Cache keyed by `pane.id` — survives component remounts (HMR, or when
 * `TabPaneLayer`'s `v-for` re-mounts a pane on worktree switch). Because it is
 * module-scoped, the terminal a leaving instance detaches is the SAME one the
 * returning instance re-attaches.
 */
const liveHelpers = new Map<string, LiveHelper>()

/**
 * In-flight `createLiveHelper` promises, keyed by `pane.id`. `createLiveHelper`
 * only writes into `liveHelpers` AFTER it awaits the font load + `ptyCreate`,
 * so two `onMounted`s for the same pane before the first resolves (rapid
 * worktree switch away-and-back while the spawn is in flight) would each miss
 * `liveHelpers` and spawn a second PTY. This map collapses concurrent creates
 * onto one promise — mirrors `TerminalPane.vue`'s `creatingTerminals` (I1).
 */
const creatingHelpers = new Map<string, Promise<LiveHelper | undefined>>()

/**
 * The store's remove handler is registered exactly once across all
 * `HelperPane` instances (the cache + dispose fn are module-level, the store
 * is an app-lifetime singleton). Guards against re-registering on every mount.
 */
let removeHandlerRegistered = false

/** Module-level guard so the `beforeunload` disposer is bound exactly once. */
let unloadHandlerRegistered = false
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { shellEscapePath } from '../lib/path-inject'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { ImageAddon } from '@xterm/addon-image'
import {
  Bot,
  ChevronRight,
  GitFork,
  ScrollText,
  Terminal as TerminalIcon,
  Unlock,
  type LucideIcon
} from '@lucide/vue'
import {
  registerFocusedPane,
  unregisterFocusedPane,
  useFocusRegion
} from '../composables/useTerminalFocus'
import { useUiStore } from '../stores/ui'
import { DEFAULT_TERMINAL_FONT_SIZE, useSettingsStore } from '../stores/settings'
import { useHelpersStore, isAgentTerminalPane, type AnyHelperPane } from '../stores/helpers'
import { adoptTerminal } from '../lib/adopt-pty'
import { createPtyStream, forgetPty, hidePty, type PtyStream } from '../lib/pty-delivery'
import { acquireGpuRenderer, releaseGpuRenderer } from '../lib/terminal-gpu-renderer'
import { releaseHelperPty } from '../lib/helper-pty-release'
import { paneRegistry, type HelperPtyKind } from '../lib/pane-registry'
import { useThemeStore } from '../stores/theme'
import { REFLOW_DELAY_MS, createReflowGate, useLayoutStore } from '../stores/layout'
import { ensureTerminalFontLoaded, measureCells, measureXtermCells } from '../lib/terminalMetrics'
import { TERMINAL_LINE_HEIGHT } from '../lib/terminal-line-height'
import { terminalInsetStyle } from '../lib/terminal-inset'
import { AGENT_TERMINAL_SIZE } from '../../../main/terminal-registry'
import { publishTerminalLooks, themeFromCss } from '../lib/terminalTheme'
import { silenceTerminalQueries } from '../lib/terminal-query-silencer'
import { installTerminalKeymap } from '../lib/terminalKeymap'
import { createKeyProvenance } from '../lib/key-provenance'
import { composeReviewCorrective, type ReviewCorrective } from '../../../main/review-corrective'
import { registerFileLinkProvider } from '../lib/terminal-file-links'
import TerminalPane from './TerminalPane.vue'
import { focusHost, spawnFailureText } from '../lib/session-host'
import { resizeWhenShown, trackShown, whenFitted } from '../lib/terminal-shown'
import { resetKeepingPlace } from '../lib/terminal-reading-place'

/**
 * Per-helper xterm host. One instance per pane in the right-side split
 * stack — `TabPaneLayer` renders one of these for each entry in
 * `helpers.panesForCurrentWorktree`.
 *
 * Spawns the correct PTY kind for its pane type:
 *  - `shell`               → `kind: 'shell'`
 *  - `claude`              → `kind: 'claude-resume'`, resuming `pane.sessionId`
 *  - `claude-fork-pending` → `kind: 'claude-fork'`, resuming `pane.sourceSessionId`
 *
 * Focus tracking via R2's per-pane Set so multiple panes can each
 * contribute to the shared `terminalFocused` predicate (used by ⌘W /
 * Ctrl+W in `useShortcuts`). We use `props.pane.id` as the registration
 * key — unique across the app.
 *
 * Exit handling (helpers store, `watchPaneForExit`): a deliberate exit
 * auto-closes the pane; an exit inside a 2 s window after spawn (the broken
 * `claude --resume` signature) keeps the pane and surfaces a stale-session toast.
 *
 * Detach-not-dispose (issue #10): mirroring `TerminalPane.vue`, each pane's
 * `Terminal` + PTY live in the module-level `liveHelpers` cache keyed by
 * `pane.id`. Switching worktree unmounts the whole `TabPaneLayer` (it sits
 * under `v-if="hasHelpersForCurrentWorktree"`), but `onBeforeUnmount` only
 * DETACHES — the PTY keeps running and the xterm buffer keeps filling in the
 * background, so the process (e.g. `npm`) and scrollback survive. On remount
 * we re-attach the cached terminal instead of spawning a fresh one. Full
 * teardown (kill PTY + dispose xterm) happens only on explicit pane removal —
 * the store's remove handler (X button / stale-toast / worktree drop) — or on
 * window unload.
 */
interface Props {
  pane: AnyHelperPane
  worktreePath: string
  /** Its tab is not on screen (another tab shown, its group covered): the terminal stays, unseen. */
  concealed?: boolean
}
const props = defineProps<Props>()

const { t: i18n } = useI18n()
const ui = useUiStore()
const settings = useSettingsStore()
const helpers = useHelpersStore()
const layout = useLayoutStore()
const theme = useThemeStore()
const hostRef = useTemplateRef<HTMLDivElement>('host')
const rootRef = useTemplateRef<HTMLDivElement>('root')

/**
 * Tabs shell S-2: a `claude` pane shows a SESSION, so its terminal is that session's live
 * terminal from the shared session host (`lib/session-host.ts`), not a private PTY. It is
 * spawned under its session key, parked, re-adopted after a reload and messaged like any
 * other session, and it is never resumed twice. Closing the pane only stops showing it.
 */
const sessionKey = computed<string | null>(() =>
  props.pane.type === 'claude' ? (props.pane.sessionId ?? null) : null
)
// T486 U5b — a region of the pane focus ring: F6 focuses the terminal (or the
// root while its terminal is not live yet), `pane.close` runs the header X's close.
// design.md §6 "Pane focus": the root draws no focus outline (T657); a focused xterm
// shows its blinking cursor as the indicator.
useFocusRegion(props.pane.id, rootRef, {
  focus: () => {
    if (sessionKey.value) {
      focusHost(props.pane.id)
      return
    }
    const live = liveHelpers.get(props.pane.id)
    if (live) live.term.focus()
    else rootRef.value?.focus()
  },
  close: onClose
})

// WebLinksAddon's default handler calls `window.open()` with no URL, which
// Electron's `setWindowOpenHandler` always denies (about:blank isn't
// http/https/mailto) — clicks silently no-op. Route through the main
// process instead, bypassing `window.open()` entirely.
function openTerminalLink(_event: MouseEvent, uri: string): void {
  void window.api.shellOpenExternal(uri)
}

/**
 * T121: PTY kind is now looked up in `pane-registry.ts` instead of a local
 * switch. `pane-components.ts` only ever routes a
 * PTY-backed type (shell/claude/claude-fork-pending) to this
 * component — every registry entry for those types sets `ptyKind`, so the
 * `?? 'shell'` fallback is unreachable in practice; it exists only to keep
 * this function total without an explicit throw.
 */
function paneKindToPtyKind(pane: AnyHelperPane): HelperPtyKind {
  return paneRegistry[pane.type]?.ptyKind ?? 'shell'
}

/**
 * T581: the program a `shell` pane runs instead of the user's shell — a terminal
 * editor opened from "Open in {editor}". Read off the pane's `payload` (plain
 * strings, so it clones across IPC). Absent for every ordinary shell.
 */
function paneShellCommand(pane: AnyHelperPane): { cmd: string; args: string[] } | undefined {
  if (pane.type !== 'shell') return undefined
  const payload = (pane as { payload?: { cmd?: unknown; args?: unknown } }).payload
  if (!payload || typeof payload.cmd !== 'string' || payload.cmd === '') return undefined
  const args = Array.isArray(payload.args)
    ? payload.args.filter((a): a is string => typeof a === 'string')
    : []
  return { cmd: payload.cmd, args }
}

function paneClaudeSessionId(pane: AnyHelperPane): string | undefined {
  if (pane.type === 'claude') return pane.sessionId
  if (pane.type === 'claude-fork-pending') return pane.sourceSessionId
  // T245: inverted meaning for a `claude-new` companion — not a uuid to resume,
  // a uuid we minted for main to spawn as `--session-id`. See
  // `HelperPaneReviewCompanion.sessionId`.
  if (pane.type === 'review-companion') return pane.sessionId
  return undefined
}

/**
 * T247 — the orientation a review companion is spawned with, snapshotted out of
 * Pinia's reactive Proxy.
 *
 * The JSON round-trip is not defensive tidiness: `ptyCreate` crosses Electron's
 * structured-clone IPC, which cannot clone a Proxy ("An object could not be
 * cloned"), and the failure surfaces as "Terminal failed to start" with a blank
 * pane. Every other pane type is unaffected: this returns `undefined` for them,
 * and main composes no orientation without it.
 */
function paneReviewCorrective(pane: AnyHelperPane): ReviewCorrective | undefined {
  if (pane.type !== 'review-companion') return undefined
  return JSON.parse(JSON.stringify(pane.corrective)) as ReviewCorrective
}

/**
 * Bind `focusin` / `focusout` on the xterm-managed host (`term.element`) so
 * the pane contributes to the shared `terminalFocused` predicate (⌘W / Ctrl+W
 * in `useShortcuts`). The actual focused node is xterm's internal textarea;
 * `focusin`/`focusout` bubble so we capture them from the wrapper. Returns a
 * disposer that removes both listeners. Re-installed on every attach.
 */
function installFocusListeners(live: LiveHelper, paneId: string): () => void {
  const el = live.term.element ?? hostRef.value
  const onFocusIn = (): void => registerFocusedPane(paneId)
  const onFocusOut = (): void => unregisterFocusedPane(paneId)
  el?.addEventListener('focusin', onFocusIn)
  el?.addEventListener('focusout', onFocusOut)
  return () => {
    el?.removeEventListener('focusin', onFocusIn)
    el?.removeEventListener('focusout', onFocusOut)
  }
}

/**
 * Attach a `ResizeObserver` to the host that keeps the live terminal sized to
 * it. Prefer the xterm-derived cell metrics (accurate row pixel height) and
 * fall back to the span-based estimate when xterm hasn't rendered yet. No
 * FitAddon — its `parentNode.clientWidth` bug (findings/04 §5) makes it
 * unreliable in nested flex columns like the helper stack.
 */
/** The pane's tab is not the one its group shows (`v-show`), or it waits parked for its group to mount. */
function isHiddenTab(host: HTMLElement): boolean {
  const wrap = host.closest<HTMLElement>('[data-tab-pane]')
  return wrap?.style.display === 'none' || !!host.closest('[data-tab-pane-park]')
}

/**
 * Fit `live` to `host`, once xterm draws it (`terminal-shown.ts`: a terminal shown again after its group changed
 * size would otherwise come back scrolled above its live screen).
 */
function fitHelper(live: LiveHelper, host: HTMLElement): void {
  resizeWhenShown(
    live.term,
    () => {
      // A tab not shown (another tab of its group is) keeps its grid: the host has no room, so measuring it
      // would shrink the PTY to nothing; it refits when it is shown again.
      if (isHiddenTab(host)) return null
      // Setting an option makes xterm measure its DOM renderer again, now that it is on screen.
      if (!live.gpu && live.domUnmeasured) {
        live.domUnmeasured = false
        live.term.options.theme = themeFromCss()
      }
      const fs = settings.terminalFontSize
      // With a GPU context there is no DOM row to measure: the grid comes from the cell it draws.
      return (
        measureXtermCells(host, fs, undefined, live.gpu ? live.term : undefined) ??
        measureCells(host, undefined, fs)
      )
    },
    (next) => {
      // Not while a reveal is being fetched or written (S-5b): it runs once, after.
      if (live.stream?.deferFit()) return
      live.term.resize(next.cols, next.rows)
      window.api.ptyResize(live.ptyId, next.cols, next.rows)
    }
  )
}

function attachResizeObserver(live: LiveHelper, host: HTMLElement): void {
  if (live.resizeObserver) {
    live.resizeObserver.disconnect()
    live.resizeObserver = null
  }
  live.reflowCancel?.()
  const fit = (): void => fitHelper(live, host)
  // T628: during an animated layout change the grid refits once, after the last frame, instead of
  // on every frame; outside one (a divider drag, a window resize) it follows the host live.
  const gate = createReflowGate({
    isMotion: () => layout.layoutMotion,
    fit,
    delayMs: REFLOW_DELAY_MS,
    setTimer: (cb, ms) => setTimeout(cb, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
  })
  live.reflowCancel = gate.cancel
  const ro = new ResizeObserver(() => {
    syncHelperShown(live)
    gate.observe()
  })
  ro.observe(host)
  live.resizeObserver = ro
}

/**
 * Re-attach an existing live terminal to `host`: move its xterm-managed DOM
 * node back in, resize-on-attach to pick up any dimension changes that
 * happened while detached, then re-bind the ResizeObserver + focus listeners.
 */
function attachLiveHelper(live: LiveHelper, host: HTMLElement, paneId: string): void {
  if (!live.term.element) return
  host.appendChild(live.term.element)
  // Sync the font size on attach in case it changed while this pane was
  // detached (worktree switch) — no broadcast watch is mounted for a hidden
  // pane, so the option may be stale. Measure against the same size.
  const fs = settings.terminalFontSize
  if (live.term.options.fontSize !== fs) live.term.options.fontSize = fs
  live.concealed = !!props.concealed
  // Before the fit: it takes the renderer the grid is measured with.
  syncHelperShown(live)
  // A tab its group does not show has no size: it keeps the grid it has and refits once shown.
  fitHelper(live, host)
  attachResizeObserver(live, host)
  if (live.focusCleanup) {
    live.focusCleanup()
    live.focusCleanup = null
  }
  live.focusCleanup = installFocusListeners(live, paneId)
  live.term.focus()
  // Reapply the theme on (re)attach (BUG-7 / T60): the per-instance theme watch
  // only runs while a `HelperPane` is mounted, so a pane that was detached AND
  // whose component was unmounted (worktree switched away) misses any theme
  // switch that happened meanwhile. `themeFromCss()` is a `getComputedStyle`
  // already paid on this path, so this makes the attach self-healing at no cost.
  live.term.options.theme = themeFromCss()
  // Force a repaint on (re)attach. Moving `term.element` between hosts via
  // `appendChild` does NOT make the canvas/WebGL renderer repaint, so a pane
  // re-attached after a worktree switch — whose hosted `claude` printed its TUI
  // before the host had painted — shows blank/stale glyphs until something
  // forces a redraw (the documented "renders blank on attach" bug; mirrors the
  // main TerminalPane's theme-watch `refresh`).
  live.term.refresh(0, Math.max(0, live.term.rows - 1))
}

/**
 * Detach `live` from the DOM without disposing. Stops observing resizes, tears
 * down focus listeners (a detached terminal can't receive keyboard input, so
 * its "focused" state is meaningless), unregisters from the shared focus Set,
 * and removes the element from its host. The Terminal + PTY keep running — the
 * PTY keeps streaming into the xterm buffer in the background (issue #10).
 */
function detachLiveHelper(live: LiveHelper, paneId: string): void {
  live.reflowCancel?.()
  if (live.resizeObserver) {
    live.resizeObserver.disconnect()
    live.resizeObserver = null
  }
  if (live.focusCleanup) {
    live.focusCleanup()
    live.focusCleanup = null
  }
  unregisterFocusedPane(paneId)
  const el = live.term.element
  if (el && el.parentNode) el.parentNode.removeChild(el)
  syncHelperShown(live)
}

/**
 * Delivery follows this xterm (S-5b): one that is off the page, on a tab not shown or covered by a
 * view is hidden, and one shown again is revealed. So does its GPU context (S-6): only a shell on
 * screen holds one.
 */
function syncHelperShown(live: LiveHelper): void {
  const host = live.term.element?.parentElement
  const shown = !!host?.isConnected && !live.concealed && !isHiddenTab(host)
  if (shown !== live.onScreen) {
    live.onScreen = shown
    // The renderer before the reveal: the reveal is written at the grid of the one in use.
    if (shown && host) takeGpu(live, host)
    else giveGpuBack(live)
  }
  live.stream?.setShown(shown)
}

/**
 * Draw `live` with WebGL if the renderer is below its context cap, else with DOM until a context is
 * given back, and size its grid for the one it got. A context lost later is not asked for again
 * until the shell leaves the screen.
 */
function takeGpu(live: LiveHelper, host: HTMLElement): void {
  if (live.renderPaused) {
    setRenderPaused(live, false)
    muteDomRenderer(live, false)
  }
  acquireGpuRenderer(
    live.term,
    live,
    undefined,
    () => fitHelper(live, host),
    () => takeGpu(live, host)
  )
  fitHelper(live, host)
  // A DOM renderer that waited off screen draws its rows now, where the widths it measures are real.
  if (!live.gpu && live.onScreen) live.term.refresh(0, live.term.rows - 1)
}

interface RenderServiceInternals {
  _isPaused?: boolean
  _pausedResizeTask?: { flush(): void }
  _renderer?: { value?: { renderRows?: (start: number, end: number) => void } }
}

const renderServiceOf = (live: LiveHelper): RenderServiceInternals | undefined =>
  (live.term as unknown as { _core?: { _renderService?: RenderServiceInternals } })._core
    ?._renderService

/**
 * The DOM renderer a released context leaves behind draws every row, and off screen each cell measures
 * 0 wide, is never cached and costs a forced layout: ten shells leaving together stalled the window for
 * a minute. xterm pauses a terminal off screen, but an IntersectionObserver says so a task late, so say
 * it at once; the shell's own show resumes it.
 */
function setRenderPaused(live: LiveHelper, paused: boolean): void {
  const service = renderServiceOf(live)
  if (!service) return
  service._isPaused = paused
  live.renderPaused = paused
  // xterm queues a resize while it is paused and applies it when it resumes: resuming by hand must too,
  // or a DOM renderer keeps the row elements of the size it had before.
  if (!paused) service._pausedResizeTask?.flush()
}

/**
 * The pause is not enough: a frame queued while the shell streamed still fires on the new renderer, and
 * xterm's selection refresh redraws every row without looking at the pause. Until the shell is shown
 * again that renderer draws nothing.
 */
function muteDomRenderer(live: LiveHelper, muted: boolean): void {
  const renderer = renderServiceOf(live)?._renderer?.value
  if (!renderer) return
  if (muted) renderer.renderRows = (): void => {}
  else delete renderer.renderRows
}

function giveGpuBack(live: LiveHelper): void {
  // A shell with none may be waiting for one: releasing it forgets that too.
  if (!live.gpu) return releaseGpuRenderer(live)
  // Off the page before the addon goes (BUG-337): the DOM renderer it puts back draws every row at
  // once, and on the page each width it measures restyles the whole document.
  const el = live.term.element
  const parent = el?.parentNode
  const focused = !!el?.contains(document.activeElement)
  if (el && parent) parent.removeChild(el)
  setRenderPaused(live, true)
  releaseGpuRenderer(live)
  muteDomRenderer(live, true)
  live.domUnmeasured = true
  if (el && parent) parent.appendChild(el)
  if (focused) live.term.focus()
}

/**
 * Dispose `live` entirely — detach, tear down IPC subscriptions, kill the PTY,
 * dispose the xterm. Used only on explicit pane removal (store remove handler)
 * and window unload. NOT called on worktree navigation.
 */
function disposeLiveHelper(live: LiveHelper, paneId: string): void {
  detachLiveHelper(live, paneId)
  for (const d of live.ioDisposers) {
    try {
      d()
    } catch {
      /* swallow */
    }
  }
  live.ioDisposers = []
  try {
    releaseHelperPty(live, window.api)
  } catch {
    /* already dead */
  }
  // An agent terminal's PTY lives on with no xterm; every other one is gone.
  if (live.stream) {
    if (live.terminalId !== undefined) hidePty(window.api, live.ptyId)
    else forgetPty(live.ptyId)
  }
  try {
    live.term.dispose()
  } catch {
    /* already disposed */
  }
}

/**
 * Window-unload disposer: dispose every live helper xterm, and kill the PTY of each one the
 * operator opened. Unlike `TerminalPane` there is no re-adoption path for those across a
 * renderer reload, so leaving them running would orphan them. An agent terminal's PTY is
 * main's: it stays alive, main re-announces its pane on `renderer:ready`, and the new pane
 * adopts it (T474 §8 case 11). Bound once (see `unloadHandlerRegistered`) and covers every
 * cached pane.
 */
function onBeforeUnload(): void {
  for (const [paneId, live] of liveHelpers) {
    disposeLiveHelper(live, paneId)
  }
  liveHelpers.clear()
}

/**
 * Build a brand-new live terminal for `paneId`: open into the host, measure,
 * spawn the PTY, wire data/exit/input/resize, register in `liveHelpers`, and
 * bind the ResizeObserver + focus listeners. Returns the wired record, or
 * `undefined` if the PTY spawn failed (a toast is surfaced and the xterm is
 * disposed so it doesn't leak).
 */
async function createLiveHelper(
  host: HTMLElement,
  paneId: string
): Promise<LiveHelper | undefined> {
  const term = new Terminal({
    fontFamily:
      getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() ||
      'JetBrains Mono, Menlo, Consolas, monospace',
    fontSize: settings.terminalFontSize,
    lineHeight: TERMINAL_LINE_HEIGHT,
    cursorBlink: true,
    allowTransparency: false,
    // Option+click is Harnu's "reveal this path in Browse files" gesture
    // (`terminal-file-links.ts`). xterm's default would ALSO emit cursor-move
    // escape sequences on that click, landing arrow keys in Claude's composer.
    altClickMovesCursor: false,
    // OSC 8 hyperlinks (Claude Code prints its links this way) bypass
    // WebLinksAddon: xterm handles them itself, and its default handler is a
    // `confirm()` + `window.open()` that `setWindowOpenHandler` denies, so the
    // click asked "Do you want to navigate…" and then opened nothing.
    linkHandler: { activate: openTerminalLink },
    scrollback: 10000,
    theme: themeFromCss()
  })
  term.loadAddon(new WebLinksAddon(openTerminalLink))
  term.loadAddon(new ImageAddon())
  // After the addons: the PTY host answers every query, this terminal none.
  silenceTerminalQueries(term)
  term.open(host)
  await nextTick()

  // Wait for the bundled Nerd Font before measuring so the cell width comes
  // from its metrics, not the fallback's (mirrors `TerminalPane.vue`).
  await ensureTerminalFontLoaded()

  // First pass: span-based estimate so PTY spawns at a sane size.
  // A tab mounted hidden (its group shows another tab, or it waits parked) has no size to measure:
  // it starts at the size main gives an agent terminal and refits the first time it is shown.
  const fs = settings.terminalFontSize
  const hidden = isHiddenTab(host)
  const initial = hidden ? AGENT_TERMINAL_SIZE : measureCells(host, undefined, fs)
  term.resize(initial.cols, initial.rows)
  await nextTick()

  // Second pass: re-measure against xterm's truly-rendered cell metrics and
  // resize again if the row count was off. The span estimate runs hot on
  // rows (xterm pads rows ~6 px taller than `fontSize * lineHeight`), and
  // without this correction the bottom of the helper grid overflows the
  // host's `overflow: hidden` wrapper — clipping Claude TUI's status line,
  // the input row, and the lower portion of xterm's scrollbar.
  const real = hidden ? null : measureXtermCells(host, fs)
  if (real && (real.cols !== term.cols || real.rows !== term.rows)) {
    term.resize(real.cols, real.rows)
  }

  const kind = paneKindToPtyKind(props.pane)
  const claudeSessionId = paneClaudeSessionId(props.pane)
  const shellCommand = paneShellCommand(props.pane)

  // T474: an agent terminal's PTY already exists (main spawned it at `spawn_terminal`), so the
  // pane adopts it instead of creating one — a second PTY here would orphan the first.
  const agentTerminal = isAgentTerminalPane(props.pane) ? props.pane : undefined

  // Before the PTY exists, so its host model can answer the program's first query.
  publishTerminalLooks(term)

  let ptyId: string
  // BUG-13: the pane counts as running again while this launch is prepared.
  helpers.setPaneProcess(props.pane.id, true)
  try {
    ptyId = agentTerminal
      ? agentTerminal.ptyId
      : await window.api.ptyCreate({
          kind,
          cwd: props.pane.cwd,
          cols: term.cols,
          rows: term.rows,
          claudeSessionId,
          ...(shellCommand ? { cmd: shellCommand.cmd, args: shellCommand.args } : {}),
          // T245: read from the REGISTRY, not from a `type === 'review-companion'`
          // literal here — the pane type is what knows it is read-only, and a
          // future read-only type must not have to remember this call site.
          readOnly: paneRegistry[props.pane.type]?.readOnly === true,
          // T247: what the read-only stranger is told about the review it is sitting
          // beside. Pane DATA, so it is read off the pane rather than the registry —
          // a registry entry describes a type, and this differs per companion.
          reviewCorrective: paneReviewCorrective(props.pane),
          // T481: an operator-opened shell registers under its pane id, so an agent can read it
          // once the folder opts in. Every other pane type is not a terminal.
          ...(props.pane.type === 'shell' ? { terminal: { terminalId: props.pane.id } } : {})
        })
  } catch (e) {
    helpers.setPaneProcess(props.pane.id, false)
    ui.pushToast({
      kind: 'danger',
      title: i18n('helperPane.spawnFailed'),
      description: spawnFailureText(e)
    })
    term.dispose()
    return undefined
  }

  const live: LiveHelper = {
    term,
    ptyId,
    ...(agentTerminal ? { terminalId: agentTerminal.terminalId } : {}),
    ioDisposers: [],
    resizeObserver: null,
    focusCleanup: null,
    stream: null,
    concealed: !!props.concealed,
    sizing: false,
    gpu: null,
    onScreen: false,
    domUnmeasured: false,
    renderPaused: false
  }
  // Every later fit waits until xterm draws the terminal (S-12 delta 3).
  live.ioDisposers.push(trackShown(term))

  // Option+click a path in this helper's output → reveal it in the Explorer
  // pane for the stack's worktree. The pane's OWN cwd is what relative paths
  // resolve against, but the reveal always targets the worktree's explorer,
  // which is the only one this stack has. Registered here, after `ptyCreate`
  // succeeded, so the failure paths above never leak the shared Alt tracker's
  // refcount.
  live.ioDisposers.push(
    registerFileLinkProvider(term, {
      root: () => props.worktreePath,
      cwd: () => props.pane.cwd || props.worktreePath,
      resolve: (root, cwd, candidates) => window.api.explorerResolve(root, cwd, candidates),
      onReveal: (path) => helpers.revealInExplorer(props.worktreePath, props.worktreePath, path)
    })
  )

  const hostRestartedLine = (): string => `\r\n\x1b[2m${i18n('terminal.hostRestarted')}\x1b[0m\r\n`

  if (agentTerminal?.exited) {
    // The PTY ended before the operator ever looked (T474 §8 case 5): there is nothing to adopt.
    // Paint what it last printed and say it ended, then leave the pane for the operator to read
    // and close. The stale toast was already raised when the exit happened.
    if (agentTerminal.exited.snapshot) term.write(agentTerminal.exited.snapshot)
    term.write(
      agentTerminal.exited.hostRestart
        ? hostRestartedLine()
        : `\r\n\x1b[2m[${i18n('helperPane.processExited')}]\x1b[0m\r\n`
    )
    liveHelpers.set(paneId, live)
    attachResizeObserver(live, host)
    live.focusCleanup = installFocusListeners(live, paneId)
    syncHelperShown(live)
    return live
  }

  // Which writes are the operator's keys (`key-provenance.ts`): main sends their echo at once.
  const provenance = createKeyProvenance(term)
  live.ioDisposers.push(() => provenance.dispose())

  // Data wiring — single-channel pty:data multiplexer is in preload; the
  // returned disposer removes our callback from the per-id Set. Kept on
  // `ioDisposers` so it survives detach (the PTY keeps filling the buffer).
  // S-5b: with hiding on, output comes through a stream that can reveal it, and an agent
  // terminal's adoption is that reveal.
  const stream =
    window.api.ptyHideEnabled === true
      ? createPtyStream({
          ptyId,
          api: window.api,
          adopt: !!agentTerminal,
          take: (data) => ({ write: (done) => term.write(data, done), drop: () => {} }),
          fit: (done) => {
            const at = term.element?.parentElement
            if (!at?.isConnected) return done()
            fitHelper(live, at)
            whenFitted(term, done)
          },
          reset: () => resetKeepingPlace(term),
          size: (cols, rows) => {
            live.sizing = true
            term.resize(cols, rows)
            live.sizing = false
          },
          write: (data, done) => term.write(data, done)
        })
      : null
  live.stream = stream

  if (stream) {
    live.ioDisposers.push(window.api.onPtyData(ptyId, (data, seq) => stream.data(data, seq)))
    live.ioDisposers.push(() => stream.dispose())
    if (agentTerminal) {
      const input = term.onData((data) =>
        window.api.ptyWrite(ptyId, data, provenance.isOperatorKey(data))
      )
      live.ioDisposers.push(() => input.dispose())
      if (!hidden) window.api.ptyResize(ptyId, term.cols, term.rows)
    } else {
      live.ioDisposers.push(helpers.watchPaneForExit(props.worktreePath, paneId, ptyId))
    }
  } else if (agentTerminal) {
    // Adopt: subscribe first, replay, dedupe (see `adoptTerminal`). The store armed this
    // terminal's exit watch when its pane landed, so none is wired here. `adoptTerminal` also
    // wires the pane's input and keeps its xterm's query replies out of the PTY while the
    // replay parses (main's screen model already answered those, spec §5.4).
    live.ioDisposers.push(await adoptTerminal(window.api, ptyId, term, provenance.isOperatorKey))
    // Main spawned it at 120x30; tell it the size this pane really has (a hidden tab has none yet:
    // it keeps main's size until it is shown and refits).
    if (!hidden) window.api.ptyResize(ptyId, term.cols, term.rows)
  } else {
    live.ioDisposers.push(
      window.api.onPtyData(ptyId, (data) => {
        term.write(data)
      })
    )
    // Exit handling lives in the store: a deliberate exit (the user typed
    // `exit` / Ctrl-D / quit Claude) auto-closes the pane instead of parking it
    // on a dead `[session ended]` line; an exit inside the first 2 s surfaces the
    // stale-session toast and keeps the pane. The returned disposer is kept on
    // `ioDisposers` so an explicit close (X button) tears the watch down too.
    live.ioDisposers.push(helpers.watchPaneForExit(props.worktreePath, paneId, ptyId))
  }

  // A lost terminal process: the pane stays (see `watchPaneForExit`) and says why. Subscribed
  // after the adoption above, so the line follows the replayed scrollback.
  live.ioDisposers.push(
    window.api.onPtyExit(ptyId, (evt) => {
      const line = evt.hostRestart ? hostRestartedLine() : undefined
      if (stream) stream.end(line)
      else if (line) term.write(line)
    })
  )

  // Match TerminalPane's call style: positional args, not an object payload.
  if (!agentTerminal) {
    term.onData((data) => window.api.ptyWrite(ptyId, data, provenance.isOperatorKey(data)))
  }
  term.onResize(({ cols, rows }) => {
    if (!live.sizing) window.api.ptyResize(ptyId, cols, rows)
  })

  // Clipboard, word/char-delete, and font-size chords (design.md §6) — same
  // keymap the main pane uses, so the split behaves identically.
  installTerminalKeymap(term, {
    write: (data) => window.api.ptyWrite(ptyId, data, true),
    pasting: provenance.pasting,
    fontStep: (delta) => settings.setFontSize(settings.terminalFontSize + delta),
    fontReset: () => settings.setFontSize(DEFAULT_TERMINAL_FONT_SIZE)
  })

  liveHelpers.set(paneId, live)
  attachResizeObserver(live, host)
  live.focusCleanup = installFocusListeners(live, paneId)
  syncHelperShown(live)
  // An agent's terminal never takes the keyboard from the operator (tabs shell S-6: it opens unfocused, even when it
  // lands as the shown tab of an empty group).
  if (!agentTerminal) term.focus()
  return live
}

onMounted(async () => {
  // Register the store's remove handler once. It disposes the live terminal
  // when a pane is genuinely removed (X / stale-toast / worktree drop), even
  // if that pane's component is not currently mounted (removal can fire from
  // another worktree). Navigation never calls `removeHelper`, so this path is
  // distinct from the detach-on-unmount path below.
  if (!removeHandlerRegistered) {
    removeHandlerRegistered = true
    helpers.registerRemoveHandler((paneId) => {
      const live = liveHelpers.get(paneId)
      if (!live) return
      disposeLiveHelper(live, paneId)
      liveHelpers.delete(paneId)
    })
  }

  // Bind the window-unload disposer once across all instances. It iterates the
  // whole module-level cache, so a single listener covers every pane; we never
  // remove it (it lives for the page lifetime, like the cache itself).
  if (!unloadHandlerRegistered) {
    unloadHandlerRegistered = true
    window.addEventListener('beforeunload', onBeforeUnload)
  }

  const host = hostRef.value
  // A session pane's terminal belongs to the session host, mounted in the template.
  if (!host || sessionKey.value) return

  const paneId = props.pane.id
  const existing = liveHelpers.get(paneId)
  if (existing) {
    // Reuse path — the PTY + xterm survived a previous unmount (worktree
    // switch). Re-attach the cached terminal; scrollback and the running
    // process are intact.
    attachLiveHelper(existing, host, paneId)
    return
  }

  // Create path. Collapse concurrent creates of the same pane onto one promise
  // so a rapid unmount/remount while the spawn is still in flight never starts
  // a second PTY (I1, mirrors TerminalPane's `creatingTerminals`).
  let pending = creatingHelpers.get(paneId)
  const initiating = !pending
  if (!pending) {
    pending = createLiveHelper(host, paneId)
    creatingHelpers.set(paneId, pending)
    void pending.finally(() => creatingHelpers.delete(paneId))
  }
  const live = await pending
  if (!live) return
  // The initiating mount's `createLiveHelper` already attached into its host.
  // A mount that merely awaited an in-flight create started by an earlier
  // (now-unmounted) mount must re-attach the terminal into ITS own host — and
  // only if this component is still mounted (`hostRef.value` non-null).
  if (!initiating) {
    const currentHost = hostRef.value
    if (currentHost) attachLiveHelper(live, currentHost, paneId)
  }
})

onBeforeUnmount(() => {
  // Detach only — never dispose. The component unmounts on worktree switch
  // (TabPaneLayer's `v-if`), but the PTY + xterm must keep running so the
  // process and scrollback survive (issue #10). Explicit removal disposes via
  // the store's remove handler; window unload disposes via `beforeunload`.
  const live = liveHelpers.get(props.pane.id)
  if (live) detachLiveHelper(live, props.pane.id)
})

// S-5b: a pane off screen or covered is not sent its output. After the DOM shows the change.
watch(
  () => props.concealed,
  (concealed) => {
    const live = liveHelpers.get(props.pane.id)
    if (!live) return
    live.concealed = !!concealed
    syncHelperShown(live)
  },
  { flush: 'post' }
)

/**
 * Terminal font-size broadcast (terminal-font-settings spec §7). Mirrors the
 * theme/font-size watch in `TerminalPane.vue`: push the new size to every live
 * helper terminal — attached or detached — so split panes track the global
 * preference without losing scrollback or killing the PTY. Each mounted
 * `HelperPane` re-measures + resizes its own pane (it owns the matching host);
 * detached panes whose component is unmounted pick the new size up on
 * re-attach via `attachLiveHelper`.
 */
watch(
  () => settings.terminalFontSize,
  async (size) => {
    for (const live of liveHelpers.values()) {
      if (live.term.options.fontSize !== size) live.term.options.fontSize = size
    }
    const live = liveHelpers.get(props.pane.id)
    const host = hostRef.value
    if (!live || !host) return
    // Let xterm repaint its rows at the new font size before measuring — a Vue
    // tick isn't enough since xterm updates cell metrics on its next render
    // frame, so one rAF gives the renderer a frame to flush.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    fitHelper(live, host)
  }
)

/**
 * Terminal theme broadcast (BUG-7 / T60). Mirrors the font-size watch above and
 * `TerminalPane.vue`'s T-3.5 watch: on a theme switch, reapply the new CSS-var
 * palette to EVERY live helper terminal — attached or detached — and force a
 * full repaint, so split/helper terminals that were already open recolour on the
 * spot instead of keeping the palette they read once at construction. The loop
 * scans all of `liveHelpers` (not just this pane), so any mounted `HelperPane`
 * repaints them all — exactly like the font-size broadcast. `nextTick` is
 * required: the theme store's `applyDom` writes `data-theme` on `<html>` in the
 * same flush, so we must wait for it before `themeFromCss()` reads the palette.
 */
watch(
  () => theme.current,
  async () => {
    await nextTick()
    const next = themeFromCss()
    for (const live of liveHelpers.values()) {
      live.term.options.theme = next
      try {
        live.term.refresh(0, Math.max(0, live.term.rows - 1))
      } catch {
        /* refresh can throw if the renderer isn't ready; harmless to skip */
      }
    }
  }
)

function onClose(): void {
  helpers.removeHelper(props.worktreePath, props.pane.id)
}

/**
 * Another pane of this stack is maximized or expanded over this one: its session stays on
 * screen (never parked) but is not visible (tabs shell S-2).
 */

// ---- File drop → path injection (file-explorer Cluster B) ----
// Dragging a file/folder from the OS file manager onto a helper pane injects its
// absolute path straight into THIS pane's own PTY. Helper panes each own their
// PTY (`liveHelpers` keyed by `pane.id`) and are NOT wired into the sessions
// store writer bus, so we escape + write to that PTY directly with the same
// util the store's `injectPathIntoSession` composes — covering every pane type
// (shell, claude, fork) uniformly. `dragOver` drives the affordance.
const dragOver = ref(false)

function onDragOver(e: DragEvent): void {
  // A session pane's own host handles the drop (into the session's PTY).
  if (sessionKey.value) return
  // Only react to OS file drags, not text/element drags inside the app.
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  dragOver.value = true
}

function onDragLeave(e: DragEvent): void {
  // Moving between xterm's nested canvas layers fires `dragleave` on the
  // wrapper; only clear when the pointer truly leaves the pane.
  const related = e.relatedTarget as Node | null
  const host = e.currentTarget as HTMLElement
  if (related && host.contains(related)) return
  dragOver.value = false
}

function onDrop(e: DragEvent): void {
  if (sessionKey.value) return
  e.preventDefault()
  dragOver.value = false
  const files = e.dataTransfer?.files
  if (!files || files.length === 0) return
  const live = liveHelpers.get(props.pane.id)
  if (!live) {
    // No live PTY yet (spawn still in flight or failed) → nothing to write.
    ui.pushToast({
      kind: 'info',
      title: i18n('terminalDrop.notLiveTitle'),
      description: i18n('terminalDrop.notLiveBody')
    })
    return
  }
  for (const file of Array.from(files)) {
    // `File.path` was removed in Electron 32+; resolve via the preload bridge.
    const p = window.api.getPathForFile(file)
    if (!p) continue
    // Mirror the store's injection: backslash-escaped path + one trailing space.
    window.api.ptyWrite(live.ptyId, shellEscapePath(p) + ' ')
  }
}

/** Type icon shown left of the name in the header bar. */
const paneIcon = computed<LucideIcon>(() => {
  if (props.pane.type === 'shell') return TerminalIcon
  if (props.pane.type === 'claude-fork-pending') return GitFork
  if (props.pane.type === 'review-companion') return ChevronRight
  return Bot
})

/**
 * T245 — the review companion's own header. It replaces the generic
 * icon + cwd-basename title with what actually matters about this pane: that
 * the session is a stranger to the branch, and that it cannot write.
 *
 * The read-only state is shown as a WORD, never a bare lock glyph — the same
 * rule the review pane itself follows (PRD R2, "every status dot is rendered
 * together with the word it encodes"). A reader who cannot tell at a glance
 * whether the thing beside the diff can change the diff is exactly the
 * uncertainty this feature exists to remove.
 */

const isReviewCompanion = computed<boolean>(() => props.pane.type === 'review-companion')
// The inset a session has (`lib/terminal-inset.ts`), so a terminal tab's prompt never touches the
// divider on its left. The review companion's top keeps the room its 24px header needs. A side
// session (`sessionKey`) gets the same inset from its own TerminalPane host.
const hostInset = computed<string | undefined>(() => {
  if (sessionKey.value) return undefined
  return isReviewCompanion.value ? terminalInsetStyle(24) : terminalInsetStyle()
})

/**
 * Whether there is a conversation to promote yet. `--session-id` reserves the
 * uuid at spawn, but Claude writes the transcript on the FIRST turn — so until
 * the operator has actually asked something there is nothing to carry over, and
 * a `--resume` would land on "No conversation found with session ID".
 *
 * The button is disabled rather than hidden: a control that appears once you
 * type is a control you cannot find when you go looking for it, and the
 * disabled tooltip is where the rule gets explained.
 */
const canPromote = computed<boolean>(() =>
  props.pane.type === 'review-companion' ? helpers.canPromoteReviewCompanion(props.pane) : false
)

/**
 * T247 AC-26 — "what this session was told", collapsed by default.
 *
 * The corrective is delivered as `--append-system-prompt`, which means it is
 * invisible: it never appears as a turn in the transcript, which is exactly why
 * it is safe to send (no unrequested first response, no ventriloquism) and
 * exactly why it needs a surface. A reviewer who cannot audit what its reader
 * was primed with is back to trusting a black box — the auditability the
 * rejected `prePrompt` design bought by putting a wall of text at the top of
 * every companion. The channel and the disclosure do not have to be the same
 * surface, and treating them as one was that document's false binary.
 *
 * It renders the SAME string main composed, from the SAME pure function over the
 * SAME five scalars — not a re-description of it, which is the shape that goes
 * quietly out of date.
 */
const disclosureOpen = ref(false)

const correctiveText = computed<string>(() =>
  props.pane.type === 'review-companion' ? composeReviewCorrective(props.pane.corrective) : ''
)

/** Promote out of read-only (AC-2b). Ends the review, then re-hosts the same
 * transcript as an ordinary writable session — the single door, taken
 * deliberately, never drifted into. */
function onPromote(): void {
  if (props.pane.type !== 'review-companion') return
  if (!helpers.promoteReviewCompanion(props.worktreePath, props.pane.id)) return
  // Tabs shell S-8: the Review is a tab of this pane's folder; it ends here.
  ui.closeReview(props.worktreePath)
}
</script>

<template>
  <!--
    HelperPane sizing: the host element directly carries `h-full w-full`,
    mirroring TerminalPane.vue:670's pattern. The parent wrapper in
    TabPaneLayer provides the explicit pixel height via flex track sizing
    + `overflow-hidden`, and xterm.js's internal canvas is bounded by
    `h-full`.

    The title bar (design.md §6 — "Header da pane") sits as an ABSOLUTE
    overlay at the top, and the host carries `padding-top: 24px` to make
    room. Keeping the bar out of xterm's flex/layout flow preserves the
    detach/reattach + focus-capture contract that a `flex flex-col` wrapper
    previously broke; `measureCells` already subtracts the host padding, so
    the grid still sizes correctly below the bar.
  -->
  <div
    ref="root"
    class="no-default-ring relative h-full w-full overflow-hidden bg-bg"
    tabindex="-1"
    :data-focus-region="pane.id"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div
      ref="host"
      class="h-full w-full"
      :style="hostInset"
      :aria-label="$t('helperStack.paneLabel')"
    >
      <TerminalPane
        v-if="sessionKey"
        :host-id="pane.id"
        :session-id="sessionKey"
        :register-focus="false"
        :covered="!!concealed"
      />
    </div>
    <!-- Drop affordance (file-explorer Cluster B): ring + centered hint, mirroring
         the main TerminalPane. `pointer-events-none` + z-20 so it sits above the
         header without disturbing drag hit-testing. -->
    <div
      v-if="dragOver"
      class="anim-overlay-fade pointer-events-none absolute inset-0 z-20 flex items-center justify-center ring-1 ring-inset ring-accent-line"
    >
      <span class="rounded-md bg-surface px-2.5 py-1 text-xs text-text-2 shadow-pop">
        {{ $t('terminalDrop.hint') }}
      </span>
    </div>
    <header
      v-if="isReviewCompanion"
      class="@container absolute inset-x-0 top-0 z-10 flex h-6 items-center gap-1.5 border-b border-border bg-surface px-2 text-[11px] text-text-2 transition-colors"
    >
      <!-- Review companion header (T245): what it is, that it cannot write, and
           the one gesture that changes that. A shell's name and agent chip are on its tab. -->
      <component :is="paneIcon" :size="12" :stroke-width="1.6" class="shrink-0 text-accent" />
      <span class="shrink-0 text-text-2">{{ $t('reviewCompanion.title') }}</span>
      <span class="min-w-0 flex-1 truncate text-text-4">{{ $t('reviewCompanion.subtitle') }}</span>
      <span
        class="shrink-0 rounded-full border border-border bg-surface text-text-3"
        style="padding: 1px 7px; font-size: 10px"
        :title="$t('reviewCompanion.readOnlyHint')"
        >{{ $t('reviewCompanion.readOnly') }}</span
      >
      <!-- T247 AC-26 — "what this session was told". The LABEL is UI copy and
             goes through $t(); the corrective itself is model-facing prose and
             deliberately does not (AC-31), so it renders verbatim below. -->
      <button
        class="grid h-[18px] w-[18px] shrink-0 place-items-center rounded text-text-4 transition-colors hover:bg-surface-2 hover:text-text"
        :class="disclosureOpen ? 'bg-surface-2 text-text-2' : ''"
        :title="$t('reviewCompanion.disclosure')"
        :aria-label="$t('reviewCompanion.disclosure')"
        :aria-expanded="disclosureOpen"
        @mousedown.stop
        @click="disclosureOpen = !disclosureOpen"
      >
        <ScrollText :size="11" :stroke-width="1.6" />
      </button>
      <button
        class="flex shrink-0 items-center gap-1 rounded border border-border-2 bg-surface-2 text-text-3 transition-colors hover:border-text-4 hover:text-text disabled:cursor-default disabled:opacity-45 disabled:hover:border-border-2 disabled:hover:text-text-3"
        style="padding: 0 7px; font-size: 10px; height: 18px"
        :disabled="!canPromote"
        :title="
          canPromote ? $t('reviewCompanion.promoteHint') : $t('reviewCompanion.promoteNotYet')
        "
        :aria-label="$t('reviewCompanion.promote')"
        @mousedown.stop
        @click="onPromote"
      >
        <Unlock :size="10" :stroke-width="1.6" />
        <span class="truncate">{{ $t('reviewCompanion.promote') }}</span>
      </button>
    </header>
    <!-- T247 AC-26 — the disclosure body. An absolute overlay under the header
         rather than an inline block: the header is a fixed 24px strip that the
         xterm host is padded around, so growing it would resize the PTY grid
         every time the operator opened the panel. -->
    <div
      v-if="isReviewCompanion && disclosureOpen"
      class="anim-fade-in absolute inset-x-0 top-6 z-20 max-h-[45%] overflow-y-auto border-b border-border bg-surface px-2.5 py-2 shadow-pop"
    >
      <div class="mb-1.5 text-[10px] uppercase tracking-wide text-text-4">
        {{ $t('reviewCompanion.disclosure') }}
      </div>
      <pre
        class="whitespace-pre-wrap break-words font-mono text-[10.5px] leading-relaxed text-text-3"
        >{{ correctiveText }}</pre>
    </div>
  </div>
</template>
