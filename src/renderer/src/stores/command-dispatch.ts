/**
 * Renderer command-dispatch shell for the Harnu MCP server (T25).
 *
 * This is the thin, env-bound half of the renderer control surface: it binds the
 * pure {@link makeCommandRouter} (T17) to the REAL Pinia store actions and to the
 * correlated CommandBridge IPC channel exposed by the preload (added by the
 * integrator — see `seamsForIntegrator`). A validated MCP op arrives over
 * `onRendererCommand` already past the main-process approval gate; we route it
 * through the router and echo the result back via `rendererCommandAck`, closing
 * the bridge's request/ack correlation (`src/main/command-bridge.ts`).
 *
 * ADR-0001 thin-shell: there is no logic here beyond wiring — validation,
 * mint/dedupe rules, and the headless-split contract all live in the pure
 * router/core. The shell only (1) injects the store actions, (2) marshals the
 * IPC message in/out, and (3) emits the renderer-ready handshake so main knows a
 * window is subscribed and safe to actuate against. Env-bound → e2e-only.
 *
 * Every method this file reaches for on `window.api` is part of the MCP renderer
 * surface the integrator adds to the preload (T27). Until then the methods are
 * absent at runtime; every call is feature-detected so a build WITHOUT the
 * preload additions (and the existing renderer unit tests, whose `window.api`
 * stubs omit these methods) stays green — the wiring simply no-ops.
 */

import type { GitMeta } from '../../../preload'
import { i18n } from '../i18n'
import { useSessionsStore } from './sessions'
import { useHelpersStore } from './helpers'
import { useNotificationsStore } from './notifications'
import { useUiStore } from './ui'
import { makeCommandRouter, type CommandRouterActions, type UserTurnResult } from './command-router'
import { sessionTitle } from '../lib/session-label'
import { speech } from '../lib/speech'
import { livePtyIdOf } from '../lib/live-pty-resolver'
import {
  PROMPT_SUBMIT_CAP_MS,
  pasteAndSubmit,
  submitWhenSettled
} from '../components/prompt-inject'
import { buildBracketedPaste } from '../lib/composer-core'
import { operatorInput, pasteNoticeWhenSafe, pasteWhenOperatorQuiet } from '../lib/operator-input'
import { hostViews, visibleSessions } from '../lib/visible-sessions'

/**
 * A correlated command pushed from main over `onRendererCommand`. Mirrors
 * `CommandMessage` in `src/main/command-bridge.ts`: the `requestId` is the token
 * the renderer MUST echo back on ack so the bridge can settle the right pending
 * dispatch.
 */
export interface RendererCommandMessage {
  requestId: string
  command: string
  payload: unknown
}

/**
 * Payload of the fire-and-forget `folders:adopted` push (T26): the worktree main
 * just created + adopted (`git worktree add` → `addUserProject`), plus the git
 * meta it probed. The renderer stashes the git fields so the new placeholder
 * folder groups under its repo from the first frame (see the sessions store's
 * `onFolderAdopted` handler).
 */
export type FolderAdoptedPayload = { path: string; select?: boolean } & GitMeta

/** Payload of the symmetric `folders:removed` push (T26): the worktree path dropped. */
export interface FolderRemovedPayload {
  path: string
}

/**
 * Payload of `session:ready` (T23): a freshly-spawned session's PTY has its
 * `claude` REPL up and is ready to accept input. `sessionKey` is the PTY session
 * key — the synthetic id at spawn time (the agent synthetic for an MCP-created
 * session). Gates the agent prompt injection in `TerminalPane`.
 */
export interface SessionReadyPayload {
  sessionKey: string
}

/**
 * The window.api surface the MCP renderer wiring depends on. Added to the
 * preload by the integrator (T27); typed here so this file (and its consumers)
 * compile against an explicit contract instead of a loose cast, and so the
 * integrator has the exact channel signatures in one place.
 */
