// T543 spike: a minimal OpenCode 2 adapter, as Harnu's second client of a shared server.
// It speaks Harnu's vocabulary (spec §5.2) on the way up and the OpenCode HTTP API on the way down.
// Async I/O only (fetch + streamed SSE); no sync fs, no child processes (spec §5.12).
import { EventEmitter } from 'node:events'

export class OpenCodeServer {
  constructor({ url, password, user = 'opencode' }) {
    this.url = url.replace(/\/$/, '')
    this.auth = 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64')
    this.used = new Map() // "METHOD /path-template" -> count, for the write-up
  }
  async call(method, path, body, template = path) {
    const key = `${method} ${template}`
    this.used.set(key, (this.used.get(key) || 0) + 1)
    const res = await fetch(this.url + path, {
      method,
      headers: {
        authorization: this.auth,
        ...(body ? { 'content-type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    })
    const text = await res.text()
    let json
    try {
      json = text ? JSON.parse(text) : undefined
    } catch {
      json = text
    }
    if (!res.ok) {
      const err = new Error(`${key} -> ${res.status} ${text.slice(0, 200)}`)
      err.status = res.status
      err.body = json
      throw err
    }
    return json
  }
  // Streams /api/event; calls onEvent(evt, receivedAtMs). Returns an abort function.
  subscribe(onEvent, { types } = {}) {
    const ctrl = new AbortController()
    const q = types ? '?' + types.map((t) => 'types=' + encodeURIComponent(t)).join('&') : ''
    this.used.set('GET /api/event', (this.used.get('GET /api/event') || 0) + 1)
    const run = async () => {
      const res = await fetch(this.url + '/api/event' + q, {
        headers: { authorization: this.auth, accept: 'text/event-stream' },
        signal: ctrl.signal
      })
      const dec = new TextDecoder()
      let buf = ''
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true })
        let i
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, i)
          buf = buf.slice(i + 2)
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data: ')) continue
            try {
              onEvent(JSON.parse(line.slice(6)), performance.now())
            } catch {
              /* tolerant reader: ignore malformed frames */
            }
          }
        }
      }
    }
    const done = run().catch((e) => {
      if (e.name !== 'AbortError')
        onEvent({ type: '__stream_error', error: String(e) }, performance.now())
    })
    return { abort: () => ctrl.abort(), done }
  }
}

// Maps OpenCode events to Harnu's adapter events (spec §5.2), keyed by Harnu row id.
export class OpenCodeAdapter extends EventEmitter {
  constructor(server, { bufferMax = 256, bufferMaxAgeMs = 30_000 } = {}) {
    super()
    this.server = server
    this.rows = new Map() // harnuSessionId -> { nativeId }
    this.byNative = new Map() // nativeId -> harnuSessionId
    this.pending = new Map() // nativeId -> [{evt, at}] events before identity.bound
    this.dropped = 0
    this.bufferMax = bufferMax
    this.bufferMaxAgeMs = bufferMaxAgeMs
    this.ourReplies = new Map() // permission request id -> decision Harnu sent
    this.approvals = new Map() // request id -> { harnuSessionId, askedAt }
    this.stateOf = new Map()
    this.firstEventAt = new Map()
    this.manifest = {
      mintsSessionId: true, // POST /api/session { id } and TUI --session create-if-missing
      fork: true,
      transcriptTruth: true, // durable per-session log (experimental) + message list
      usage: 'live',
      toolRestriction: 'allowlist', // session permission ruleset; not verified exact here
      instructionInjection: 'append', // experimental instructions entries; not exercised
      hooksAnswerPermissions: true,
      denyBeforeExecution: true, // via session ruleset deny rules: see check 7
      discoversExternalSessions: true, // same server only
      receivesMessages: false
    }
  }

