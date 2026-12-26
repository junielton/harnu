/**
 * A sign-in and an MCP server on 127.0.0.1 that behave like Google's, for the tests of
 * `scripts/dev/connector-signin-trial.mjs`. Every answer that may hold something private holds a planted
 * random word, and every refusal repeats what it was sent, as a careless server would.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

const word = (kind: string): string => `${kind}${randomBytes(12).toString('hex')}`
const G = 'https://www.googleapis.com/auth/'

export interface Behaviour {
  /** The permissions in the token answer. `null`: the answer names none. */
  granted?: (asked: string) => string | null
  refreshToken?: boolean
  renew?: 'ok' | 'ended' | 'down' | 'wider'
  /** What the browser brings back. `silent`: nobody answers. */
  browser?: 'answer' | 'silent' | 'deny' | 'wrong-state' | 'no-state' | 'wrong-issuer' | 'no-issuer'
  /** `hang`: a token is given, and the answer never arrives. `unreadable`, `half`: it arrives broken. */
  exchange?: 'ok' | 'bad-client' | 'down' | 'moved' | 'hang' | 'unreadable' | 'half'
  read?: 'ok' | 'http403' | 'tool-error' | 'api-off'
  write?:
    | 'http401'
    | 'http403'
    | 'bare401'
    | 'status403'
    | 'bare403'
    | 'protocol-refusal'
    | 'protocol-error'
    | 'rate-limit'
    | 'quota'
    | 'policy'
    | 'down'
    | 'hang'
    | 'scope-header'
    | 'tool-error'
    | 'accept'
    | 'accept-no-delete'
    | 'accept-unlisted'
    | 'approval'
    | 'bad-request'
    | 'write-then-down'
    | 'refuse-but-write'
  /** An event of this name is there from an earlier run. */
  leftover?: string
  tools?: Record<string, unknown>[]
  /** `then-down`: ends it, and is out of reach afterwards. */
  revoke?: 'ok' | 'refuse' | 'ignored' | 'then-down'
  /** Overrides for what the server says about its sign-in. */
  metadata?: Record<string, unknown>
  /** The sign-in service the server names, when not itself. */
  issuer?: string
}

const reads = { readOnlyHint: true, destructiveHint: false }
const writes = { readOnlyHint: false, destructiveHint: false }
export const tool = (name: string, annotations?: unknown): Record<string, unknown> => ({
  name,
  description: `What ${name} does`,
  inputSchema: { type: 'object' },
  ...(annotations ? { annotations } : {})
})
export const TOOLS = [
  tool('list_calendars', reads),
  tool('list_events', reads),
  tool('create_event', writes),
  tool('delete_event', { readOnlyHint: false, destructiveHint: true })
]

interface Event {
  id: string
  summary: string
}

export interface StandIn {
  origin: string
  planted: Record<string, string>
  /** `METHOD /path` or `tool:<name>`, in the order received. */
  log: string[]
  forms: URLSearchParams[]
  /** The address the browser was sent to. */
  address: URL | null
  events: Event[]
  openBrowser: (url: string) => Promise<void>
  close: () => Promise<void>
}