export interface McpRendererApi {
  /** Subscribe to correlated commands pushed from the CommandBridge. Returns an unsubscribe fn. */
  onRendererCommand(cb: (msg: RendererCommandMessage) => void): () => void
  /** Echo a dispatch result back to main, settling the bridge request `requestId`. */
  rendererCommandAck(requestId: string, result: unknown): void
  /** One-shot handshake: tell main the renderer is subscribed and safe to actuate. */
  rendererReady(): void
  /** Subscribe to per-session "REPL ready" events. Returns an unsubscribe fn. */
  onSessionReady(cb: (payload: SessionReadyPayload) => void): () => void
  /** Subscribe to worktree-adopt pushes. Returns an unsubscribe fn. */
  onFolderAdopted(cb: (payload: FolderAdoptedPayload) => void): () => void
  /** Subscribe to worktree-removed pushes. Returns an unsubscribe fn. */
  onFolderRemoved(cb: (payload: FolderRemovedPayload) => void): () => void
  /** Resolve the live PTY id for a session key, or `null` if none is running. */
  ptyIdForSession(sessionKey: string): Promise<string | null>
}

/**
 * Narrow `window.api` to the (integrator-provided) MCP surface, tolerating its
 * absence. Returns a `Partial` so every consumer feature-detects each method
 * (`typeof api.x === 'function'`) before calling — keeping builds/tests without
 * the preload additions green.
 */
export function getMcpApi(): Partial<McpRendererApi> {
  if (typeof window === 'undefined') return {}
  const api = (window as { api?: unknown }).api
  if (!api) return {}
  return api as Partial<McpRendererApi>
}

/**
 * Build the {@link CommandRouterActions} from the live Pinia stores. This is the
 * "REAL store actions injected" seam: `session.create` rides the sessions
 * store's non-deduped agent-create path; `pane.split` rides the helpers store's
 * headless append. Resolved lazily (inside the function) so the
 * stores' active pinia is the caller's.
 *
 * Exported (only) so the 2026-07-13 agent-pane-routing regression is directly
 * pinnable against real Pinia stores (`agent-pane-routing.test.ts`) — this
 * shell has no other exercised surface, since `wireCommandDispatch` is
 * env-bound (IPC) and coverage-excluded.
 */
