// JSON-RPC client of `codex app-server` over its Unix socket (WebSocket text frames, one
// JSON-RPC message per frame). Plays Harnu's role as a second client of the server.
// Records every message with a timestamp, counts streaming deltas, and can drop them at the
// socket (the filter the plan's F4 puts in front of the main thread's event fan-out).
import { EventEmitter } from 'node:events'
import { connectUnixWebSocket } from './ws-unix.mjs'

// Streaming deltas, from the ServerNotification enum
// (codex-rs/app-server-protocol/src/protocol/common.rs). Kept in one place so S10 can count them.
export const DELTA_METHODS = new Set([
  'item/agentMessage/delta',
  'item/plan/delta',
  'item/reasoning/summaryTextDelta',
  'item/reasoning/summaryPartAdded',
  'item/reasoning/textDelta',
  'item/commandExecution/outputDelta',
  'item/fileChange/outputDelta',
  'command/exec/outputDelta',
  'process/outputDelta'
])

export class RpcClient extends EventEmitter {
  constructor(name, ws) {
    super()
    this.name = name
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    this.log = []
    this.counts = { total: 0, deltas: 0, passed: 0 }
    this.dropDeltas = false
    ws.on('message', (text) => this.#onMessage(text))
    ws.on('close', () => this.emit('close'))
  }

  static async connect(name, socketPath, opts = {}) {
    const ws = await connectUnixWebSocket(socketPath)
    const c = new RpcClient(name, ws)
    c.dropDeltas = !!opts.dropDeltas
    return c
  }

  #onMessage(text) {
    const t = Date.now()
    let msg
    try {
      msg = JSON.parse(text)
    } catch {
      this.log.push({ t, dir: 'in', bad: text.slice(0, 200) })
      return
    }
    this.counts.total++
    const isDelta = msg.method && DELTA_METHODS.has(msg.method)
    if (isDelta) this.counts.deltas++
    if (isDelta && this.dropDeltas) return
    this.counts.passed++
    this.log.push({ t, dir: 'in', msg })
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.pending.get(msg.id)
      if (p) {
        this.pending.delete(msg.id)
        if (msg.error) p.reject(Object.assign(new Error(msg.error.message), { rpc: msg.error }))
        else p.resolve(msg.result)
      }
      return
    }
    if (msg.id !== undefined && msg.method) {
      this.emit('serverRequest', msg)
      return
    }
    if (msg.method) this.emit('notification', msg)
  }

  #send(obj) {
    this.log.push({ t: Date.now(), dir: 'out', msg: obj })
    this.ws.send(JSON.stringify(obj))
  }

  request(method, params, { timeoutMs = 30000 } = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${this.name}: ${method} timed out`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        }
      })
      this.#send({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method, params) {
    this.#send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })
  }

  respond(id, result) {
    this.#send({ jsonrpc: '2.0', id, result })
  }

  respondError(id, code, message) {
    this.#send({ jsonrpc: '2.0', id, error: { code, message } })
  }

  async initialize(experimental = false) {
    const r = await this.request('initialize', {
      clientInfo: { name: 'harnu-spike', title: 'Harnu F1 spike', version: '0.0.0' },
      capabilities: { experimentalApi: experimental }
    })
    this.notify('initialized')
    return r
  }

  waitFor(pred, { timeoutMs = 20000, what = 'event' } = {}) {
    return new Promise((resolve, reject) => {
      const hit = this.log.find((e) => e.dir === 'in' && e.msg && pred(e.msg))
      if (hit) return resolve(hit.msg)
      const onAny = (msg) => {
        if (pred(msg)) {
          cleanup()
          resolve(msg)
        }
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error(`${this.name}: timed out waiting for ${what}`))
      }, timeoutMs)
      const cleanup = () => {
        clearTimeout(timer)
        this.off('notification', onAny)
        this.off('serverRequest', onAny)
      }
      this.on('notification', onAny)
      this.on('serverRequest', onAny)
    })
  }

  // Like waitFor, but only for messages that arrive after this call.
  next(pred, opts = {}) {
    const mark = this.log.length
    return new Promise((resolve, reject) => {
      const check = () => {
        for (let i = mark; i < this.log.length; i++) {
          const e = this.log[i]
          if (e.dir === 'in' && e.msg && pred(e.msg)) return e.msg
        }
        return null
      }
      const found = check()
      if (found) return resolve(found)
      const onAny = () => {
        const m = check()
        if (m) {
          cleanup()
          resolve(m)
        }
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error(`${this.name}: timed out waiting for ${opts.what || 'event'}`))
      }, opts.timeoutMs || 20000)
      const cleanup = () => {
        clearTimeout(timer)
        this.off('notification', onAny)
        this.off('serverRequest', onAny)
      }
      this.on('notification', onAny)
      this.on('serverRequest', onAny)
    })
  }

  close() {
    this.ws.close()
  }
}
