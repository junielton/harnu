/**
 * T545 E5: the Antigravity adapter lists the conversations Harnu bound, under the folder Harnu
 * launched them in (plan D-11 (b): `agy` keeps the folder only in its SQLite, which Harnu never
 * reads). Its bindings come from the router through `AdapterContext.bindings`.
 *
 * End to end through the real router and the fleet source: once a launched row is bound, the
 * listing hands the fleet a row in that folder, which is what turns the row's synthetic into a real
 * row (`resolveBoundClientSynthetics` in the sessions store). The store is a temp folder or the
 * fixture tree: nothing resolves a home folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { promises as fsPromises } from 'node:fs'
import { realTmpdir } from './helpers/tmp'

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }))

import type { AdapterContext, AdapterEvent } from '../src/shared/agent-adapter'
import {
  ANTIGRAVITY_FIRST_EVENT_MS,
  ANTIGRAVITY_MANIFEST_DEFAULTS,
  createAntigravityAdapter
} from '../src/main/providers/antigravity/adapter'
import type { AntigravityProbeDeps } from '../src/main/providers/antigravity/probe'
import {
  adapterFor,
  listsOnlyOwnSessions,
  livenessCountsFromFor,
  registerFactoryForTests
} from '../src/main/adapter-registry'
import {
  adapterBindings,
  addRouterSink,
  bindHookIdentity,
  releaseAdapterBinding,
  resetAdapterRouterForTests,
  routeAdapterEvent,
  startAdapterRouter
} from '../src/main/adapter-router'
import { refreshProviderSessions } from '../src/main/adapter-sessions'
import {
  bootOwnSessions,
  createOwnSessionLedger,
  OWN_LEDGER_FILE,
  recordOwnSessions,
  type LedgerFs,
  type OwnSessionLedger
} from '../src/main/own-session-ledger'
import { resolveSpawnSpec } from '../src/renderer/src/components/spawn-spec'
import type { Session } from '../src/renderer/src/stores/sessions'
import type { FleetSessionEntry } from '../src/main/fleet-model-core'

const TOP = readFileSync(join(__dirname, 'fixtures/antigravity/1.5.30/help.txt'), 'utf8')
const FIXTURE_ROOT = resolve(__dirname, 'fixtures/antigravity-home/.gemini/antigravity-cli/brain')
const F1 = '5a1e0c3e-0000-4000-8000-000000000001'
const F2 = '5a1e0c3e-0000-4000-8000-000000000002'
const P = 'antigravity'

function prober(): AntigravityProbeDeps {
  let text: string | null = null
  return {
    resolveCommand: async () => '/u/.local/bin/agy',
    stamp: async (b) => `${b}|100|1`,
    readVersion: async () => '1.5.30',
    runHelp: async () => TOP,
    store: {
      read: async () => text,
      write: async (t) => {
        text = t
      }
    }
  }
}

function standalone(
  root: string,
  bindings: Array<{ harnuSessionId: string; nativeId: string }> | undefined
): ReturnType<typeof createAntigravityAdapter> {
  const adapter = createAntigravityAdapter({
    prober: prober(),
    storeRoot: () => root,
    log: () => {}
  })
  const ctx = {
    emit: (_e: AdapterEvent) => {},
    log: { info: () => {}, warn: () => {}, error: () => {} },
    ...(bindings ? { bindings: () => bindings } : {})
  } as unknown as AdapterContext
  void adapter.start(ctx)
  return adapter
}

let tmp: string
/** Every ledger a test made, so no save is still running when its folder is removed. */
let ledgers: OwnSessionLedger[] = []
beforeEach(() => {
  tmp = mkdtempSync(join(realTmpdir(), 'agy-list-'))
  ledgers = []
})
afterEach(async () => {
  // A binding reaches the ledger a microtask after the router routes it (`recordOwnSessions`).
  await new Promise((r) => setTimeout(r, 0))
  await Promise.all(ledgers.map((l) => l.flush()))
  rmSync(tmp, { recursive: true, force: true })
})

