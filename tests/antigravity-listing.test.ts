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
  livenessCountsFromFor,
  registerFactoryForTests
} from '../src/main/adapter-registry'
import {
  adapterBindings,
  addRouterSink,
  bindHookIdentity,
  releaseAdapterBinding,
  resetAdapterRouterForTests,
  startAdapterRouter
} from '../src/main/adapter-router'
import { createOwnSessionLedger, refreshProviderSessions } from '../src/main/adapter-sessions'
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
beforeEach(() => {
  tmp = mkdtempSync(join(realTmpdir(), 'agy-list-'))
})
afterEach(() => {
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

describe('a bound Antigravity row reaches the fleet in its folder', () => {
  let unregister: () => void = () => {}
  afterEach(() => {
    unregister()
    resetAdapterRouterForTests()
  })

  it('launch, bind from the first hook, then the listing hands the fleet the real row', async () => {
    unregister = registerFactoryForTests(P, {
      make: () =>
        createAntigravityAdapter({
          prober: prober(),
          storeRoot: () => FIXTURE_ROOT,
          log: () => {}
        }),
      defaults: ANTIGRAVITY_MANIFEST_DEFAULTS
    })
    await startAdapterRouter([P], {
      dataDir: '',
      log: { info: () => {}, warn: () => {}, error: () => {} }
    } as never)
    const adapter = adapterFor(P)
    // The IPC shell's ledger, fed by the same router sink it uses.
    const own = createOwnSessionLedger()
    addRouterSink(({ provider, event }) => {
      if (event.type === 'identity.bound') own.note(provider, event.nativeId)
    })
    await adapter.launch({
      harnuSessionId: 'synthetic-row',
      cwd: '/work/example-web',
      prompt: 'hi'
    })
    // E4's first hook posts the row id and the conversation id; E1's router binds them.
    expect(bindHookIdentity(P, 'synthetic-row', F1).map((r) => r.event.type)).toEqual([
      'identity.bound'
    ])

    const applied: FleetSessionEntry[][] = []
    const deps = {
      providers: () => [P],
      manifest: async () => ANTIGRAVITY_MANIFEST_DEFAULTS as never,
      list: (_p: string, req: { cursor?: string; limit?: number }) => adapter.listSessions!(req),
      liveNativeIds: () => {
        const ids = new Set(own.ids(P))
        for (const b of adapterBindings()) if (b.provider === P) ids.add(b.nativeId)
        return ids
      },
      apply: (_p: string, rows: FleetSessionEntry[]) => applied.push(rows)
    }
    await refreshProviderSessions(P, deps)
    // The manifest shows only Harnu's own (D-11 (b)): this row is one.
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS.externalSessions).toBe('none')
    expect(applied).toHaveLength(1)
    expect(applied[0]).toEqual([
      expect.objectContaining({
        sessionId: F1,
        projectPath: '/work/example-web',
        provider: P,
        resumable: true
      })
    ])

    // The synthetic migrated to this row (pty.ts rekey) and the router's binding is spent: the row
    // must not leave the fleet at the next refresh.
    expect(releaseAdapterBinding('synthetic-row')).toBe(true)
    await refreshProviderSessions(P, deps)
    expect(applied[1]?.map((r) => r.sessionId)).toEqual([F1])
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

  it('counts from the first prompt, with a provisional 30 s M', () => {
    expect(ANTIGRAVITY_MANIFEST_DEFAULTS.liveness).toEqual({
      firstEventMs: ANTIGRAVITY_FIRST_EVENT_MS,
      countsFrom: 'first-prompt'
    })
    expect(ANTIGRAVITY_FIRST_EVENT_MS).toBe(30_000)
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
