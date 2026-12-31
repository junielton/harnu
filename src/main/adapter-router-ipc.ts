/**
 * The router's shell (T545 C4): starts the adapters' event sources and tells the renderer which row
 * each launched session is bound to.
 *
 * `adapter:identity-bound` streams every `identity.bound` (`{ harnuSessionId, nativeId, address }`),
 * which the sessions store uses to bind a `synthetic-<uuid>` row to its transcript when that
 * transcript lands. `adapter:identity-released` streams a binding main dropped (its row migrated or
 * its PTY exited), so the store stops serving it. `adapter:bindings` answers the live list for a
 * renderer that reloaded. `adapter:signal` streams a session's "no signal" verdict and its
 * `unknown` state as they flip (T545 C5), and `adapter:signals` answers the ones set now. The
 * channel names are provider-neutral already; the `claude:*` rename (ADR-0028 §11) does not touch
 * them.
 */
import { app, ipcMain, type BrowserWindow } from 'electron'
import type { AdapterNotice } from '../shared/agent-adapter'
import {
  addDropSink,
  addReleaseSink,
  addRouterSink,
  adapterBindings,
  firstEventMs,
  readsHooks,
  sessionAddress,
  startAdapterRouter
} from './adapter-router'
import {
  createSignalMonitor,
  installSignalMonitor,
  noSignalDeadlineMs,
  signalSnapshot,
  type SessionSignalWire
} from './session-signal'
import { serverPort } from './server-port'
import { runFile } from './spawn-runner'
import { ingestAdapterTelemetry } from './telemetry-store'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'
import {
  adapterFor,
  cleanupDisabledClients,
  knownProviders,
  listsOnlyOwnSessions,
  livenessCountsFromFor,
  MANIFEST_WARM_DELAY_MS,
  mintsSessionIdFor,
  probeManifest
} from './adapter-registry'
import { refreshAdapterSessions, startAdapterSessionSource } from './adapter-sessions'
import {
  bootOwnSessions,
  createOwnSessionLedger,
  OWN_LEDGER_FILE,
  recordOwnSessions
} from './own-session-ledger'
import { join } from 'node:path'
import { applyProviderSessions } from './fleet-model'
import { loadExperimentalClients } from './experimental-clients'
import { readExperimentalClientsSetting } from './settings'
import { observeRouted } from './detect/task-state-hub'
import { resolveSessionAlias } from './pty'
import { messagePromptPort } from './message-delivery'
import { armedFolderOf } from './orchestrator-guard'

/** One `identity.bound`, as the renderer reads it. */
export interface IdentityBoundWire {
  harnuSessionId: string
  nativeId: string
  /** The address the session is known by from now on (the bare id for Claude). */
  address: string
  /** The client named the session itself, so the id names one that exists. False: Harnu chose the id. */
  idFromClient: boolean
}

/** A row's binding was dropped: its session was let go of. */
export interface IdentityReleasedWire {
  harnuSessionId: string
  /** Its terminal had just made the conversation it was on, and nothing was said in it. */
  blank?: true
}

let adapterNoticeSink: ((n: AdapterNotice) => unknown) | null = null

/** T545 E6: where an adapter's notice is shown; main sets it once the command bridge exists. */
export function setAdapterNoticeSink(fn: ((n: AdapterNotice) => unknown) | null): void {
  adapterNoticeSink = fn
}

/** T545 F5: a signal of a row that moved, and then went on with a session that has no row yet. */
function atItsRow(wire: SessionSignalWire): SessionSignalWire {
  const row = resolveSessionAlias(wire.harnuSessionId)
  return row === wire.harnuSessionId || row === wire.nativeId
    ? wire
    : { ...wire, harnuSessionId: row }
}