describe('listSessions: Harnu’s own bound conversations', () => {
  it('lists a resumed conversation under the folder it was resumed in', async () => {
    const binds: Array<{ harnuSessionId: string; nativeId: string }> = []
    const adapter = standalone(FIXTURE_ROOT, binds)
    await adapter.resume!({ harnuSessionId: 'row-1', cwd: '/work/a', nativeId: F1 })
    binds.push({ harnuSessionId: 'row-1', nativeId: F1 })
    const page = await adapter.listSessions!({})
    expect(page.sessions).toEqual([
      expect.objectContaining({ nativeId: F1, cwd: '/work/a', resumable: true })
    ])
  })

  it('lists a new launch once the router bound it', async () => {
    const binds: Array<{ harnuSessionId: string; nativeId: string }> = []
    const adapter = standalone(FIXTURE_ROOT, binds)
    await adapter.launch({ harnuSessionId: 'row-2', cwd: '/work/b', prompt: 'hi' })
    expect((await adapter.listSessions!({})).sessions).toEqual([])
    binds.push({ harnuSessionId: 'row-2', nativeId: F2 })
    expect((await adapter.listSessions!({})).sessions).toEqual([
      expect.objectContaining({ nativeId: F2, cwd: '/work/b' })
    ])
  })

  it('never lists a binding for a row this adapter did not launch', async () => {
    const adapter = standalone(FIXTURE_ROOT, [{ harnuSessionId: 'elsewhere', nativeId: F1 }])
    expect((await adapter.listSessions!({})).sessions).toEqual([])
  })

  it('forgets a released row', async () => {
    const binds = [{ harnuSessionId: 'row-1', nativeId: F1 }]
    const adapter = standalone(FIXTURE_ROOT, binds)
    await adapter.resume!({ harnuSessionId: 'row-1', cwd: '/work/a', nativeId: F1 })
    await adapter.release({ harnuSessionId: 'row-1', nativeId: F1 }, 'stop')
    expect((await adapter.listSessions!({})).sessions).toEqual([])
  })

  it('without bindings from the host, lists a resume (its id is known at spawn) and no new launch', async () => {
    const adapter = standalone(FIXTURE_ROOT, undefined)
    await adapter.launch({ harnuSessionId: 'row-2', cwd: '/work/b', prompt: 'hi' })
    expect(await adapter.listSessions!({})).toEqual({ sessions: [], cursor: '' })
    await adapter.resume!({ harnuSessionId: 'row-1', cwd: '/work/a', nativeId: F1 })
    expect((await adapter.listSessions!({})).sessions.map((s) => s.nativeId)).toEqual([F1])
  })

  it('keeps a row listed after the router drops its spent binding', async () => {
    const binds = [{ harnuSessionId: 'row-2', nativeId: F2 }]
    const adapter = standalone(FIXTURE_ROOT, binds)
    await adapter.launch({ harnuSessionId: 'row-2', cwd: '/work/b', prompt: 'hi' })
    expect((await adapter.listSessions!({})).sessions).toHaveLength(1)
    binds.length = 0
    expect((await adapter.listSessions!({})).sessions.map((s) => s.nativeId)).toEqual([F2])
  })

  it('reads a missing store as none', async () => {
    const adapter = standalone(join(tmp, 'nope'), [{ harnuSessionId: 'row-1', nativeId: F1 }])
    await adapter.resume!({ harnuSessionId: 'row-1', cwd: '/w', nativeId: F1 })
    expect(await adapter.listSessions!({})).toEqual({ sessions: [], cursor: '' })
  })

  // chmod has no effect on Windows; the store test covers a denied store on every platform.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reads an unreadable store as could not look: the listing rejects',
    async () => {
      const root = join(tmp, 'locked', 'brain')
      mkdirSync(root, { recursive: true })
      chmodSync(join(tmp, 'locked'), 0o000)
      try {
        const adapter = standalone(root, [{ harnuSessionId: 'row-1', nativeId: F1 }])
        await adapter.resume!({ harnuSessionId: 'row-1', cwd: '/w', nativeId: F1 })
        await expect(adapter.listSessions!({})).rejects.toThrow(/EACCES/)
        expect(await adapter.sessionExists!({ harnuSessionId: 'row-1', nativeId: F1 })).toBe(
          'unknown'
        )
      } finally {
        chmodSync(join(tmp, 'locked'), 0o755)
      }
    }
  )
})

