import type { IDisposable, ITerminalAddon, Terminal } from '@xterm/xterm'
import { WebglAddon } from '@xterm/addon-webgl'

/**
 * GPU (WebGL) rendering for the visible terminal (BUG-267).
 *
 * xterm's default DOM renderer rebuilds row `<span>`s on every output burst,
 * which forces 100–175 ms layouts on the renderer main thread. The WebGL
 * renderer paints to a canvas instead, so no DOM layout happens.
 *
 * Lifecycle contract (see CLAUDE.md "Terminal embedding"): every session keeps a
 * long-lived `Terminal`, but only one that is ON SCREEN may hold a WebGL context —
 * Chromium caps live contexts (~16) and a fleet easily exceeds that. So the
 * context is acquired when a terminal comes on screen and released when it
 * leaves, and never more than `MAX_GPU_CONTEXTS` are held: past that a terminal
 * stays on the DOM renderer. Disposing the addon makes xterm fall back to its DOM
 * renderer, which is also the failure path: WebGL unavailable, context creation
 * failing, or `onContextLoss`.
 */

/** Below Chromium's ~16, so the browser never drops a terminal's context to make room. */
export const MAX_GPU_CONTEXTS = 14

/** The slice of `WebglAddon` this module relies on (keeps the logic testable). */
export interface GpuAddon extends ITerminalAddon {
  onContextLoss: (cb: () => void) => IDisposable
  /** Hand the GL context back to the browser; called once the addon is disposed. */
  loseContext?: () => void
}

/**
 * Disposing xterm's WebGL addon removes its canvas but leaves the context to the garbage collector, and
 * Chromium counts it until then: a few layout flips later it warns "Too many active WebGL contexts" and
 * drops the oldest, a live terminal's. So a released context is handed back at once.
 */
class ReleasingWebglAddon extends WebglAddon implements GpuAddon {
  loseContext(): void {
    const gl = (this as unknown as { _renderer?: { _gl?: WebGL2RenderingContext } })._renderer?._gl
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

interface GpuHandle {
  addon: GpuAddon
  lossSub: IDisposable
}

/** Per-terminal slot the caller stores on its `LiveTerminal` record. */
export interface GpuRendererState {
  gpu: GpuHandle | null
}

export interface GpuRendererDeps {
  createAddon: () => GpuAddon
  log: (message: string, error?: unknown) => void
}

const defaultDeps: GpuRendererDeps = {
  createAddon: () => new ReleasingWebglAddon(),
  log: (message, error) => console.warn(message, error)
}

let liveContexts = 0
let fallbackLogged = false
/** Terminals the cap refused that asked to hear of room, oldest first. */
const waiting = new Map<GpuRendererState, () => void>()

/** Number of WebGL contexts currently held by terminals. Test seam. */
export function liveGpuContextCount(): number {
  return liveContexts
}

/** Reset module state between tests. */
export function resetGpuRendererForTests(): void {
  liveContexts = 0
  fallbackLogged = false
  waiting.clear()
}

function logFallbackOnce(deps: GpuRendererDeps, reason: string, error?: unknown): void {
  if (fallbackLogged) return
  fallbackLogged = true
  deps.log(`[terminal] WebGL renderer unavailable (${reason}); using the DOM renderer`, error)
}

/**
 * Switch `term` to the WebGL renderer. Returns true when a context is now held,
 * false when it stays on the DOM renderer (the cap is reached, or WebGL failed).
 * Idempotent, never throws. `term` must already be opened and attached to the
 * document.
 *
 * `onContextLost` runs after a later context loss, once xterm is back on the DOM
 * renderer: the DOM and WebGL cells differ in size, so the caller re-fits the
 * grid there. Its errors are swallowed (it runs inside a WebGL event handler).
 *
 * `onRoom` is for a terminal that stays on screen when the cap refuses it: it runs
 * once, on a later task, after another terminal gives a context back, and may
 * acquire again. A lost context or a failed start is not room. Releasing the
 * refused terminal forgets it.
 */
export function acquireGpuRenderer(
  term: Pick<Terminal, 'loadAddon'>,
  state: GpuRendererState,
  deps: GpuRendererDeps = defaultDeps,
  onContextLost?: () => void,
  onRoom?: () => void
): boolean {
  if (state.gpu) return true
  if (liveContexts >= MAX_GPU_CONTEXTS) {
    if (onRoom) waiting.set(state, onRoom)
    return false
  }
  waiting.delete(state)
  let addon: GpuAddon | null = null
  try {
    addon = deps.createAddon()
    const created = addon
    const lossSub = created.onContextLoss(() => {
      dropGpuRenderer(state)
      logFallbackOnce(deps, 'context lost')
      try {
        onContextLost?.()
      } catch {
        /* a failed re-fit must not break the event handler */
      }
    })
    state.gpu = { addon: created, lossSub }
    liveContexts++
    term.loadAddon(created)
    return true
  } catch (error) {
    dropGpuRenderer(state)
    try {
      addon?.dispose()
    } catch {
      /* already torn down */
    }
    logFallbackOnce(deps, 'initialisation failed', error)
    return false
  }
}

/** Free the WebGL context (xterm reverts to the DOM renderer). Idempotent. */
export function releaseGpuRenderer(state: GpuRendererState): void {
  waiting.delete(state)
  if (!state.gpu) return
  dropGpuRenderer(state, true)
  // Later, not inside the release: a session switch gives one context back to take it again.
  if (waiting.size) setTimeout(offerRoom, 0)
}

function offerRoom(): void {
  for (const [state, onRoom] of [...waiting]) {
    if (liveContexts >= MAX_GPU_CONTEXTS) return
    waiting.delete(state)
    onRoom()
  }
}

function dropGpuRenderer(state: GpuRendererState, handBack = false): void {
  const handle = state.gpu
  if (!handle) return
  state.gpu = null
  liveContexts = Math.max(0, liveContexts - 1)
  try {
    handle.lossSub.dispose()
  } catch {
    /* ignore */
  }
  try {
    handle.addon.dispose()
  } catch {
    /* ignore */
  }
  // One the browser took is already gone: only a release hands a context back.
  if (!handBack) return
  try {
    handle.addon.loseContext?.()
  } catch {
    /* ignore */
  }
}
