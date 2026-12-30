/**
 * The data port between the renderer and the PTY host (spec 2026-12-09 typing path, S-4a): the
 * host core, main's client and supervisor, main's link manager and the preload's state machine
 * joined the way the app joins them, over asynchronous ports, with a fake node-pty. The one
 * exception is the busy-main proof, which runs the real core and a real shell in a Worker.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads'

interface FakeProc {
  pid: number
  ops: string[]
  paused: boolean
  resizeThrows: boolean
  emitData(data: string): void
  emitExit(exitCode: number): void
}

const h = vi.hoisted(() => ({ spawned: [] as unknown[], failNextSpawn: false }))

vi.mock('node-pty', () => ({
  spawn: () => {
    if (h.failNextSpawn) {
      h.failNextSpawn = false
      throw new Error('posix_spawnp failed.')
    }
    let data: (d: string) => void = () => {}
    let exit: (e: { exitCode: number }) => void = () => {}
    const proc = {
      pid: 100 + h.spawned.length,
      ops: [] as string[],
      paused: false,
      resizeThrows: false,
      onData: (cb: (d: string) => void) => void (data = cb),
      onExit: (cb: (e: { exitCode: number }) => void) => void (exit = cb),
      write: (d: string) => void proc.ops.push(`write:${d}`),
      resize: (cols: number, rows: number) => {
        if (proc.resizeThrows) throw new Error('gone')
        proc.ops.push(`resize:${cols}x${rows}`)
      },
      kill: () => void proc.ops.push('kill'),
      pause: () => {
        proc.paused = true
        proc.ops.push('pause')
      },
      resume: () => {
        proc.paused = false
        proc.ops.push('resume')
      },
      emitData: (d: string) => data(d),
      emitExit: (exitCode: number) => exit({ exitCode })
    }
    h.spawned.push(proc)
    return proc
  }
}))

import { createPtyHostClient } from '../src/main/pty-host/client'
import { createPtyHostCore } from '../src/main/pty-host/core'
import { createPtyHostSupervisor, utilityHost } from '../src/main/pty-host/supervisor'
import {
  PTY_HOST_PROTOCOL_VERSION as V,
  createPortPair,
  versioned,
  type HostDataPort,
  type HostToMain,
  type MainToHost
} from '../src/main/pty-host/protocol'
import {
  CUTOVER_DEADLINE_MS,
  applyResizeNote,
  applyWriteNote,
  connectLinkToHost,
  createPtyLink,
  ptyPortEnabled,
  watchLinkWindow
} from '../src/main/pty-link'
import { TerminalRegistry } from '../src/main/terminal-registry'
import { createTypingSignal } from '../src/shared/operator-input'
import { createPreloadLink, type PreloadPort } from '../src/preload/pty-link'
import { adoptTerminal, type AdoptTerm } from '../src/renderer/src/lib/adopt-pty'

const proc = (n: number): FakeProc => h.spawned[n] as FakeProc
const hop = (deliver: () => void): void => void setImmediate(deliver)
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
async function settle(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve))
}

afterEach(() => {
  h.spawned.length = 0
  h.failNextSpawn = false
})

/* ---- The world: the app's pieces joined as the app joins them ----------------------------------- */

const hostEndOf = (port: MessagePort): HostDataPort => ({
  postMessage: (message) => port.postMessage(message),
  onMessage: (listener) => void port.on('message', listener),
  onClose: (listener) => void port.on('close', listener),
  close: () => port.close()
})
const windowEndOf = (port: MessagePort): PreloadPort => ({
  postMessage: (message) => port.postMessage(message),
  onMessage: (listener) => void port.on('message', listener),
  close: () => port.close()
})

interface WorldOptions {
  /** The link is on (a utility host with the switch not at `0`). */
  enabled?: boolean
  /** The environment the switch is read from; wins over `enabled` (S-4b, AC-40). */
  env?: NodeJS.ProcessEnv
  /** The host's `linkActive` never reaches main (a stalled main, or a stalled host). */
  dropLinkActive?: boolean
}