describe('sessionExists', () => {
  it('stats brain/<id>/ for a known id, under the root it was given', async () => {
    const adapter = standalone(FIXTURE_ROOT, [])
    expect(await adapter.sessionExists!({ harnuSessionId: 'r', nativeId: F1 })).toBe(true)
    expect(
      await adapter.sessionExists!({
        harnuSessionId: 'r',
        nativeId: '5a1e0c3e-0000-4000-8000-0000000000ff'
      })
    ).toBe(false)
  })

  it('is false for a row with no native id yet', async () => {
    const adapter = standalone(FIXTURE_ROOT, [])
    expect(await adapter.sessionExists!({ harnuSessionId: 'r' })).toBe(false)
  })
})

describe('a bound Antigravity row reaches the fleet in its folder, and survives a restart', () => {
  let unregister: () => void = () => {}
  afterEach(() => {
    unregister()
    resetAdapterRouterForTests()
  })

  /** One Harnu run: the real router, the real adapter, the ledger wired as the IPC shell wires it. */
  async function boot(
    store: string,
    ledgerFile: string
  ): Promise<{
    adapter: ReturnType<typeof adapterFor>
    ledger: ReturnType<typeof createOwnSessionLedger>
    refresh: () => Promise<FleetSessionEntry[] | undefined>
  }> {
    unregister()
    resetAdapterRouterForTests()
    unregister = registerFactoryForTests(P, {
      make: () =>
        createAntigravityAdapter({ prober: prober(), storeRoot: () => store, log: () => {} }),
      defaults: ANTIGRAVITY_MANIFEST_DEFAULTS
    })
    const ledger = createOwnSessionLedger({ file: ledgerFile, ownOnly: listsOnlyOwnSessions })
    ledgers.push(ledger)
    const loaded = ledger.load()
    recordOwnSessions(ledger, addRouterSink, listsOnlyOwnSessions, loaded)
    await loaded
    await startAdapterRouter(
      [P],
      { dataDir: '', log: { info: () => {}, warn: () => {}, error: () => {} } } as never,
      { ownSessions: (p) => ledger.entries(p) }
    )
    const adapter = adapterFor(P)
    await ledger.prune(P, (id) => adapter.sessionExists!({ harnuSessionId: id, nativeId: id }))
    const refresh = async (): Promise<FleetSessionEntry[] | undefined> => {
      let rows: FleetSessionEntry[] | undefined
      await refreshProviderSessions(P, {
        providers: () => [P],
        manifest: async () => ANTIGRAVITY_MANIFEST_DEFAULTS as never,
        list: (_p, req) => adapter.listSessions!(req),
        liveNativeIds: () => {
          const ids = new Set(ledger.ids(P))
          for (const b of adapterBindings()) if (b.provider === P) ids.add(b.nativeId)
          return ids
        },
        apply: (_p, r) => (rows = r)
      })
      return rows
    }
    return { adapter, ledger, refresh }
  }

  it('launch, bind from the first hook, list; the row stays after the binding is spent and a restart', async () => {
    const ledgerFile = join(tmp, 'userData', OWN_LEDGER_FILE)
    const run1 = await boot(FIXTURE_ROOT, ledgerFile)
    expect(listsOnlyOwnSessions(P)).toBe(true)
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS.externalSessions).toBe('none')
    await run1.adapter.launch({
      harnuSessionId: 'synthetic-row',
      cwd: '/work/example-web',
      prompt: 'hi'
    })
    // E4's first hook posts the row id and the conversation id; E1's router binds them.
    expect(bindHookIdentity(P, 'synthetic-row', F1).map((r) => r.event.type)).toEqual([
      'identity.bound'
    ])
    const expected = [
      expect.objectContaining({
        sessionId: F1,
        projectPath: '/work/example-web',
        provider: P,
        resumable: true
      })
    ]
    expect(await run1.refresh()).toEqual(expected)

    // The synthetic migrated to this row (pty.ts rekey): the router's binding is spent.
    expect(releaseAdapterBinding('synthetic-row')).toBe(true)
    expect(await run1.refresh()).toEqual(expected)
    await run1.ledger.flush()

    // Harnu restarts: a new router, a new adapter, the ledger read back from its file.
    const run2 = await boot(FIXTURE_ROOT, ledgerFile)
    expect(adapterBindings()).toEqual([])
    expect(await run2.refresh()).toEqual(expected)
    const page = await run2.adapter.listSessions!({ cwd: '/work/example-web' })
    expect(page.sessions.map((s) => s.nativeId)).toEqual([F1])
  })

  it('a restored row resumes through the existing path, as --conversation=<id>', async () => {
    const ledgerFile = join(tmp, 'userData', OWN_LEDGER_FILE)
    const run1 = await boot(FIXTURE_ROOT, ledgerFile)
    await run1.adapter.resume!({ harnuSessionId: 'row-r', cwd: '/work/example-web', nativeId: F2 })
    await run1.ledger.flush()

    const run2 = await boot(FIXTURE_ROOT, ledgerFile)
    const [row] = (await run2.refresh()) ?? []
    expect(row).toMatchObject({ sessionId: F2, provider: P })
    // The renderer's real-row branch: another client's row resumes through its adapter.
    const spawn = resolveSpawnSpec(
      { ...row, projectPath: row!.projectPath } as unknown as Session,
      row!.sessionId
    )
    expect(spawn).toMatchObject({ agent: { provider: P, resumeNativeId: F2 } })
    const launched = await run2.adapter.resume!({
      harnuSessionId: 'row-r2',
      cwd: row!.projectPath,
      nativeId: F2
    })
    expect(launched.spec.args).toContain(`--conversation=${F2}`)
    expect(launched.spec.cwd).toBe('/work/example-web')
  })

  it('at boot, a conversation whose brain/<id>/ is gone leaves the ledger and the sidebar', async () => {
    const store = join(tmp, 'brain')
    mkdirSync(join(store, F1), { recursive: true })
    mkdirSync(join(store, F2), { recursive: true })
    const ledgerFile = join(tmp, 'userData', OWN_LEDGER_FILE)
    const run1 = await boot(store, ledgerFile)
    await run1.adapter.resume!({ harnuSessionId: 'a', cwd: '/w/a', nativeId: F1 })
    await run1.adapter.resume!({ harnuSessionId: 'b', cwd: '/w/b', nativeId: F2 })
    await run1.ledger.flush()

    rmSync(join(store, F2), { recursive: true })
    const run2 = await boot(store, ledgerFile)
    expect([...run2.ledger.ids(P)]).toEqual([F1])
    expect((await run2.refresh())?.map((r) => r.sessionId)).toEqual([F1])
    await run2.ledger.flush()
    expect(readFileSync(ledgerFile, 'utf8')).not.toContain(F2)
  })

  // chmod has no effect on Windows; the ledger test covers an unchecked entry on every platform.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'at boot, an unreadable store prunes nothing',
    async () => {
      const store = join(tmp, 'locked', 'brain')
      mkdirSync(join(store, F1), { recursive: true })
      const ledgerFile = join(tmp, 'userData', OWN_LEDGER_FILE)
      const run1 = await boot(store, ledgerFile)
      await run1.adapter.resume!({ harnuSessionId: 'a', cwd: '/w/a', nativeId: F1 })
      await run1.ledger.flush()
      chmodSync(join(tmp, 'locked'), 0o000)
      try {
        const run2 = await boot(store, ledgerFile)
        expect([...run2.ledger.ids(P)]).toEqual([F1])
      } finally {
        chmodSync(join(tmp, 'locked'), 0o755)
      }
    }
  )

  it('the first listing after boot already holds the rows of an earlier run, even when the ledger is slow to read', async () => {
    const ledgerFile = join(tmp, 'userData', OWN_LEDGER_FILE)
    const run1 = await boot(FIXTURE_ROOT, ledgerFile)
    await run1.adapter.resume!({ harnuSessionId: 'a', cwd: '/work/example-web', nativeId: F1 })
    await run1.ledger.flush()

    // Harnu restarts; the ledger file takes a while to read, as on a busy disk.
    unregister()
    resetAdapterRouterForTests()
    unregister = registerFactoryForTests(P, {
      make: () =>
        createAntigravityAdapter({
          prober: prober(),
          storeRoot: () => FIXTURE_ROOT,
          log: () => {}
        }),
      defaults: ANTIGRAVITY_MANIFEST_DEFAULTS
    })
    const slow: LedgerFs = {
      ...fsPromises,
      readFile: (async (...args: Parameters<typeof fsPromises.readFile>) => {
        await new Promise((r) => setTimeout(r, 30))
        return fsPromises.readFile(...args)
      }) as LedgerFs['readFile']
    }
    const ledger = createOwnSessionLedger({
      file: ledgerFile,
      ownOnly: listsOnlyOwnSessions,
      fs: slow
    })
    ledgers.push(ledger)
    const loaded = ledger.load()
    await bootOwnSessions({
      ledger,
      loaded,
      providers: () => [P],
      ownOnly: listsOnlyOwnSessions,
      existsFor: (provider) => {
        const adapter = adapterFor(provider)
        return (id) => adapter.sessionExists!({ harnuSessionId: id, nativeId: id })
      },
      startRouter: () =>
        startAdapterRouter(
          [P],
          { dataDir: '', log: { info: () => {}, warn: () => {}, error: () => {} } } as never,
          { ownSessions: (p) => ledger.entries(p) }
        )
    })
    // The first listing, as the fleet source runs it right after boot.
    let rows: FleetSessionEntry[] | undefined
    const adapter = adapterFor(P)
    await refreshProviderSessions(P, {
      providers: () => [P],
      manifest: async () => ANTIGRAVITY_MANIFEST_DEFAULTS as never,
      list: (_p, req) => adapter.listSessions!(req),
      liveNativeIds: () => ledger.ids(P),
      apply: (_p, r) => (rows = r)
    })
    expect(rows?.map((r) => [r.sessionId, r.projectPath])).toEqual([[F1, '/work/example-web']])
  })

  it('a Copilot binding is never written to the ledger', async () => {
    const ledgerFile = join(tmp, 'userData', OWN_LEDGER_FILE)
    const run = await boot(FIXTURE_ROOT, ledgerFile)
    routeAdapterEvent('copilot', {
      ref: { harnuSessionId: 'cp' },
      at: 0,
      type: 'session.started',
      provider: 'copilot',
      cwd: '/w'
    })
    routeAdapterEvent('copilot', {
      ref: { harnuSessionId: 'cp', nativeId: F1 },
      at: 0,
      type: 'identity.bound',
      harnuSessionId: 'cp',
      nativeId: F1
    })
    await new Promise((r) => setTimeout(r, 0))
    await run.ledger.flush()
    expect([...run.ledger.ids('copilot')]).toEqual([])
    expect(() => readFileSync(ledgerFile, 'utf8')).toThrow(/ENOENT/)
  })
})