export function buildDispatchActions(): CommandRouterActions {
  const sessions = useSessionsStore()
  const helpers = useHelpersStore()
  const notifications = useNotificationsStore()
  return {
    folderExists: (path) => sessions.folderExists(path),
    // BUG-18: forward ALL three args. The lambda previously dropped the 3rd
    // (`bootOverride`), so an agent's `{ model: 'haiku' }` never reached the
    // synthetic entry → the spawn used the operator's global model while the MCP
    // ACK still echoed the requested one. The router (command-router.ts) passes
    // bootOverride as the 3rd arg; this env-bound shell must relay it verbatim.
    insertAgentSession: (session, prePrompt, bootOverride, opts) =>
      sessions.insertAgentSession(session, prePrompt, bootOverride, opts),
    // Every action below is the AGENT path — the only way a pane reaches the
    // store without a human click (the strip menus' Explorer, FolderMenu,
    // TabPaneLayer drag-drop all call the store directly). `origin: 'agent'`
    // is free to stamp here (2026-07-13 agent-pane-routing design §Origin);
    // the store uses it to drive the unseen-panes badge + coalesced alert.
    addShellHelper: (worktreePath, cwd, terminal) =>
      helpers.addShellHelper(worktreePath, cwd, {
        origin: 'agent',
        ...(terminal ? { terminal } : {})
      }),
    addResumeHelper: (worktreePath, sessionId, cwd) =>
      helpers.addResumeHelper(worktreePath, sessionId, cwd, { origin: 'agent' }),
    // T74 `open_file`: headless, background markdown viewer append (dedup + cap in the store).
    // BUG-20/BUG-26 (2026-07-13 agent-pane-routing design): routing by the
    // CALLER's folder (`worktreePath`, as the router passed it) is correct —
    // the earlier hijack that re-read `sessions.selectedSession?.projectPath`
    // at dispatch time is what caused the misroute (a pane landing in
    // whichever folder the operator happened to be looking at, not the one
    // that asked for it). Invisibility is now solved upstream instead: main
    // canonicalizes the caller's folder against the known folders BEFORE it
    // ever becomes a routing key (`tool-handlers.ts`'s `resolvePaneFolder`),
    // so `worktreePath` here is always a real, rendered stack.
    addMarkdownHelper: (worktreePath, filePath, cwd) =>
      helpers.addMarkdownHelper(worktreePath, filePath, cwd, { origin: 'agent' }),
    // T218 U4: the `*.capycanvas.json` arm of the same `open_file` — the router
    // picks which of the two by suffix. Same `origin: 'agent'` stamp, so an
    // agent-opened board badges as unseen rather than stealing focus.
    addCanvasHelper: (worktreePath, filePath, cwd) =>
      helpers.addCanvasHelper(worktreePath, filePath, cwd, { origin: 'agent' }),
    // T564 U1: a browser pane main created for an agent; background and badged like every agent pane.
    addBrowserHelper: (worktreePath, spec) =>
      helpers.addBrowserHelper(worktreePath, spec, { origin: 'agent' }),
    // T569 U2 `session.userTurn`: a page event (later a comment) becomes a user turn in the owner session, else
    // the folder's selected one. Same paste + quiescence-submit path as a lesson result (`MarkdownPane`).
    deliverUserTurn: ({ sessionId, folder, text, source }) => {
      // T545 D7: a message notice goes to exactly its recipient, never to the folder's selected
      // session; main keeps it queued while this answers `parked`, and main writes the Activity row.
      // Review of #563: never on top of the operator's draft, never because a cap ran out, and the
      // bytes go through main, which writes them only if the session is still idle in that tick.
      if (source === 'message') {
        const ptyId = sessionId === null ? null : livePtyIdOf(sessionId)
        if (sessionId === null || !ptyId) return { held: true }
        const key = sessionId
        const guarded = (id: string, data: string): Promise<'written' | 'busy' | 'gone'> =>
          window.api.messageWriteNotice({ sessionKey: key, ptyId: id, data })
        return pasteNoticeWhenSafe(
          {
            tracker: operatorInput,
            now: () => Date.now(),
            setTimer: (fn, ms) => setTimeout(fn, ms),
            write: async (id, line) => {
              if (livePtyIdOf(key) !== id) return 'gone'
              const r = await guarded(id, buildBracketedPaste(line))
              if (r !== 'written') return r
              // Answer only once the Enter went out: main disarms the guard when this answers.
              await new Promise<void>((resolve) => {
                let done = false
                const finish = (): void => {
                  if (done) return
                  done = true
                  resolve()
                }
                submitWhenSettled(id, (d) => void guarded(id, d).finally(finish))
                setTimeout(finish, PROMPT_SUBMIT_CAP_MS + 1000)
              })
              return 'pasted'
            }
          },
          ptyId,
          text
        ).then((r): UserTurnResult =>
          r === 'pasted'
            ? { delivered: true, sessionId: key }
            : r === 'busy'
              ? { busy: true, sessionId: key }
              : { parked: true, sessionId: key }
        )
      }
      const owner = sessionId !== null && sessions.findSessionById(sessionId) ? sessionId : null
      const selected = sessions.selectedId
      const selectedHere =
        selected !== null &&
        sessions.folders.some(
          (f) => f.path === folder && f.sessions.some((s) => s.sessionId === selected)
        )
      const target = owner ?? (selectedHere ? selected : null)
      if (!target) {
        // Neither the owner nor a selected session of the folder: the event is held on the pane. A comment
        // has its own answer (main copies it to the clipboard and the composer says so), so no toast here;
        // a walk turn waits in the run's outbox and the walk pane says so (S-3), so none here either.
        if (source === 'page-event') {
          useUiStore().pushToast({
            kind: 'warning',
            title: i18n.global.t('browserPane.pageEvent.heldTitle'),
            description: i18n.global.t('browserPane.pageEvent.heldBody')
          })
        }
        return { held: true }
      }
      const ptyId = livePtyIdOf(target)
      if (!ptyId) return { parked: true, sessionId: target }
      // Never interleave with the operator's own keystrokes in that terminal (spec §8.7 step 5): the paste waits
      // until they have been quiet for 1500 ms. The ack comes AFTER the paste really happened, so a comment stays
      // a draft until then; a terminal that died during the wait answers `parked` and main wakes the session.
      const title = (() => {
        const found = sessions.findSessionById(target)
        return found ? sessionTitle(found, sessions.allSessions, i18n.global.t) : ''
      })()
      return pasteWhenOperatorQuiet(
        {
          tracker: operatorInput,
          now: () => Date.now(),
          setTimer: (fn, ms) => setTimeout(fn, ms),
          paste: (id, body) => {
            if (livePtyIdOf(target) !== id) return false
            pasteAndSubmit(id, body)
            return true
          }
        },
        ptyId,
        text
      ).then((pasted): UserTurnResult => {
        if (!pasted) return { parked: true, sessionId: target }
        notifications.notify({
          ts: Date.now(),
          source: 'agent',
          kind: 'info',
          title:
            source === 'page-event'
              ? i18n.global.t('browserPane.pageEvent.sent')
              : i18n.global.t(
                  source === 'walk' ? 'testWalk.turn.sent' : 'browserPane.pageEvent.sentComment',
                  { session: title || target.slice(0, 8) }
                ),
          sessionId: target,
          folderPath: folder
        })
        return { delivered: true, sessionId: target }
      })
    },
    closeHelperByPath: (worktreePath, path) => helpers.closeHelperByPath(worktreePath, path),
    closeHelperById: (worktreePath, paneId) => helpers.closeHelperById(worktreePath, paneId),
    isPaneUnsaved: (worktreePath, ref) => helpers.isPaneUnsaved(worktreePath, ref),
    // T113 (background drain): the board-dispatch spawn WITHOUT selection — the
    // synthetic boots via the BUG-23 background runner, so the drain never yanks
    // the operator's focus; the reaper still surfaces a boot that never PTYs.
    dispatchCardSession: (folderPath, prompt, bootOverride, opts) => {
      // BUG-40 §3.2: dispatchCardSession now returns a discriminated result;
      // this bridge's own external contract (CommandRouterActions) stays
      // `string | null` — unwrap here rather than widen every consumer.
      const result = sessions.dispatchCardSession(folderPath, prompt, bootOverride, {
        select: false,
        ...(opts?.provider ? { provider: opts.provider } : {})
      })
      if (!result.ok) return null
      sessions.enqueueAgentBoot(result.sessionId)
      sessions.armAgentBootDeadline(result.sessionId)
      return result.sessionId
    },
    // BUG-63: register a just-created worktree's folder into the live model
    // SYNCHRONOUSLY, before the router calls `dispatchCardSession` above —
    // mirrors `RoadmapBoard.vue`'s `spawnAndBind` (BUG-40) for the background
    // drain path, which has no direct Pinia access and can only reach the
    // renderer through this same correlated command.
    registerFolder: (payload) => {
      sessions.registerFolderImmediate(payload)
    },
    // T113: boot-prompt labels live in renderer i18n; main asks over the bridge.
    bootPromptLabels: () => ({
      heading: i18n.global.t('roadmap.boot.heading'),
      framing: i18n.global.t('roadmap.boot.framing'),
      specLabel: i18n.global.t('roadmap.boot.specLabel'),
      specFileHint: i18n.global.t('roadmap.boot.specFileHint'),
      closure: i18n.global.t('roadmap.boot.closure')
    }),
    // T116 `notify`: fold the agent's call into the same notification history
    // `pushToast` funnels every durable toast through (`stores/ui.ts`) — `ts` is
    // stamped here (the env-bound shell), not the pure router, matching how
    // `pushToast` stamps its own `Date.now()` at the call site.
    // T215 `session.wake`: queue the background resume of a parked session so a
    // brokered peer message has a live process to reach. Headless by
    // construction — the queue's runner in `TerminalPane` boots detached and
    // never touches `selectedId`.
    wakeSession: (sessionId) => sessions.enqueueSessionWake(sessionId),
    // Loaded on the first call: the drawing library reads the browser as soon as it is imported,
    // and this module is imported by screens that never draw.
    drawCanvasPicture: (request) =>
      import('../lib/canvas-picture').then((m) => m.drawBoardPicture(request)),
    // T238 `speak`: the voice engine + where the operator's attention is. The
    // ROUTER decides (focus rule, mute, engine off) — this only reports state and
    // hands over an utterance that already passed. Deliberately nowhere near
    // `notifyAgent` below: speech leaves no row and raises no toast.
    speechContext: () => ({
      enabled: speech.state.enabled,
      muted: speech.state.muted,
      windowFocused: sessions.windowFocused,
      visibleIds: [...visibleSessions(hostViews.values())]
    }),
    speakUtterance: ({ text, sessionId, focus }) => {
      // Fire-and-forget: `speak` resolves when the AUDIO finishes, which can be
      // tens of seconds — far past the bridge deadline the ack has to beat. The
      // engine never rejects (T237), so there is no failure to swallow here.
      void speech.speak(text, { source: 'agent', ...(sessionId ? { sessionId } : {}), focus })
    },
    notifyAgent: ({ folderPath, title, description, kind, sessionId, i18n: keys }) => {
      // Automations P1: a main-built notice reads in the operator's language when the key exists.
      const tr = (key: string | undefined, fallback: string | undefined): string | undefined =>
        key && i18n.global.te(key) ? i18n.global.t(key, keys?.params ?? {}) : fallback
      const text = tr(keys?.descriptionKey, description)
      return notifications.notify({
        ts: Date.now(),
        source: 'agent',
        kind,
        title: tr(keys?.titleKey, title) ?? title,
        ...(text ? { description: text } : {}),
        ...(sessionId ? { sessionId } : {}),
        folderPath
      }).id
    }
  }
}