async function makeWorld(options: WorldOptions = {}) {
  const enabled = options.enabled ?? true
  const channels: MessageChannel[] = []
  const timers: { fn: () => void; ms: number; live: boolean }[] = []
  const manual = (fn: () => void, ms: number): unknown => {
    const timer = { fn, ms, live: true }
    timers.push(timer)
    return timer
  }
  const fire = (ms: number): void => {
    for (const timer of timers) if (timer.live && timer.ms === ms) timer.fn()
  }
  const killSpy = vi.fn()
  let hostGoneCalls = 0
  let forks = 0

  const supervisor = createPtyHostSupervisor({
    livePtys: () => client.livePtys(),
    hostGone: () => {
      hostGoneCalls++
      return client.hostGone()
    }
  })
  const client = createPtyHostClient(supervisor.port)
  const logs: string[] = []
  const toWindow: { channel: string; payload: unknown }[] = []
  const handlersOfWindow = new Map<string, (payload: unknown, ports?: PreloadPort[]) => void>()
  const delivered: Record<string, string[]> = {}
  const deliveredSeq: Record<string, number[]> = {}
  const exits: { id: string; seq?: number; reason?: string; hostRestart?: boolean }[] = []
  const relayed: { id: string; seq: number }[] = []
  const lastSeq: Record<string, number> = {}
  const procs = new Map<string, ReturnType<typeof client.spawn>>()
  const rendererPaused = new Set<string>()
  const modelPaused = new Set<string>()
  const mainFlow = (id: string): void => {
    const p = procs.get(id)
    if (!p) return
    if (rendererPaused.has(id) || modelPaused.has(id)) p.pause()
    else p.resume()
  }

  const preload = createPreloadLink({
    send: (channel, ...args) => hop(() => mainIpc(channel, ...args)),
    deliverData: (payload) => {
      ;(delivered[payload.id] ??= []).push(payload.data)
      ;(deliveredSeq[payload.id] ??= []).push(payload.seq)
    },
    deliverExit: (payload) => void exits.push(payload),
    setTimer: manual,
    clearTimer: (timer) => void ((timer as { live: boolean }).live = false),
    log: (message) => void logs.push(message)
  })

  const window = {
    send: (channel: string, payload: unknown) => {
      toWindow.push({ channel, payload })
      hop(() => handlersOfWindow.get(channel)?.(payload))
    },
    postMessage: (channel: string, payload: unknown, transfer: unknown[]) => {
      toWindow.push({ channel, payload })
      hop(() => handlersOfWindow.get(channel)?.(payload, transfer as PreloadPort[]))
    }
  }
  handlersOfWindow.set('pty:port', (info, ports) =>
    preload.onPort(info as { v: number; link: number }, ports![0]!)
  )
  handlersOfWindow.set('pty:linkActive', (p) =>
    preload.onLinkActive(p as Parameters<typeof preload.onLinkActive>[0])
  )
  handlersOfWindow.set('pty:linkDown', (p) =>
    preload.onLinkDown(p as Parameters<typeof preload.onLinkDown>[0])
  )
  handlersOfWindow.set('pty:data', (p) => preload.onIpcData(p as never))
  handlersOfWindow.set('pty:exit', (p) => preload.onIpcExit(p as never))

  const link = createPtyLink({
    enabled: () => (options.env ? ptyPortEnabled(options.env) : enabled),
    isHostReady: () => hostReady,
    window: () => window,
    makeChannel: () => {
      const channel = new MessageChannel()
      channels.push(channel)
      return { hostEnd: hostEndOf(channel.port1), windowEnd: windowEndOf(channel.port2) }
    },
    host: client,
    clearRendererPauses: () => {
      for (const id of [...rendererPaused]) {
        rendererPaused.delete(id)
        mainFlow(id)
      }
    },
    setTimer: manual,
    clearTimer: (timer) => void ((timer as { live: boolean }).live = false),
    yieldOnce: (fn) => fn(),
    log: (message) => void logs.push(message)
  })
  connectLinkToHost(
    {
      // A `linkActive` that never reaches main: it is stalled, or the host is.
      onLink: (listener) =>
        client.onLink((event) => {
          if (options.dropLinkActive && event.type === 'active') return
          listener(event)
        })
    },
    link
  )

  function mainIpc(channel: string, ...args: unknown[]): void {
    switch (channel) {
      case 'pty:write':
        procs.get(args[0] as string)?.write(args[1] as string, args[2] === true)
        return
      case 'pty:resize':
        procs.get(args[0] as string)?.resize(args[1] as number, args[2] as number)
        return
      case 'pty:flow:pause':
        rendererPaused.add(args[0] as string)
        mainFlow(args[0] as string)
        return
      case 'pty:flow:resume':
        rendererPaused.delete(args[0] as string)
        mainFlow(args[0] as string)
        return
      case 'pty:cutover':
        link.onCutover((args[0] as { link: number }).link, (args[0] as { paused: string[] }).paused)
        return
      case 'pty:linkAbort':
        link.onAbort((args[0] as { link: number }).link)
    }
  }

  client.onOutput((id, data, seq, fast) => {
    lastSeq[id] = seq
    if (link.relaysData()) {
      relayed.push({ id, seq })
      window.send('pty:data', { id, data, seq, fast })
    }
  })

  let hostReady = false
  supervisor.start(() => {
    forks++
    const pair = createPortPair(hop)
    createPtyHostCore(pair.host)
    hop(() => pair.host.postMessage(versioned({ type: 'ready' })))
    return {
      postMessage: (message, transfer) => pair.main.postMessage(message, transfer),
      onMessage: (listener) => pair.main.onMessage(listener),
      onExit: () => {},
      kill: killSpy
    }
  }, {})
  await settle()
  hostReady = true

  const open = (id: string): ReturnType<typeof client.spawn> => {
    const p = client.spawn('sh', [], { ptyId: id, cols: 80, rows: 24 })
    procs.set(id, p)
    p.onData(() => {})
    p.onExit((evt) =>
      window.send('pty:exit', {
        id,
        exitCode: evt.exitCode,
        reason: 'natural',
        seq: lastSeq[id] ?? 0
      })
    )
    p.start()
    return p
  }

  return {
    supervisor,
    client,
    link,
    preload,
    window,
    open,
    procs,
    delivered,
    deliveredSeq,
    exits,
    relayed,
    toWindow,
    logs,
    fire,
    timers,
    killSpy,
    rendererPaused,
    modelPaused,
    mainFlow,
    get hostGoneCalls() {
      return hostGoneCalls
    },
    get forks() {
      return forks
    },
    close(): void {
      supervisor.stop()
      for (const channel of channels) {
        channel.port1.close()
        channel.port2.close()
      }
    }
  }
}

type World = Awaited<ReturnType<typeof makeWorld>>
let world: World | undefined
beforeEach(() => void (world = undefined))
afterEach(() => world?.close())

/* ---- AC-17: echo does not wait for main --------------------------------------------------------- */

