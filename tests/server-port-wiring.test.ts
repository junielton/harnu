/**
 * T545 F3: every adapter gets the server port, and quitting kills every server.
 *
 * The quit cases RUN the quit code: importing `index.ts` would boot the app, so its source is sliced out,
 * transpiled and evaluated in a scope where every other name is a stub, with the real `createShutdown` and
 * `createQuitFlow`. A source-order check is not enough: the shutdown has 3 s at most, so nothing that waits
 * can be relied on.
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
import { createQuitFlow, createShutdown } from '../src/main/pty-host/quit'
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
    const { servers, armedFolderOf } = start.mock.calls[0][0]
    // T545 F6: read from the guard's own list, which is empty here.
    await expect(armedFolderOf!('fake-ctx:1')).resolves.toBeNull()
    expect(servers).toMatchObject({
      acquire: expect.any(Function),
      release: expect.any(Function),
      onExit: expect.any(Function),
      servers: expect.any(Function)
    })
    expect(servers!.servers()).toEqual([])
  })
})

/** The quit transaction and the `before-quit` registration, as index.ts has them. */
function quitSource(): string {
  const src = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')
  const start = src.indexOf('const shutdownTransaction = createShutdown(')
  const handler = src.indexOf("app.on('before-quit'", start)
  const end = src.indexOf('\n})\n', handler)
  expect(start).toBeGreaterThan(-1)
  expect(handler).toBeGreaterThan(start)
  expect(end).toBeGreaterThan(handler)
  return src.slice(start, end + '\n})\n'.length)
}

/**
 * Evaluate the quit code and call its handler once, without awaiting anything. Returns the names of the
 * stubs it called in that same tick, in order.
 */
function quit(source: string, over: Record<string, unknown> = {}): string[] {
  const calls: string[] = []
  const stub = (name: string, result?: unknown) => (): unknown => {
    calls.push(name)
    return result
  }
  let handler: ((event: unknown) => unknown) | undefined
  const scope: Record<string, unknown> = {
    createShutdown,
    createQuitFlow,
    app: {
      on: (_name: string, fn: (event: unknown) => unknown) => (handler = fn),
      quit: stub('app.quit'),
      exit: stub('app.exit')
    },
    getTaskStates: () => new Map(),
    // Neither settles: whatever waits for one of them does not happen in this tick.
    quitPtys: stub('quitPtys', new Promise(() => {})),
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
      calls.push('preventDefault')
      this.defaultPrevented = true
    }
  }
  // The shutdown's 3 s deadline must not outlive the case.
  vi.useFakeTimers()
  try {
    void handler!(event)
  } finally {
    vi.useRealTimers()
  }
  return [...calls]
}

describe('quitting', () => {
  it('kills every server in the same tick', () => {
    const calls = quit(quitSource())
    expect(calls).toContain('recordShutdownSnapshot') // the other steps did start
    expect(calls.filter((c) => c === 'preventDefault')).toHaveLength(1)
    expect(calls.filter((c) => c === 'stopAllNow')).toHaveLength(1)
    // Nothing goes out before it but the cleanup of the terminals.
    expect(calls.indexOf('stopAllNow')).toBe(calls.indexOf('quitPtys') + 1)
  })

  it('the same check fails when the call waits for something first', () => {
    const call = '() => serverPort().stopAllNow(),\n'
    const source = quitSource()
    expect(source.split(call)).toHaveLength(2)
    const late = source.replace(
      call,
      'async () => {\n await Promise.resolve()\n serverPort().stopAllNow()\n },\n'
    )
    const calls = quit(late)
    expect(calls).toContain('recordShutdownSnapshot')
    expect(calls).not.toContain('stopAllNow')
  })

  it('tells the operator about the messages that wait, while the window can still show it', () => {
    const calls = quit(quitSource())
    expect(calls.filter((c) => c === 'reportMessagesAtQuit')).toHaveLength(1)
    expect(calls.indexOf('reportMessagesAtQuit')).toBeLessThan(calls.indexOf('stopServices'))
    const cancelled = quit(quitSource(), {
      guardQuit: (event: { preventDefault(): void }) => event.preventDefault()
    })
    expect(cancelled).not.toContain('reportMessagesAtQuit')
  })

  it('a cancelled quit leaves the servers running', () => {
    const calls = quit(quitSource(), {
      guardQuit: (event: { preventDefault(): void }) => event.preventDefault()
    })
    expect(calls).not.toContain('stopAllNow')
    expect(calls).not.toContain('quitPtys')
  })
})