  start() {
    this.sub = this.server.subscribe((evt, at) => this.#onNative(evt, at))
    return this.sub
  }
  stop() {
    this.sub?.abort()
  }

  // launch: returns a process spec for the PTY host (spec §5.12), never a live handle.
  async launch({ harnuSessionId, cwd, nativeId, createViaApi = true, permissions }) {
    this.rows.set(harnuSessionId, { nativeId: null, cwd })
    this.emit('harnu', {
      type: 'session.started',
      harnuSessionId,
      provider: 'opencode',
      cwd,
      nativeId
    })
    if (createViaApi) {
      await this.server.call('POST', '/api/session', {
        id: nativeId,
        location: { directory: cwd },
        ...(permissions ? { permissions } : {})
      })
    }
    return {
      command: 'opencode',
      args: ['--server', this.server.url, '--session', nativeId, cwd],
      env: { OPENCODE_SERVER_PASSWORD: '<secret>' },
      cwd
    }
  }

  bind(harnuSessionId, nativeId) {
    const row = this.rows.get(harnuSessionId)
    row.nativeId = nativeId
    this.byNative.set(nativeId, harnuSessionId)
    this.emit('harnu', { type: 'identity.bound', harnuSessionId, nativeId })
    const held = this.pending.get(nativeId) || []
    this.pending.delete(nativeId)
    const now = performance.now()
    for (const { evt, at } of held) {
      if (now - at > this.bufferMaxAgeMs) {
        this.dropped++
        continue
      }
      this.#route(harnuSessionId, evt, at, true)
    }
    return held.length
  }

  async answerApproval(harnuSessionId, id, decision /* once|always|reject */) {
    const nativeId = this.rows.get(harnuSessionId)?.nativeId
    this.ourReplies.set(id, decision)
    try {
      await this.server.call(
        'POST',
        `/api/session/${nativeId}/permission/${id}/reply`,
        { decision },
        '/api/session/{sessionID}/permission/{requestID}/reply'
      )
      return decision === 'reject' ? 'denied' : 'allowed'
    } catch (e) {
      this.ourReplies.delete(id)
      if (e.status === 404) return 'already-settled'
      throw e
    }
  }

  async setRules(harnuSessionId, permissions) {
    const nativeId = this.rows.get(harnuSessionId).nativeId
    return this.server.call(
      'PATCH',
      `/api/session/${nativeId}`,
      { permissions },
      '/api/session/{sessionID}'
    )
  }
  async interrupt(harnuSessionId) {
    const nativeId = this.rows.get(harnuSessionId).nativeId
    return this.server.call(
      'POST',
      `/api/session/${nativeId}/interrupt`,
      {},
      '/api/session/{sessionID}/interrupt'
    )
  }
  async listSessions(directory) {
    const q = directory ? `?directory=${encodeURIComponent(directory)}` : ''
    return (await this.server.call('GET', '/api/session' + q, undefined, '/api/session')).data
  }
  async pendingApprovals() {
    return (
      await this.server.call('GET', '/api/permission/request', undefined, '/api/permission/request')
    ).data
  }

  #onNative(evt, at) {
    this.emit('native', evt, at)
    const nativeId = evt.data?.sessionID
    if (!nativeId) return
    const harnuSessionId = this.byNative.get(nativeId)
    if (!harnuSessionId) {
      // Unknown native id: either an external session, or one not bound yet.
      if (evt.type === 'session.created')
        this.emit('harnu', {
          type: 'external.session',
          nativeId,
          cwd: evt.data.location?.directory
        })
      const q = this.pending.get(nativeId) || []
      if (q.length >= this.bufferMax) {
        q.shift()
        this.dropped++
      }
      q.push({ evt, at })
      this.pending.set(nativeId, q)
      return
    }
    this.#route(harnuSessionId, evt, at, false)
  }

  #setState(h, state, at, cause) {
    if (this.stateOf.get(h) === state) return
    this.stateOf.set(h, state)
    this.emit('harnu', { type: 'state.changed', harnuSessionId: h, state, cause, at })
  }

  #route(h, evt, at, replayed) {
    if (!this.firstEventAt.has(h)) this.firstEventAt.set(h, at)
    const d = evt.data
    const base = { harnuSessionId: h, at, replayed, nativeEvent: evt.type, seq: evt.durable?.seq }
    switch (evt.type) {
      case 'session.execution.started':
        this.#setState(h, 'working', at, evt.type)
        break
      case 'permission.asked':
        this.approvals.set(d.id, { harnuSessionId: h, askedAt: at })
        this.emit('harnu', {
          ...base,
          type: 'approval.requested',
          id: d.id,
          tool: d.action,
          input: d.resources,
          options: ['once', 'always', 'reject'],
          source: d.source
        })
        this.#setState(h, 'needs-input', at, evt.type)
        break
      case 'permission.replied': {
        const ours = this.ourReplies.has(d.requestID)
        this.emit('harnu', {
          ...base,
          type: 'approval.resolved',
          id: d.requestID,
          by: ours ? 'harnu' : 'provider-ui',
          reply: d.reply
        })
        this.approvals.delete(d.requestID)
        if (this.approvals.size === 0) this.#setState(h, 'working', at, evt.type)
        break
      }
      case 'session.usage.updated':
        this.lastUsage = { tokens: d.tokens, cost: d.cost }
        this.emit('harnu', { ...base, type: 'telemetry.usage', tokens: d.tokens, cost: d.cost })
        break
      case 'session.execution.succeeded':
        this.emit('harnu', { ...base, type: 'turn.completed', usage: this.lastUsage })
        this.#setState(h, 'idle', at, evt.type)
        break
      case 'session.execution.interrupted':
        for (const [id, a] of this.approvals)
          if (a.harnuSessionId === h)
            this.emit('harnu', { ...base, type: 'approval.resolved', id, by: 'cancelled' })
        this.#setState(h, 'idle', at, evt.type)
        break
      case 'session.execution.failed':
        this.emit('harnu', { ...base, type: 'provider.error', kind: 'unknown', detail: d })
        this.#setState(h, 'failed', at, evt.type)
        break
      case 'session.deleted':
        this.emit('harnu', { ...base, type: 'session.ended', reason: 'archived' })
        break
      case 'session.tool.called':
        this.emit('harnu', { ...base, type: 'tool.called', executed: d.executed, input: d.input })
        break
      case 'session.tool.success':
      case 'session.tool.failed':
        this.emit('harnu', { ...base, type: evt.type.replace('session.', ''), detail: d })
        break
      default:
        break
    }
  }
}