export function registerAdapterRouter(getWindow: () => BrowserWindow | null): void {
  // T545 E5: the sessions Harnu started for a client that lists only its own (Antigravity), kept
  // across restarts. Its row stays listed after the router's binding is spent (the row migrated, or
  // its process ended) and after Harnu restarts. Claude and Copilot are never written there.
  const ownSessions = createOwnSessionLedger({
    file: join(app.getPath('userData'), OWN_LEDGER_FILE),
    ownOnly: listsOnlyOwnSessions
  })
  const ownLoaded = ownSessions.load()
  recordOwnSessions(ownSessions, addRouterSink, listsOnlyOwnSessions, ownLoaded)
  addRouterSink(({ provider, address, event }) => {
    if (event.type !== 'identity.bound') return
    // T545 D2: a client's fresh launch lands as its own row at once, not at the next listing.
    void refreshAdapterSessions(provider, { fresh: true })
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    const wire: IdentityBoundWire = {
      // T545 F5: the row as it is now. Its terminal can go on with another session after it moved.
      harnuSessionId: resolveSessionAlias(event.harnuSessionId),
      nativeId: event.nativeId,
      address: address || sessionAddress(provider, event.nativeId),
      idFromClient: !mintsSessionIdFor(provider)
    }
    win.webContents.send('adapter:identity-bound', wire)
  })
  // T545 F5: a client can list a conversation only once it has a turn, so its row is looked for when a
  // turn starts or ends, until it has it. A client with hooks keeps to its own listing's pace.
  addRouterSink(({ provider, event }) => {
    if (event.type !== 'state.changed' || readsHooks(provider)) return
    const { harnuSessionId: row, nativeId } = event.ref
    if (row === undefined || nativeId === undefined || resolveSessionAlias(row) === nativeId) return
    void refreshAdapterSessions(provider, { fresh: true })
  })
  // T545 F5: the rows whose terminal is on a conversation it just made, until a turn starts there. One
  // Harnu lost sight of can have had a turn.
  const blank = new Set<string>()
  addRouterSink(({ event }) => {
    const row = event.ref.harnuSessionId
    if (event.type === 'identity.bound') {
      if (event.blank) blank.add(event.harnuSessionId)
      else blank.delete(event.harnuSessionId)
    } else if (event.type === 'state.changed' && event.state !== 'idle' && row !== undefined) {
      blank.delete(row)
    }
  })
  // T545 C5: the event channel's liveness (M) and the adapter's `unknown`, per launched session.
  const signals = createSignalMonitor({
    deadlineMs: (provider) => noSignalDeadlineMs(firstEventMs(provider)),
    // T545 E5: a client whose first event fires on the first prompt counts M from there.
    countsFrom: livenessCountsFromFor,
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return t
    },
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    onChange: (wire) => {
      const win = getWindow()
      if (!win || win.isDestroyed()) return
      win.webContents.send('adapter:signal', atItsRow(wire))
    }
  })
  installSignalMonitor(signals)
  addRouterSink((routed) => signals.observe(routed))
  // T545 F5: the state of a client without hooks, for the dot and everything else that reads it.
  addRouterSink((routed) => observeRouted(routed, getWindow, resolveSessionAlias))
  // T545 F5: its context and tokens, for the footer. Claude's come from the status line.
  addRouterSink(({ provider, address, event }) => {
    if (provider === DEFAULT_SESSION_PROVIDER) return
    const row = event.ref.harnuSessionId
    const key = row !== undefined ? resolveSessionAlias(row) : address
    if (key) ingestAdapterTelemetry(key, event)
  })
  // T545 E1: an early event dropped before its binding leaves the awaiting rows with "no signal".
  addDropSink((_provider, rows) => signals.noteDropped(rows))
  ipcMain.handle('adapter:signals', (): SessionSignalWire[] => signalSnapshot().map(atItsRow))
  addReleaseSink((harnuSessionId) => {
    const wasBlank = blank.delete(harnuSessionId)
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    for (const row of new Set([harnuSessionId, resolveSessionAlias(harnuSessionId)])) {
      const wire: IdentityReleasedWire = {
        harnuSessionId: row,
        ...(wasBlank ? { blank: true } : {})
      }
      win.webContents.send('adapter:identity-released', wire)
    }
  })
  ipcMain.handle('adapter:bindings', (): IdentityBoundWire[] =>
    adapterBindings().map((b) => ({
      harnuSessionId: resolveSessionAlias(b.harnuSessionId),
      nativeId: b.nativeId,
      address: sessionAddress(b.provider, b.nativeId),
      idFromClient: !mintsSessionIdFor(b.provider)
    }))
  )
  const log = {
    info: (m: string) => console.info(`[adapter] ${m}`),
    warn: (m: string) => console.warn(`[adapter] ${m}`),
    error: (m: string) => console.error(`[adapter] ${m}`)
  }
  // The experimental-clients flag (T545 D1) decides which adapters exist, so it is read first.
  void loadExperimentalClients(readExperimentalClientsSetting)
    // T545 E4: a client turned off by hand still has its leftovers removed (only where it left any).
    .then(() => cleanupDisabledClients())
    .then(() =>
      // T545 E5: the ledger is read before the router starts and before the first listing, then
      // conversations whose folder is gone are pruned (one Harnu could not check stays).
      bootOwnSessions({
        ledger: ownSessions,
        loaded: ownLoaded,
        providers: knownProviders,
        ownOnly: listsOnlyOwnSessions,
        existsFor: (provider) => {
          const adapter = adapterFor(provider)
          const exists = adapter.sessionExists?.bind(adapter)
          return exists ? (nativeId) => exists({ harnuSessionId: nativeId, nativeId }) : undefined
        },
        startRouter: () =>
          startAdapterRouter(
            knownProviders(),
            {
              dataDir: app.getPath('userData'),
              log,
              // T545 D7: a terminal client's adapter pastes a message notice at an idle prompt.
              prompt: messagePromptPort,
              runFile: (file, args, opts) => runFile(file, args, opts),
              // T545 F3: a server-shaped adapter runs its server through the host.
              servers: serverPort(),
              // T545 F6: an orchestrator session is never opened without its guard.
              armedFolderOf
            },
            {
              // T545 E5: a client that lists only its own sessions reads them from the ledger.
              ownSessions: (provider) => ownSessions.entries(provider),
              // T545 E6: an adapter's notice goes to the Activity history.
              notice: (_provider, n) => adapterNoticeSink?.(n) ?? { ok: false, error: 'NO_SINK' }
            }
          )
      })
    )
    .then(() => {
      // T545 D2: other clients' own sessions join the fleet, after the manifests are warmed.
      const timer = setTimeout(() => {
        startAdapterSessionSource({
          providers: knownProviders,
          manifest: probeManifest,
          list: (provider, req) => {
            const adapter = adapterFor(provider)
            return adapter.listSessions
              ? adapter.listSessions(req)
              : Promise.reject(new Error('no listing'))
          },
          liveNativeIds: (provider) => {
            const ids = new Set(ownSessions.ids(provider))
            for (const b of adapterBindings()) if (b.provider === provider) ids.add(b.nativeId)
            return ids
          },
          apply: applyProviderSessions
        })
      }, MANIFEST_WARM_DELAY_MS)
      timer.unref?.()
    })
    .catch((err) => console.error('[adapter-router] start failed', err))
}
