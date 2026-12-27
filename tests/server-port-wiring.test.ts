/**
 * T545 F3: every adapter gets the server port, and quitting kills every server.
 *
 * The quit cases RUN the `before-quit` handler: importing `index.ts` would boot the app, so its source is
 * sliced out, transpiled and evaluated in a scope where every other name is a stub. A source-order check
 * is not enough: the handler awaits before it reaches `event.preventDefault()`, so Electron quits without
 * waiting and nothing after the first `await` can be relied on.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.userData, getAppPath: () => h.userData },
  BrowserWindow: class {},
  ipcMain: { handle: () => {}, on: () => {} }
}))
vi.mock('../src/main/settings', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readExperimentalClientsSetting: async () => undefined
}))
// Only the fake client runs, and no client's leftovers are looked for in the real home folder.
vi.mock('../src/main/adapter-registry', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  knownProviders: () => ['fake-ctx'],
  cleanupDisabledClients: async () => {}
}))

import type { AdapterContext } from '../src/shared/agent-adapter'
import { registerFactoryForTests } from '../src/main/adapter-registry'
import { registerAdapterRouter } from '../src/main/adapter-router-ipc'
import { RETURNED_MANIFEST } from './fakes/returned-id-adapter'

describe('the context an adapter starts with', () => {
  let unregister = (): void => {}
  afterEach(() => {
    unregister()
    rmSync(h.userData, { recursive: true, force: true })
  })

  it('has the server port: acquire, release, onExit and servers', async () => {
    h.userData = mkdtempSync(join(realTmpdir(), 'srv-wiring-'))
    const start = vi.fn(async (_ctx: AdapterContext) => {})
    unregister = registerFactoryForTests('fake-ctx', {
      make: () => ({ id: 'fake-ctx', start, probe: async () => RETURNED_MANIFEST }) as never,
      defaults: RETURNED_MANIFEST
    })
    registerAdapterRouter(() => null)
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    const { servers } = start.mock.calls[0][0]
    expect(servers).toMatchObject({
      acquire: expect.any(Function),
      release: expect.any(Function),
      onExit: expect.any(Function),
      servers: expect.any(Function)
    })
    expect(servers!.servers()).toEqual([])
  })
})

/** The `before-quit` registration, as index.ts has it. */
function quitSource(): string {
  const src = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')
  const start = src.indexOf("app.on('before-quit'")
  const end = src.indexOf("app.on('window-all-closed'", start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return src.slice(start, end)
}

/**
 * Evaluate the registration and call its handler once, without awaiting it. Returns the names of the
 * stubs it called before it first yielded, in order.
 */
function quit(source: string, over: Record<string, unknown> = {}): string[] {
  const calls: string[] = []
  const stub = (name: string, result?: unknown) => (): unknown => {
    calls.push(name)
    return result
  }
  let handler: ((event: unknown) => unknown) | undefined
  const scope: Record<string, unknown> = {
    app: {
      on: (_name: string, fn: (event: unknown) => unknown) => (handler = fn),
      quit: stub('app.quit')
    },
    getTaskStates: () => new Map(),
    // Never settles: whatever the handler does after awaiting it does not happen before Electron quits.
    recordShutdownSnapshot: stub('recordShutdownSnapshot', new Promise(() => {})),
    serverPort: () => ({ stopAllNow: stub('stopAllNow') }),
    ...over
  }
  const names = new Proxy(scope, {
    has: (target, key) => typeof key === 'string' && (key in target || !(key in globalThis)),
    get: (target, key) =>
      typeof key !== 'string' ? undefined : key in target ? target[key] : stub(key)
  })
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
  }).outputText
  new Function('names', `with (names) { ${js} }`)(names)
  const event = {
    defaultPrevented: false,
    preventDefault(): void {
      this.defaultPrevented = true
    }
  }
  void handler!(event)
  return [...calls]
}

describe('quitting', () => {
  it('kills every server before the handler first yields', () => {
    const calls = quit(quitSource())
    expect(calls).toContain('recordShutdownSnapshot') // it did reach the await
    expect(calls.filter((c) => c === 'stopAllNow')).toHaveLength(1)
    expect(calls.indexOf('stopAllNow')).toBe(calls.indexOf('killAllPtys') + 1)
  })

  it('the same check fails when the call sits after the first await', () => {
    const call = '  serverPort().stopAllNow()\n'
    const firstAwait = '    await recordShutdownSnapshot(workingSessionIds, Date.now())\n'
    const source = quitSource()
    expect(source.split(call)).toHaveLength(2)
    expect(source.split(firstAwait)).toHaveLength(2)
    const late = source.replace(call, '').replace(firstAwait, firstAwait + call)
    const calls = quit(late)
    expect(calls).toContain('recordShutdownSnapshot')
    expect(calls).not.toContain('stopAllNow')
  })

  it('a cancelled quit leaves the servers running', () => {
    const calls = quit(quitSource(), {
      guardQuit: (event: { preventDefault(): void }) => event.preventDefault()
    })
    expect(calls).not.toContain('stopAllNow')
    expect(calls).not.toContain('killAllPtys')
  })
})