describe('the data port keeps main out of the typing path', () => {
  it('echo does not wait for a busy main thread', async () => {
    const { build } = await import('esbuild')
    const repo = process.cwd()
    const outDir = path.join(repo, 'node_modules', '.cache', 'pty-host-port-test')
    mkdirSync(outDir, { recursive: true })
    const hostFile = path.join(outDir, 'host-worker.cjs')
    await build({
      stdin: {
        contents: `
          const { workerData } = require('node:worker_threads')
          const { createPtyHostCore } = require(${JSON.stringify(path.join(repo, 'src/main/pty-host/core.ts'))})
          const control = workerData.control
          const wrap = (p) => ({
            postMessage: (m) => p.postMessage(m),
            onMessage: (l) => p.on('message', l),
            onClose: (l) => p.on('close', l),
            close: () => p.close()
          })
          createPtyHostCore({
            postMessage: (m) => control.postMessage(m),
            onMessage: (l) => control.on('message', (m) => l(m, m && m.port ? [wrap(m.port)] : undefined))
          })
        `,
        resolveDir: repo,
        loader: 'js'
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['node-pty'],
      outfile: hostFile,
      logLevel: 'silent'
    })
    const control = new MessageChannel()
    const data = new MessageChannel()
    const rendererSource = `
      const { parentPort, workerData } = require('node:worker_threads')
      const port = workerData.port
      const at = () => performance.timeOrigin + performance.now()
      let sentAt = 0
      let echoed = false
      port.on('message', (m) => {
        if (m.type === 'welcome') parentPort.postMessage({ type: 'welcomed' })
        if (m.type === 'data' && sentAt && !echoed && m.data.includes('echo-me')) {
          echoed = true
          parentPort.postMessage({ type: 'echo', at: at(), sentAt })
        }
      })
      parentPort.on('message', (m) => {
        if (m.type !== 'go') return
        sentAt = at()
        port.postMessage({ v: ${V}, type: 'write', id: 'p1', data: 'echo-me\\n', operator: true })
        port.postMessage({ v: ${V}, type: 'resize', id: 'p1', cols: 100, rows: 30 })
      })
      port.postMessage({ v: ${V}, type: 'hello', link: 1 })
    `
    const hostWorker = new Worker(hostFile, {
      workerData: { control: control.port2 },
      transferList: [control.port2]
    })
    const renderer = new Worker(rendererSource, {
      eval: true,
      workerData: { port: data.port1 },
      transferList: [data.port1]
    })
    const heard: Record<string, unknown>[] = []
    const waiters: { type: string; resolve: () => void }[] = []
    control.port1.on('message', (m: Record<string, unknown>) => {
      heard.push(m)
      for (const w of [...waiters]) {
        if (w.type === m.type) {
          waiters.splice(waiters.indexOf(w), 1)
          w.resolve()
        }
      }
    })
    const next = (type: string): Promise<void> =>
      new Promise((resolve) => waiters.push({ type, resolve }))
    const rendererSaid = (type: string): Promise<Record<string, number>> =>
      new Promise((resolve) => {
        const listener = (m: Record<string, number> & { type: string }): void => {
          if (m.type !== type) return
          renderer.off('message', listener)
          resolve(m)
        }
        renderer.on('message', listener)
      })
    try {
      const spawned = next('spawned')
      control.port1.postMessage(
        versioned({
          type: 'spawn',
          id: 'p1',
          incarnation: 1,
          file: '/bin/cat',
          args: [],
          options: {
            name: 'xterm-256color',
            cols: 80,
            rows: 24,
            cwd: repo,
            env: process.env as never
          }
        } satisfies MainToHost)
      )
      await spawned
      const welcomed = rendererSaid('welcomed')
      control.port1.postMessage(
        { ...versioned({ type: 'connectWindow', link: 1 }), port: data.port2 },
        [data.port2]
      )
      await welcomed
      const active = next('linkActive')
      control.port1.postMessage(versioned({ type: 'cutover', link: 1, paused: [] }))
      await active

      // The link is active. Main now stops hearing the world for 500 ms.
      const echo = rendererSaid('echo')
      renderer.postMessage({ type: 'go' })
      const loopStart = Date.now()
      while (Date.now() - loopStart < 500) {
        // A busy main thread: nothing it is asked is answered until this ends.
      }
      const loopEnd = Date.now()
      const heardEcho = await echo
      expect(heardEcho.at).toBeLessThan(loopEnd)
      expect(heardEcho.at - heardEcho.sentAt).toBeLessThan(250)

      // Main still gets the output copy and a note for every write and resize.
      await sleep(100)
      const types = heard.map((m) => m.type)
      expect(types).toContain('data')
      expect(
        heard.find((m) => m.type === 'wrote') as unknown as {
          id: string
          data: string
          operator: boolean
        }
      ).toMatchObject({ id: 'p1', data: 'echo-me\n', operator: true })
      expect(heard.find((m) => m.type === 'resizeRequested')).toMatchObject({
        id: 'p1',
        cols: 100,
        rows: 30
      })
      expect(
        heard
          .filter((m) => m.type === 'data')
          .map((m) => String(m.data))
          .join('')
      ).toContain('echo-me')
    } finally {
      control.port1.postMessage(versioned({ type: 'killAll' } satisfies MainToHost))
      await sleep(100)
      await Promise.all([hostWorker.terminate(), renderer.terminate()])
      control.port1.close()
    }
  }, 30_000)
})

/* ---- AC-18: the cutover ------------------------------------------------------------------------- */

describe('the cutover', () => {
  it('the port cutover loses and duplicates nothing', async () => {
    world = await makeWorld()
    const w = world
    const pty = w.open('a')
    void pty
    await settle()
    const emitted: string[] = []
    const typed: string[] = []
    // Output and keystrokes keep coming while the link is made and switched.
    let n = 0
    const timer = setInterval(() => {
      const out = `o${n}\n`
      emitted.push(out)
      proc(0).emitData(out)
      const key = `k${n}`
      typed.push(key)
      w.preload.write('a', key, true)
      n++
    }, 2)
    await sleep(20)
    w.link.documentLoaded()
    await sleep(150)
    clearInterval(timer)

    // A PTY created after the activation, and written to at once.
    w.open('b')
    w.preload.write('b', 'first', true)
    await sleep(200)

    expect(w.link.currentLink()).toBe(1)
    // Exactly the bytes the PTY printed, once each and in order.
    expect((w.delivered['a'] ?? []).join('')).toBe(emitted.join(''))
    // Exactly the keys typed, once each and in order.
    expect(
      proc(0)
        .ops.filter((op) => op.startsWith('write:'))
        .map((op) => op.slice(6))
    ).toEqual(typed)
    expect(proc(1).ops).toEqual(['write:first'])
    // Once the link is active main relays no more of the output over IPC.
    const lastRelayed = w.relayed.at(-1)?.seq ?? 0
    expect(w.deliveredSeq['a']!.at(-1)!).toBeGreaterThan(lastRelayed)
    expect(w.supervisor.isDown()).toBe(false)
  })

  it('a cutover deadline drops the link and never fails the host', async () => {
    world = await makeWorld({ dropLinkActive: true })
    const w = world
    w.open('a')
    await settle()
    w.link.documentLoaded()
    await sleep(60)
    expect(w.link.currentLink()).toBe(1)
    // The host went on routing to the port, main relays over IPC: both carry these.
    proc(0).emitData('one\n')
    w.preload.write('a', 'held-key', true)
    await sleep(60)
    proc(0).emitData('two\n')
    await sleep(60)
    // Main relays over IPC until the host's activation, so the page already has both once; the
    // copies on the port wait in its buffer.
    expect((w.delivered['a'] ?? []).join('')).toBe('one\ntwo\n')

    w.fire(CUTOVER_DEADLINE_MS)
    await sleep(120)
    expect(w.link.currentLink()).toBeUndefined()
    // The preload gave what it buffered once, then stayed on IPC; nothing twice, nothing lost.
    expect((w.delivered['a'] ?? []).join('')).toBe('one\ntwo\n')
    expect(proc(0).ops.filter((op) => op.startsWith('write:'))).toEqual(['write:held-key'])
    proc(0).emitData('three\n')
    w.preload.write('a', 'after', true)
    await sleep(80)
    expect((w.delivered['a'] ?? []).join('')).toBe('one\ntwo\nthree\n')
    expect(proc(0).ops.filter((op) => op.startsWith('write:'))).toEqual([
      'write:held-key',
      'write:after'
    ])
    // The supervisor's failure path was never taken: same host, nothing killed, nothing ended.
    expect(w.hostGoneCalls).toBe(0)
    expect(w.forks).toBe(1)
    expect(w.killSpy).not.toHaveBeenCalled()
    expect(proc(0).ops).not.toContain('kill')
    expect(w.logs.join('\n')).toContain('link 1')
  })

  it('the host names each live pty with the offset its copy had reached', async () => {
    world = await makeWorld()
    const w = world
    w.open('a')
    await settle()
    proc(0).emitData('abcd\n')
    await sleep(40)
    w.link.documentLoaded()
    await sleep(120)
    const active = w.toWindow.find((m) => m.channel === 'pty:linkActive')
    expect(active?.payload).toMatchObject({ link: 1, live: [{ id: 'a', seq: 5 }] })
  })

  it('a navigation that keeps the document keeps the link', async () => {
    world = await makeWorld()
    const w = world
    w.link.documentLoaded()
    await sleep(80)
    expect(w.link.currentLink()).toBe(1)
    const wc = new EventEmitter()
    const win = new EventEmitter()
    watchLinkWindow(wc, win, w.link, (url) => url.startsWith('app://renderer'))
    const disconnect = vi.spyOn(w.client, 'disconnectWindow')

    // Same document, or a navigation main blocks: the xterms live on, so does the link.
    wc.emit('did-start-navigation', {
      isMainFrame: true,
      isSameDocument: true,
      url: 'app://renderer/#x'
    })
    wc.emit('did-start-navigation', {
      isMainFrame: true,
      isSameDocument: false,
      url: 'https://elsewhere.example/'
    })
    wc.emit('did-start-navigation', {
      isMainFrame: false,
      isSameDocument: false,
      url: 'app://renderer/frame'
    })
    expect(w.link.currentLink()).toBe(1)
    expect(disconnect).not.toHaveBeenCalled()

    // The document replaced: the link ends with it.
    wc.emit('did-start-navigation', {
      isMainFrame: true,
      isSameDocument: false,
      url: 'app://renderer/index.html'
    })
    expect(w.link.currentLink()).toBeUndefined()
    expect(disconnect).toHaveBeenCalledWith(1)
  })

  it('a cancelled window close keeps the link', async () => {
    world = await makeWorld()
    const w = world
    w.link.documentLoaded()
    await sleep(80)
    const wc = new EventEmitter()
    const win = new EventEmitter()
    watchLinkWindow(wc, win, w.link, () => true)
    // `close` can be cancelled by the quit guard: it ends nothing.
    win.emit('close', {
      preventDefault() {
        // the quit guard may cancel the close; this stands in for that
      }
    })
    expect(w.link.currentLink()).toBe(1)
    // `closed` and the destruction of the page do.
    win.emit('closed')
    expect(w.link.currentLink()).toBeUndefined()
  })

  it('a reload and a host restart each make a new link, the old one first disconnected', async () => {
    world = await makeWorld()
    const w = world
    const disconnect = vi.spyOn(w.client, 'disconnectWindow')
    w.link.documentLoaded()
    await sleep(60)
    expect(w.link.currentLink()).toBe(1)
    w.link.documentLoaded()
    await sleep(60)
    expect(disconnect).toHaveBeenCalledWith(1)
    expect(w.link.currentLink()).toBe(2)
  })
})

/* ---- AC-18: main's link state, on its own -------------------------------------------------------- */

describe('the link main keeps', () => {
  /** `createPtyLink` over a recording fake: every call the link makes is kept, in order. */
  function fake(options: { host?: boolean; loaded?: boolean } = {}) {
    const calls: string[] = []
    const sent: { channel: string; payload: unknown }[] = []
    const yields: (() => void)[] = []
    const timers: { fn: () => void; ms: number; live: boolean }[] = []
    let hostReady = options.host ?? true
    const link = createPtyLink({
      enabled: () => true,
      isHostReady: () => hostReady,
      window: () => ({
        send: (channel, payload) => void sent.push({ channel, payload }),
        postMessage: (channel, payload) => void sent.push({ channel, payload })
      }),
      makeChannel: () => ({ hostEnd: {}, windowEnd: {} }),
      host: {
        connectWindow: (n) => void calls.push(`connect:${n}`),
        cutover: (n, paused) => void calls.push(`cutover:${n}:${paused.join(',')}`),
        disconnectWindow: (n) => void calls.push(`disconnect:${n}`)
      },
      clearRendererPauses: () => void calls.push('clearPauses'),
      setTimer: (fn, ms) => {
        const timer = { fn, ms, live: true }
        timers.push(timer)
        return timer
      },
      clearTimer: (timer) => void ((timer as { live: boolean }).live = false),
      yieldOnce: (fn) => void yields.push(fn),
      log: () => {}
    })
    if (options.loaded !== false) link.documentLoaded()
    return {
      link,
      calls,
      sent,
      yields,
      timers,
      setHostReady: (value: boolean) => void (hostReady = value),
      deadline: () => timers.find((t) => t.live && t.ms === CUTOVER_DEADLINE_MS)
    }
  }

  it('a deadline yields once, so a linkActive queued behind the stall wins', () => {
    const f = fake()
    f.link.onCutover(1, [])
    f.deadline()!.fn()
    // The deadline fired, but what is already queued is read first: the activation arrives now.
    expect(f.yields).toHaveLength(1)
    f.link.onLinkActive(1, [])
    f.yields[0]!()
    expect(f.calls).not.toContain('disconnect:1')
    expect(f.sent.some((m) => m.channel === 'pty:linkDown')).toBe(false)
    expect(f.link.relaysData()).toBe(false)
  })

  it('a late linkActive of a dropped link is ignored', () => {
    const f = fake()
    f.link.onCutover(1, ['a'])
    f.deadline()!.fn()
    f.yields[0]!()
    expect(f.calls).toContain('disconnect:1')
    expect(f.sent.at(-1)).toMatchObject({
      channel: 'pty:linkDown',
      payload: { reason: 'deadline' }
    })
    const callsBefore = f.calls.length
    const sentBefore = f.sent.length

    f.link.onLinkActive(1, [{ id: 'a', incarnation: 1, seq: 9 }])
    // Not shown to the page, no renderer pause cleared, and main keeps relaying over IPC.
    expect(f.sent.length).toBe(sentBefore)
    expect(f.calls.length).toBe(callsBefore)
    expect(f.link.relaysData()).toBe(true)
    expect(f.link.currentLink()).toBeUndefined()

    // Nor does the activation of an older link count for the link that replaced it.
    f.link.documentLoaded()
    expect(f.link.currentLink()).toBe(2)
    f.link.onLinkActive(1, [])
    expect(f.link.relaysData()).toBe(true)
  })

  it('a second cutover of the same link, or of another link, is ignored', () => {
    const f = fake()
    f.link.onCutover(1, ['a'])
    f.link.onCutover(1, ['b'])
    f.link.onCutover(9, ['c'])
    expect(f.calls.filter((c) => c.startsWith('cutover:'))).toEqual(['cutover:1:a'])
    expect(f.timers.filter((t) => t.live && t.ms === CUTOVER_DEADLINE_MS)).toHaveLength(1)
    // After the activation a cutover again changes nothing either.
    f.link.onLinkActive(1, [])
    f.link.onCutover(1, ['d'])
    expect(f.calls.filter((c) => c.startsWith('cutover:'))).toEqual(['cutover:1:a'])
  })

  it('a restarted host gets a new link, a host not yet up none', () => {
    const f = fake()
    expect(f.link.currentLink()).toBe(1)
    f.link.hostLost()
    expect(f.sent.at(-1)).toMatchObject({
      channel: 'pty:linkDown',
      payload: { reason: 'hostLost' }
    })
    expect(f.link.currentLink()).toBeUndefined()
    expect(f.link.relaysData()).toBe(true)
    f.link.hostReady()
    expect(f.link.currentLink()).toBe(2)
    expect(f.calls.filter((c) => c.startsWith('connect:'))).toEqual(['connect:1', 'connect:2'])

    // Before the document loaded there is nothing to link.
    const early = fake({ loaded: false })
    early.link.hostReady()
    expect(early.link.currentLink()).toBeUndefined()
    early.link.documentLoaded()
    expect(early.link.currentLink()).toBe(1)
  })
})

/* ---- AC-19: versions ---------------------------------------------------------------------------- */

describe('the version of the data port', () => {
  it('a version mismatch on the data port is refused', async () => {
    const errors: string[] = []
    const error = vi.spyOn(console, 'error').mockImplementation((...args) => {
      errors.push(args.join(' '))
    })
    try {
      const pair = createPortPair(hop)
      createPtyHostCore(pair.host)
      const seen: HostToMain[] = []
      pair.main.onMessage((message) => void seen.push(message))
      const posted: unknown[] = []
      let onPortMessage: (message: unknown) => void = () => {}
      let closed = false
      const dataPort: HostDataPort = {
        postMessage: (message) => void posted.push(message),
        onMessage: (listener) => void (onPortMessage = listener),
        onClose: () => {},
        close: () => void (closed = true)
      }
      pair.main.postMessage(versioned({ type: 'connectWindow', link: 1 }), [dataPort])
      await settle()
      onPortMessage({ v: V - 1, type: 'hello', link: 1 })
      await settle()
      // That port is closed, with one error naming both versions and nothing delivered on it.
      expect(closed).toBe(true)
      expect(posted).toEqual([])
      expect(errors.join('\n')).toContain(`version ${V}`)
      expect(errors.join('\n')).toContain(`version ${V - 1}`)
      // The host and the control route are untouched: a PTY still spawns, prints and is copied.
      pair.main.postMessage(
        versioned({
          type: 'spawn',
          id: 'a',
          incarnation: 1,
          file: 'sh',
          args: [],
          options: {}
        } satisfies MainToHost)
      )
      await settle()
      proc(0).emitData('still here')
      await sleep(40)
      expect(seen.map((m) => m.type)).toContain('spawned')
      expect(seen.find((m) => m.type === 'data')).toMatchObject({ data: 'still here' })
      expect(seen.some((m) => m.type === 'refused')).toBe(false)
    } finally {
      error.mockRestore()
    }
  })
})

/* ---- AC-20: notes, holds ------------------------------------------------------------------------ */

describe('what main keeps hearing', () => {
  it('write notes keep main’s typing and registry bookkeeping', async () => {
    // The host core alone, on a control port the test reads.
    const pair = createPortPair(hop)
    createPtyHostCore(pair.host)
    const log: string[] = []
    const notes: HostToMain[] = []
    pair.main.onMessage((message) => {
      notes.push(message)
      log.push(message.type)
    })
    const channel = new MessageChannel()
    pair.main.postMessage(versioned({ type: 'connectWindow', link: 1 }), [hostEndOf(channel.port1)])
    pair.main.postMessage(
      versioned({ type: 'spawn', id: 'a', incarnation: 1, file: 'sh', args: [], options: {} })
    )
    await settle()
    const rendererPort = windowEndOf(channel.port2)
    rendererPort.onMessage(() => {})
    rendererPort.postMessage({ v: V, type: 'hello', link: 1 })
    await settle()
    pair.main.postMessage(versioned({ type: 'cutover', link: 1, paused: [] }))
    await settle()
    const before = Date.now()
    rendererPort.postMessage({ v: V, type: 'write', id: 'a', data: 'ls\x03', operator: true })
    rendererPort.postMessage({ v: V, type: 'resize', id: 'a', cols: 0, rows: 40 })
    await settle()
    channel.port1.close()
    channel.port2.close()

    // `wrote` is posted before the PTY gets the bytes, with the host's own clock.
    const wrote = notes.find((m) => m.type === 'wrote') as Extract<HostToMain, { type: 'wrote' }>
    expect(wrote).toMatchObject({ id: 'a', incarnation: 1, data: 'ls\x03', operator: true })
    expect(wrote.at).toBeGreaterThanOrEqual(before)
    expect(proc(0).ops[0]).toBe('write:ls\x03')
    const requested = notes.find((m) => m.type === 'resizeRequested') as Extract<
      HostToMain,
      { type: 'resizeRequested' }
    >
    expect(requested).toMatchObject({ id: 'a', cols: 1, rows: 40 })
    expect(log.indexOf('wrote')).toBeLessThan(log.indexOf('resizeRequested'))

    // Main's bookkeeping from the note is what the IPC route stamped, with the host's time.
    const clocks = { main: 5_000 }
    const stamp = (route: 'ipc' | 'note'): unknown => {
      const registry = new TerminalRegistry(() => clocks.main)
      registry.register({
        terminalId: 't',
        ptyId: 'a',
        folder: '/f',
        origin: 'operator',
        size: { cols: 80, rows: 24 }
      })
      const typing = createTypingSignal(() => clocks.main)
      const rec: { lastCtrlCAt?: number; cols: number; rows: number } = { cols: 80, rows: 24 }
      // The IPC route stamps with main's clock; the note stamps with the host's acceptance time.
      const at = route === 'ipc' ? clocks.main : wrote.at
      applyWriteNote({ registry, typing, rec }, 'a', wrote.data, at)
      applyResizeNote({ registry, rec }, 'a', requested.cols, requested.rows)
      return {
        written: registry.get('t')?.lastOperatorWriteAt,
        typed: typing.lastAt(),
        ctrlC: rec.lastCtrlCAt,
        size: registry.get('t')?.size,
        rec: { cols: rec.cols, rows: rec.rows }
      }
    }
    const today = stamp('ipc') as Record<string, unknown>
    const viaNote = stamp('note') as Record<string, unknown>
    expect(viaNote).toEqual({ ...today, written: wrote.at, typed: wrote.at, ctrlC: wrote.at })
    expect(viaNote.size).toEqual({ cols: 1, rows: 40 })
  })

  it('writeUnlessTyped is dropped while a write of the window is still on its way to main', async () => {
    // Main's end of the control route holds what the host says until the test lets it through.
    const pair = createPortPair(hop)
    createPtyHostCore(pair.host)
    let hold = false
    const held: (() => void)[] = []
    const client = createPtyHostClient({
      ...pair.main,
      onMessage: (listener) =>
        pair.main.onMessage((message) => {
          if (hold) held.push(() => listener(message))
          else listener(message)
        })
    })
    const channel = new MessageChannel()
    client.connectWindow(1, hostEndOf(channel.port1))
    const pty = client.spawn('sh', [], { ptyId: 'a' })
    await pty.whenSpawned
    pty.start()
    const rendererPort = windowEndOf(channel.port2)
    rendererPort.onMessage(() => {})
    rendererPort.postMessage({ v: V, type: 'hello', link: 1 })
    await settle()
    client.cutover(1, [])
    await settle()

    pty.writeUnlessTyped('1')
    await settle()
    hold = true
    rendererPort.postMessage({ v: V, type: 'write', id: 'a', data: 'k', operator: true })
    await settle()
    pty.writeUnlessTyped('2')
    await settle()
    hold = false
    for (const release of held) release()
    pty.writeUnlessTyped('3')
    await settle()
    channel.port1.close()
    channel.port2.close()

    expect(proc(0).ops.filter((op) => op.startsWith('write:'))).toEqual([
      'write:1',
      'write:k',
      'write:3'
    ])
  })

  it('a requested size is recorded at once and the applied size only on success', async () => {
    const pair = createPortPair(hop)
    createPtyHostCore(pair.host)
    const heard: HostToMain[] = []
    pair.main.onMessage((message) => void heard.push(message))
    const channel = new MessageChannel()
    pair.main.postMessage(versioned({ type: 'connectWindow', link: 1 }), [hostEndOf(channel.port1)])
    pair.main.postMessage(
      versioned({ type: 'spawn', id: 'a', incarnation: 1, file: 'sh', args: [], options: {} })
    )
    const rendererPort = windowEndOf(channel.port2)
    rendererPort.onMessage(() => {})
    rendererPort.postMessage({ v: V, type: 'hello', link: 1 })
    await settle()
    pair.main.postMessage(versioned({ type: 'cutover', link: 1, paused: [] }))
    await settle()
    proc(0).resizeThrows = true
    rendererPort.postMessage({ v: V, type: 'resize', id: 'a', cols: 90, rows: 30 })
    await settle()
    expect(heard.some((m) => m.type === 'resizeRequested')).toBe(true)
    expect(heard.some((m) => m.type === 'resized')).toBe(false)
    proc(0).resizeThrows = false
    rendererPort.postMessage({ v: V, type: 'resize', id: 'a', cols: 91, rows: 31 })
    await settle()
    expect(heard.find((m) => m.type === 'resized')).toMatchObject({ cols: 91, rows: 31 })
    channel.port1.close()
    channel.port2.close()
  })

  it('a renderer pause dies with its link', async () => {
    world = await makeWorld()
    const w = world
    w.open('a')
    w.link.documentLoaded()
    await sleep(100)
    expect(w.link.currentLink()).toBe(1)
    // The renderer's pause goes on the port, and holds the PTY with main nowhere in the path.
    w.preload.pause('a')
    await sleep(40)
    expect(proc(0).paused).toBe(true)
    // A model pause and a renderer pause combine: one source's resume leaves it paused.
    w.modelPaused.add('a')
    w.mainFlow('a')
    w.preload.resume('a')
    await sleep(40)
    expect(proc(0).paused).toBe(true)
    w.modelPaused.delete('a')
    w.mainFlow('a')
    await sleep(40)
    expect(proc(0).paused).toBe(false)
    // A pause the renderer holds ends with its document, on both routes.
    w.preload.pause('a')
    await sleep(40)
    expect(proc(0).paused).toBe(true)
    w.link.documentGone()
    await sleep(60)
    expect(proc(0).paused).toBe(false)
    expect(w.rendererPaused.size).toBe(0)
  })

  it('a paused pty stays paused across the cutover', async () => {
    world = await makeWorld()
    const w = world
    w.open('a')
    await settle()
    // Paused on the IPC route: main's own flag holds it.
    w.preload.pause('a')
    await sleep(40)
    expect(proc(0).paused).toBe(true)
    w.link.documentLoaded()
    await sleep(120)
    expect(w.link.currentLink()).toBe(1)
    // Main cleared its flag at the activation, and the host's link hold took over first.
    expect(w.rendererPaused.size).toBe(0)
    expect(proc(0).paused).toBe(true)
    expect(proc(0).ops).not.toContain('resume')
    w.preload.resume('a')
    await sleep(40)
    expect(proc(0).paused).toBe(false)
  })
})

/* ---- AC-36: exit and the retry's notice --------------------------------------------------------- */

describe('the end of a PTY', () => {
  it('a failed retry’s notice reaches main before the exit through the asynchronous client', async () => {
    const pair = createPortPair(hop)
    createPtyHostCore(pair.host)
    const client = createPtyHostClient(pair.main)
    const order: string[] = []
    client.onOutput((id, data, seq) => void order.push(`output:${id}:${seq}:${data.trim()}`))
    const first = client.spawn('sh', [], { ptyId: 'a' })
    first.onData(() => {})
    first.onExit(() => {
      // What `pty.ts` does for a spawn that carried the companion's plugin dir and died at once.
      client.inject('a', 'restarted without bundled plugins\r\n')
      h.failNextSpawn = true
      const second = client.spawn('sh', [], { ptyId: 'a' })
      void second.whenSpawned.catch(() => order.push('exit:a'))
    })
    first.start()
    await settle()
    proc(0).emitData('boot\r\n')
    await sleep(40)
    proc(0).emitExit(1)
    await sleep(80)
    expect(order.filter((entry) => entry.startsWith('output'))).toHaveLength(2)
    const notice = order.findIndex((entry) => entry.includes('restarted without bundled plugins'))
    expect(notice).toBeGreaterThan(-1)
    expect(order.indexOf('exit:a')).toBeGreaterThan(notice)
    // The notice carries the next offset of the stream, so main's last applied offset covers it.
    const seqs = order
      .filter((entry) => entry.startsWith('output'))
      .map((entry) => Number(entry.split(':')[2]))
    expect(seqs[1]).toBeGreaterThan(seqs[0]!)
  })
})

/* ---- AC-37: queries across the replay fence ----------------------------------------------------- */

describe('queries across the replay fence', () => {
  it('a query gets one answer across the replay fence', async () => {
    world = await makeWorld()
    const w = world
    w.open('a')
    w.link.documentLoaded()
    await sleep(120)
    expect(w.link.currentLink()).toBe(1)

    // A query printed before the replay offset, which main's screen model answers.
    const before = 'A-query\x1b[6n'
    proc(0).emitData(before)
    await sleep(60)
    const replaySeq = w.deliveredSeq['a']!.at(-1)!
    const modelAnswers = [before].filter((chunk) => chunk.includes('\x1b[6n')).length

    // The renderer adopts the PTY: the xterm answers a query it parses, the replay's included.
    const written: string[] = []
    const typed: string[] = []
    let onData: (data: string) => void = () => {}
    const term: AdoptTerm = {
      write(data, done) {
        written.push(data)
        // An xterm replies through `onData` while it parses a query, then calls back.
        if (data.includes('\x1b[6n')) onData('\x1b[1;1R')
        done?.()
      },
      onData(cb) {
        onData = cb
        return {
          dispose() {
            // nothing to release in a fake
          }
        }
      }
    }
    const subscribers = new Set<(data: string, seq: number) => void>()
    // Chunks the port delivers after the replay reply, below its offset, as the port is not
    // ordered with the IPC reply.
    const late: { data: string; seq: number }[] = [{ data: before, seq: replaySeq }]
    const api = {
      onPtyData: (_id: string, cb: (data: string, seq: number) => void) => {
        subscribers.add(cb)
        return () => void subscribers.delete(cb)
      },
      ptyReplay: async () => {
        await sleep(5)
        return { data: before, seq: replaySeq }
      },
      ptyWrite: (_id: string, data: string) => void typed.push(data)
    }
    const adopting = adoptTerminal(api, 'a', term)
    await sleep(30)
    // The late chunk arrives after the replay reply and is below its offset.
    for (const chunk of late) for (const cb of subscribers) cb(chunk.data, chunk.seq)
    // A query printed after the offset: live, answered by this xterm only.
    for (const cb of subscribers) cb('B-query\x1b[6n', replaySeq + 12)
    const off = await adopting
    await sleep(20)
    off()

    expect(written).toEqual([before, 'B-query\x1b[6n'])
    // The replay's query was answered by main's model, the live one by the xterm: one each.
    expect(typed).toEqual(['\x1b[1;1R'])
    expect(modelAnswers + typed.length).toBe(2)
  })
})

/* ---- AC-38: the switch -------------------------------------------------------------------------- */

describe('the switch', () => {
  it('inline mode and the switch off stay on ipc', async () => {
    expect(ptyPortEnabled({ HARNU_PTY_HOST: '1', HARNU_PTY_PORT: '1' })).toBe(true)
    expect(ptyPortEnabled({ HARNU_PTY_HOST: '1', HARNU_PTY_PORT: '0' })).toBe(false)
    expect(ptyPortEnabled({ HARNU_PTY_HOST: '0', HARNU_PTY_PORT: '1' })).toBe(false)
    expect(ptyPortEnabled({ HARNU_PTY_PORT: '1', VITEST: 'true' })).toBe(false)
    expect(ptyPortEnabled({ HARNU_PTY_PORT: '1' })).toBe(true)

    world = await makeWorld({ enabled: false })
    const w = world
    w.open('a')
    w.link.documentLoaded()
    await sleep(80)
    // No port is made: nothing was sent to the window and no channel was asked for.
    expect(w.link.currentLink()).toBeUndefined()
    expect(w.toWindow.some((m) => m.channel === 'pty:port')).toBe(false)
    // Create, write, resize, pause and exit work on the IPC route.
    proc(0).emitData('hello\n')
    w.preload.write('a', 'key', true)
    w.preload.resize('a', 100, 40)
    w.preload.pause('a')
    // The key's window lifts a renderer's pause until it closes (AC-29).
    await sleep(200)
    expect((w.delivered['a'] ?? []).join('')).toBe('hello\n')
    expect(proc(0).ops).toEqual(['write:key', 'resize:100x40', 'pause'])
    w.preload.resume('a')
    proc(0).emitExit(0)
    await sleep(60)
    expect(w.exits).toMatchObject([{ id: 'a' }])
  })
})

/* ---- AC-40: the link is the default (S-4b) ------------------------------------------------------ */

describe('the default', () => {
  it('the link is on unless the switch is 0', async () => {
    // Unset, `1` and any other word make the link on a utility host; only `0` keeps the IPC route.
    expect(ptyPortEnabled({ HARNU_PTY_HOST: '1' })).toBe(true)
    expect(ptyPortEnabled({})).toBe(true)
    expect(ptyPortEnabled({ HARNU_PTY_PORT: '1' })).toBe(true)
    expect(ptyPortEnabled({ HARNU_PTY_PORT: 'on' })).toBe(true)
    expect(ptyPortEnabled({ HARNU_PTY_PORT: '0' })).toBe(false)
    expect(ptyPortEnabled({ HARNU_PTY_HOST: '1', HARNU_PTY_PORT: '0' })).toBe(false)
    // Without a utility host there is nothing to link to, whatever the switch says.
    expect(ptyPortEnabled({ HARNU_PTY_HOST: '0' })).toBe(false)
    expect(ptyPortEnabled({ HARNU_PTY_HOST: '0', HARNU_PTY_PORT: '1' })).toBe(false)

    // And the manager acts on it: a document load on an unset switch gets its two port ends...
    world = await makeWorld({ env: { HARNU_PTY_HOST: '1' } })
    world.open('a')
    world.link.documentLoaded()
    await sleep(80)
    expect(world.link.currentLink()).toBeTypeOf('number')
    expect(world.toWindow.some((m) => m.channel === 'pty:port')).toBe(true)
    world.close()

    // ...and on `0` it gets none, so create, write and output stay on the IPC route.
    world = await makeWorld({ env: { HARNU_PTY_HOST: '1', HARNU_PTY_PORT: '0' } })
    world.open('a')
    world.link.documentLoaded()
    await sleep(80)
    expect(world.link.currentLink()).toBeUndefined()
    expect(world.toWindow.some((m) => m.channel === 'pty:port')).toBe(false)
  })
})

/* ---- Found by the live check: Electron's port refuses an explicit `undefined` transfer list ----- */

describe('the utility process channel', () => {
  it('a message without a data port is posted without a transfer list', () => {
    const posts: { message: unknown; args: number }[] = []
    const channel = {
      port1: {
        // Electron's `MessagePortMain.postMessage` throws on a second argument that is not an array.
        postMessage(this: unknown, message: unknown, transfer?: unknown[]) {
          const args = arguments.length
          if (args > 1 && !Array.isArray(transfer)) {
            throw new TypeError('transferables must be an array of MessagePorts')
          }
          posts.push({ message, args })
        },
        on: () => undefined,
        start: () => undefined
      },
      port2: {}
    }
    const child = { on: () => undefined, postMessage: () => undefined, kill: () => undefined }
    const host = utilityHost(child as never, channel as never)
    host.postMessage(versioned({ type: 'cutover', link: 1, paused: [] }))
    host.postMessage(versioned({ type: 'ping' }))
    const port = {}
    host.postMessage(versioned({ type: 'connectWindow', link: 2 }), [port])
    expect(posts.map((p) => p.args)).toEqual([1, 1, 2])
  })
})