describe('the "no signal" clock of an Antigravity launch (plan D-3, D-4 (b))', () => {
  function emitted(): {
    adapter: ReturnType<typeof createAntigravityAdapter>
    events: AdapterEvent[]
  } {
    const events: AdapterEvent[] = []
    const adapter = createAntigravityAdapter({
      prober: prober(),
      storeRoot: () => FIXTURE_ROOT,
      log: () => {}
    })
    void adapter.start({
      emit: (e: AdapterEvent) => events.push(e),
      log: { info: () => {}, warn: () => {}, error: () => {} }
    } as unknown as AdapterContext)
    return { adapter, events }
  }

  it('counts from the first prompt, with the measured 10 s M', () => {
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS.liveness).toEqual({
      firstEventMs: ANTIGRAVITY_FIRST_EVENT_MS,
      countsFrom: 'first-prompt'
    })
    expect(ANTIGRAVITY_FIRST_EVENT_MS).toBe(10_000)
    // Declared by the factory, so it holds from the first launch, before any probe.
    expect(livenessCountsFromFor(P)).toBe('first-prompt')
    expect(livenessCountsFromFor('claude')).toBe('launch')
  })

  it('a launch with a first prompt says it was submitted at spawn', async () => {
    const { adapter, events } = emitted()
    await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w', prompt: 'hi' })
    expect(events[0]).toMatchObject({ type: 'session.started', promptSubmitted: true })
  })

  it('a launch without one does not, and neither does a resume', async () => {
    const { adapter, events } = emitted()
    await adapter.launch({ harnuSessionId: 'row-1', cwd: '/w' })
    await adapter.resume!({ harnuSessionId: 'row-2', cwd: '/w', nativeId: F1 })
    for (const e of events.filter((x) => x.type === 'session.started')) {
      expect(e).not.toHaveProperty('promptSubmitted')
    }
  })
})
