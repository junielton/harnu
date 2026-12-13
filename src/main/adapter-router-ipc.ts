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
import {
  addDropSink,
  addReleaseSink,
  addRouterSink,
  adapterBindings,
  firstEventMs,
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
import { runFile } from './spawn-runner'
import {
  adapterFor,
  knownProviders,
  listsOnlyOwnSessions,
  livenessCountsFromFor,
  MANIFEST_WARM_DELAY_MS,
  probeManifest
} from './adapter-registry'
import { refreshAdapterSessions, startAdapterSessionSource } from './adapter-sessions'
import { createOwnSessionLedger, OWN_LEDGER_FILE, recordOwnSessions } from './own-session-ledger'
import { join } from 'node:path'
import { applyProviderSessions } from './fleet-model'
import { loadExperimentalClients } from './experimental-clients'
import { readExperimentalClientsSetting } from './settings'
import { messagePromptPort } from './message-delivery'

/** One `identity.bound`, as the renderer reads it. */
export interface IdentityBoundWire {
  harnuSessionId: string
  nativeId: string
  /** The address the session is known by from now on (the bare id for Claude). */
  address: string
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
    void refreshAdapterSessions(provider)
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    const wire: IdentityBoundWire = {
      harnuSessionId: event.harnuSessionId,
      nativeId: event.nativeId,
      address: address || sessionAddress(provider, event.nativeId)
    }
    win.webContents.send('adapter:identity-bound', wire)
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
      win.webContents.send('adapter:signal', wire)
    }
  })
  installSignalMonitor(signals)
  addRouterSink((routed) => signals.observe(routed))
  // T545 E1: an early event dropped before its binding leaves the awaiting rows with "no signal".
  addDropSink((_provider, rows) => signals.noteDropped(rows))
  ipcMain.handle('adapter:signals', (): SessionSignalWire[] => signalSnapshot())
  addReleaseSink((harnuSessionId) => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send('adapter:identity-released', { harnuSessionId })
  })
  ipcMain.handle('adapter:bindings', (): IdentityBoundWire[] =>
    adapterBindings().map((b) => ({
      harnuSessionId: b.harnuSessionId,
      nativeId: b.nativeId,
      address: sessionAddress(b.provider, b.nativeId)
    }))
  )
  const log = {
    info: (m: string) => console.info(`[adapter] ${m}`),
    warn: (m: string) => console.warn(`[adapter] ${m}`),
    error: (m: string) => console.error(`[adapter] ${m}`)
  }
  // The experimental-clients flag (T545 D1) decides which adapters exist, so it is read first.
  void loadExperimentalClients(readExperimentalClientsSetting)
    .then(() => ownLoaded)
    .then(() =>
      startAdapterRouter(
        knownProviders(),
        {
          dataDir: app.getPath('userData'),
          log,
          // T545 D7: a terminal client's adapter pastes a message notice at an idle prompt.
          prompt: messagePromptPort,
          runFile: (file, args, opts) => runFile(file, args, opts)
        },
        // T545 E5: a client that lists only its own sessions reads them from the ledger.
        { ownSessions: (provider) => ownSessions.entries(provider) }
      )
    )
    .then(() =>
      // T545 E5: a conversation whose folder is gone leaves the ledger; one Harnu could not check
      // stays. Before the first listing, so a deleted conversation never shows.
      Promise.all(
        knownProviders()
          .filter(listsOnlyOwnSessions)
          .map((provider) => {
            const adapter = adapterFor(provider)
            const exists = adapter.sessionExists?.bind(adapter)
            if (!exists) return 0
            return ownSessions.prune(provider, (nativeId) =>
              exists({ harnuSessionId: nativeId, nativeId })
            )
          })
      ).catch((err) => console.warn('[own-sessions] prune failed', err))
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