export async function standIn(does: Behaviour = {}): Promise<StandIn> {
  const planted = {
    clientId: `${word('id')}.apps.googleusercontent.com`,
    secret: word('secret'),
    code: word('code'),
    access: word('access'),
    renewed: word('renewed'),
    refresh: word('refresh'),
    account: `${word('account')}@example.com`,
    calendar: word('calendar'),
    event: word('event')
  }
  const self: StandIn = {
    origin: '',
    planted,
    log: [],
    forms: [],
    address: null,
    events: [
      { id: 'mine1', summary: planted.event },
      ...(does.leftover ? [{ id: 'old1', summary: does.leftover }] : [])
    ],
    openBrowser,
    close: () => {
      server.closeAllConnections()
      return new Promise((done) => server.close(() => done()))
    }
  }
  let challenge = ''
  let revoked = false

  async function openBrowser(url: string): Promise<void> {
    self.address = new URL(url)
    const q = self.address.searchParams
    challenge = q.get('code_challenge') ?? ''
    const how = does.browser ?? 'answer'
    if (how === 'silent') return
    const back = new URL(q.get('redirect_uri')!)
    // A browser asks for this by itself; it is no answer.
    await fetch(new URL('/favicon.ico', back)).catch(() => {})
    if (how !== 'no-state') {
      back.searchParams.set('state', how === 'wrong-state' ? word('state') : q.get('state')!)
    }
    if (how !== 'no-issuer') {
      back.searchParams.set('iss', how === 'wrong-issuer' ? 'https://example.com' : self.origin)
    }
    if (how === 'deny') back.searchParams.set('error', 'access_denied')
    else back.searchParams.set('code', planted.code)
    // Not awaited: the page is read by nobody here.
    void fetch(back).catch(() => {})
  }

  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }

  function token(form: URLSearchParams, res: ServerResponse): void {
    const said = `for ${planted.account}: ${form.toString()}`
    const fail = (status: number, error: string): void =>
      json(res, status, { error, error_description: said })
    if (form.get('client_secret') !== planted.secret) return fail(401, 'invalid_client')
    const asked = self.address!.searchParams.get('scope')!
    const granted = does.granted ? does.granted(asked) : asked
    const answer = { token_type: 'Bearer', expires_in: 3599 }
    if (form.get('grant_type') === 'authorization_code') {
      if (does.exchange === 'bad-client') return fail(401, 'invalid_client')
      if (does.exchange === 'moved') {
        return void res.writeHead(307, { location: '/elsewhere' }).end()
      }
      if (does.exchange === 'down') return fail(503, 'invalid_grant')
      if (does.exchange === 'hang') return
      if (does.exchange === 'unreadable') {
        return void res.writeHead(200).end(`<p>${planted.access} ${planted.account}`)
      }
      // The library refuses this answer, because it names no kind of token.
      if (does.exchange === 'half') return json(res, 200, { access_token: planted.access })
      const proof = createHash('sha256').update(form.get('code_verifier')!).digest('base64url')
      if (form.get('code') !== planted.code || proof !== challenge)
        return fail(400, 'invalid_grant')
      return json(res, 200, {
        ...answer,
        access_token: planted.access,
        ...(granted === null ? {} : { scope: granted }),
        ...(does.refreshToken === false ? {} : { refresh_token: planted.refresh })
      })
    }
    if (revoked && does.revoke === 'then-down') return fail(503, 'invalid_grant')
    if (revoked || does.renew === 'ended') return fail(400, 'invalid_grant')
    if (does.renew === 'down') return fail(503, 'invalid_grant')
    const scope = does.renew === 'wider' ? `${asked} ${G}calendar.events` : asked
    json(res, 200, { ...answer, access_token: planted.renewed, scope })
  }

  function call(
    id: unknown,
    name: string,
    args: Record<string, unknown>,
    sent: string,
    res: ServerResponse
  ) {
    const protocolError = (code: number, text: string): void => {
      const message = `${text} (${planted.account}, ${sent})`
      json(res, 200, { jsonrpc: '2.0', id, error: { code, message } })
    }
    const result = (content: unknown): unknown => ({
      content: [{ type: 'text', text: JSON.stringify(content) }],
      structuredContent: content
    })
    const toolError = (text: string): unknown => ({
      content: [{ type: 'text', text: `${text} (${planted.account}, ${sent})` }],
      isError: true
    })
    const http = (status: number, text: string, headers = {}): null => {
      res
        .writeHead(status, { 'content-type': 'application/json', ...headers })
        .end(JSON.stringify({ error: { message: `${text} (${planted.account}, ${sent})` } }))
      return null
    }
    if (name === 'list_calendars' || name === 'list_events') {
      if (does.read === 'http403') return http(403, 'The caller does not have permission')
      if (does.read === 'tool-error') return toolError('Something broke')
      if (does.read === 'api-off') {
        return toolError(
          'PERMISSION_DENIED: Calendar API has not been used in project 1 or is disabled'
        )
      }
      if (name === 'list_calendars') {
        return result({ calendars: [{ id: planted.account, summary: planted.calendar }] })
      }
      // The first event is of this week, the others are where the trial writes.
      // Google leaves an empty list out of an answer altogether.
      const events = args.startTime ? self.events.slice(1) : self.events.slice(0, 1)
      return result({ summary: planted.calendar, ...(events.length ? { events } : {}) })
    }
    if (name === 'delete_event') {
      if (does.write?.startsWith('accept-')) return toolError('The caller does not have permission')
      self.events = self.events.filter((e) => e.id !== args.eventId)
      return result({})
    }
    const made = { id: word('made'), summary: String(args.summary) }
    switch (does.write ?? 'http403') {
      case 'accept-unlisted':
        return result(made)
      // Google documents both statuses for a token without the permission.
      case 'http401':
        return http(401, 'The caller does not have permission')
      // As Google writes them: the status word is the same for reasons that are not the permission.
      case 'bare401':
        return http(401, 'Request had invalid authentication credentials')
      case 'bare403':
        return void res.writeHead(403).end()
      // The library uses these two numbers for errors of its own.
      case 'protocol-refusal':
        return protocolError(-32001, 'The caller does not have permission')
      case 'protocol-error':
        return protocolError(-32000, 'Something broke')
      case 'status403':
        return http(403, 'Forbidden, PERMISSION_DENIED')
      case 'rate-limit':
        return http(403, 'Rate Limit Exceeded, PERMISSION_DENIED')
      case 'quota':
        return http(403, 'The caller does not have permission: quotaExceeded')
      case 'policy':
        return http(403, 'Request is prohibited by organization policy, PERMISSION_DENIED')
      case 'down':
        return http(503, 'The caller does not have permission')
      case 'hang':
        return null
      case 'http403':
        return http(403, 'The caller does not have permission')
      case 'scope-header':
        return http(403, 'no', { 'www-authenticate': 'Bearer error="insufficient_scope"' })
      case 'tool-error':
        return toolError('Request had insufficient authentication scopes.')
      case 'approval':
        return toolError('This action requires approval by the user')
      case 'bad-request':
        return toolError('INVALID_ARGUMENT: startTime')
      case 'write-then-down':
        self.events.push(made)
        return http(500, 'oops')
      case 'refuse-but-write':
        self.events.push(made)
        return http(403, 'The caller does not have permission')
      default:
        self.events.push(made)
        return result(made)
    }
  }

  const server = createServer(async (req: IncomingMessage, res) => {
    const { pathname } = new URL(req.url!, 'http://x')
    let body = ''
    for await (const part of req) body += part
    // Only for the command in a terminal of its own, which cannot call `openBrowser`.
    if (pathname === '/open') {
      await openBrowser(new URL(req.url!, 'http://x').searchParams.get('address')!)
      return json(res, 200, {})
    }
    self.log.push(`${req.method} ${pathname}`)
    if (pathname === '/.well-known/oauth-protected-resource/mcp/v1') {
      return json(res, 200, {
        resource: `${self.origin}/mcp/v1`,
        authorization_servers: [does.issuer ?? self.origin],
        // Writing included, as Google's own server does.
        scopes_supported: [`${G}calendar`, `${G}calendar.events`, `${G}calendar.events.readonly`]
      })
    }
    if (pathname === '/.well-known/oauth-authorization-server') {
      return json(res, 200, {
        issuer: self.origin,
        authorization_endpoint: `${self.origin}/authorize`,
        token_endpoint: `${self.origin}/token`,
        revocation_endpoint: `${self.origin}/revoke`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post'],
        authorization_response_iss_parameter_supported: true,
        ...does.metadata
      })
    }
    if (pathname === '/token' || pathname === '/revoke') {
      const form = new URLSearchParams(body)
      self.forms.push(form)
      if (pathname === '/token') return token(form, res)
      if (does.revoke === 'refuse') {
        return json(res, 400, { error: 'invalid_token', error_description: body })
      }
      revoked = does.revoke !== 'ignored'
      return json(res, 200, {})
    }
    if (pathname !== '/mcp/v1' || req.method !== 'POST') return json(res, 404, {})

    const message = JSON.parse(body)
    if (message.id === undefined) return void res.writeHead(202).end()
    const answer = (result: unknown): void =>
      json(res, 200, { jsonrpc: '2.0', id: message.id, result })
    if (message.method === 'initialize') {
      return answer({
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: planted.account, version: '1' }
      })
    }
    // As Google: the list needs no sign-in.
    if (message.method === 'tools/list') return answer({ tools: does.tools ?? TOOLS })
    const { name, arguments: args } = message.params
    self.log.push(`tool:${name}`)
    const sent = String(req.headers.authorization)
    if (sent !== `Bearer ${planted.access}` && sent !== `Bearer ${planted.renewed}`) {
      return json(res, 401, { error: { message: `invalid token ${sent}` } })
    }
    const result = call(message.id, name, args ?? {}, sent, res)
    if (result) answer(result)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  self.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return self
}