/**
 * Subscribe the renderer to the CommandBridge, route each correlated command
 * through the pure router bound to the real store actions, ack the result, and
 * emit the renderer-ready handshake. Called once from the sessions store's
 * `init()`; the returned disposer (pushed onto the store's cleanup registry)
 * unsubscribes on HMR / unload.
 *
 * No-op (returns a noop disposer) when the MCP preload surface is absent — so a
 * build without the integrator's preload additions, and the existing renderer
 * unit tests, stay green.
 *
 * @returns an unsubscribe function for the `onRendererCommand` listener.
 */
export function wireCommandDispatch(): () => void {
  const api = getMcpApi()
  if (typeof api.onRendererCommand !== 'function') return () => {}

  const dispatch = makeCommandRouter(buildDispatchActions())

  const off = api.onRendererCommand((msg) => {
    if (!msg || typeof msg !== 'object') return
    const { requestId, command, payload } = msg as RendererCommandMessage
    const ack = (result: unknown): void => {
      try {
        api.rendererCommandAck?.(requestId, result)
      } catch {
        // Bridge torn down mid-flight (window closing) — drop the ack; the
        // dispatch deadline on the main side evicts the request.
      }
    }
    const failed = (err: unknown): { ok: false; error: string } => ({
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    })
    try {
      const result = dispatch(command, payload)
      // `session.userTurn` may wait for the operator to stop typing before it pastes: its ack is a promise.
      if (result instanceof Promise) result.then(ack, (err) => ack(failed(err)))
      else ack(result)
    } catch (err) {
      // The router already catches thrown actions; this guards the marshaling
      // itself so a malformed message never escapes the IPC callback.
      ack(failed(err))
    }
  })

  // Handshake: the command channel is live, so main may actuate against us.
  try {
    api.rendererReady?.()
  } catch {
    /* ignore — main not listening yet */
  }

  return typeof off === 'function' ? off : () => {}
}
