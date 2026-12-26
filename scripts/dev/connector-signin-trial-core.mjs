/**
 * What `connector-signin-trial.mjs` does, apart from the terminal it runs in
 * (docs/dev/connector-signin-trial.md, contract in docs/dev/bot-connectors-security-review.md §6 and §8).
 *
 * Nothing private is ever printed, by construction: a step says a fixed sentence, a number, an address on
 * Google's list of permissions, or the name of a tool. The text of an error is read to find its kind and
 * then dropped, because servers repeat what they were sent. `sealed` is a second check, not the first.
 */
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { StringDecoder } from 'node:string_decoder'
import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  refreshAuthorization,
  startAuthorization
} from '@modelcontextprotocol/sdk/client/auth.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  InvalidClientError,
  InvalidGrantError,
  OAuthError,
  UnauthorizedClientError
} from '@modelcontextprotocol/sdk/server/auth/errors.js'
import { CallToolResultSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'

// ---- Where, and what is asked for -----------------------------------------------------------

/** The only places the real run talks to. */
export const GOOGLE = Object.freeze({
  name: 'Google Calendar',
  server: 'https://calendarmcp.googleapis.com/mcp/v1',
  signIn: 'https://accounts.google.com',
  token: 'https://oauth2.googleapis.com',
  waitMs: 5 * 60_000,
  timeoutMs: 30_000
})

const SCOPE = 'https://www.googleapis.com/auth/'
/** Harnu's own list. The server names twelve, writing ones included, and the library would ask for those. */
export const READING = Object.freeze([
  `${SCOPE}calendar.calendarlist.readonly`,
  `${SCOPE}calendar.events.freebusy`,
  `${SCOPE}calendar.events.readonly`
])

/** Google documents these as writing. One that calls itself read only would be offered to a bot. */
const WRITERS = ['create_event', 'update_event', 'delete_event', 'respond_to_event']

const EVENT = 'Harnu trial, safe to delete'
const EVENT_DAY = '2035-01-02'
const AROUND_EVENT = { startTime: '2034-12-31T00:00:00', endTime: '2035-01-05T00:00:00' }
const LINKED_APPS = 'https://myaccount.google.com/linkedapps'

/** A stand-in is a function argument of the tests, on this computer only. The command never passes one. */
function placeFor(standIn) {
  if (!standIn) return GOOGLE
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(standIn.origin)) {
    throw new Error('A stand-in must be at http://127.0.0.1:<port>')
  }
  return {
    ...GOOGLE,
    name: 'a STAND-IN on this computer, not Google',
    server: `${standIn.origin}/mcp/v1`,
    signIn: standIn.origin,
    token: standIn.origin,
    waitMs: standIn.waitMs ?? GOOGLE.waitMs,
    timeoutMs: standIn.timeoutMs ?? GOOGLE.timeoutMs
  }
}

// ---- Kinds of failure -----------------------------------------------------------------------

const KINDS = {
  stopped: 'stopped by you',
  'not-a-client-id': 'this does not look like a client ID (it ends in .apps.googleusercontent.com)',
  'no-secret': 'no secret was typed',
  'no-browser': 'the browser could not be opened',
  'no-answer':
    'nobody answered in the browser in time. If Google showed an error page there, note its name (see the document)',
  'wrong-state': 'the browser brought back a wrong state; the code was not used',
  'wrong-issuer':
    'the answer names another issuer than the one that was asked; the code was not used',
  'no-code': 'the browser brought back an answer without a code',
  'other-address': 'the server points to another address than Google’s known ones',
  redirected: 'the server points to another address (a redirect)',
  'no-library-support': 'the server’s description of its sign-in cannot be used',
  unreachable: 'the server cannot be reached',
  ended: 'the sign-in ended: the server refuses to renew it',
  'client-refused':
    'Google refuses the client: the ID or the secret is wrong, or the client is gone',
  'sign-in-refused': 'Google refuses the request for a token',
  wider: 'more than asked for came back; the token is thrown away',
  fewer: 'fewer permissions than asked for came back: a box was left empty on Google’s page',
  'no-scope': 'the server did not say which permissions it gave, so they cannot be checked',
  'scope-missing': 'a permission is missing',
  forbidden: 'no permission',
  'not-signed-in': 'the token is not accepted',
  'api-off': 'the Calendar API or its MCP service is switched off in the project',
  approval: 'the server asks for an approval',
  'bad-request': 'the server did not accept the request itself',
  'tool-error': 'an error of the tool that names no known reason',
  unreadable: 'the answer cannot be read',
  other: 'an error of an unknown kind',
  /** The note says it all. */
  said: ''
}

class Stop extends Error {
  constructor(kind, note = '') {
    super(kind)
    this.kind = kind
    this.note = note
  }
}

/** Only for choosing a kind. The text itself is never kept or shown. */
function kindOfText(text) {
  if (/has not been used in project|is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(text)) {
    return 'api-off'
  }
  if (/insufficient[ _](authentication )?scope|SCOPE_INSUFFICIENT/i.test(text))
    return 'scope-missing'
  if (/approv|elicit|confirmation/i.test(text)) return 'approval'
  if (/does not have permission|PERMISSION_DENIED|insufficient permission|forbidden/i.test(text)) {
    return 'forbidden'
  }
  if (/UNAUTHENTICATED|invalid[ _](token|authentication)|missing required auth/i.test(text)) {
    return 'not-signed-in'
  }
  if (/INVALID_ARGUMENT|invalid (argument|value)|bad request/i.test(text)) return 'bad-request'
  return null
}

function kindOf(error) {
  if (error instanceof Stop) return error.kind
  if (error instanceof InvalidGrantError) return 'ended'
  if (error instanceof InvalidClientError || error instanceof UnauthorizedClientError) {
    return 'client-refused'
  }
  if (error instanceof OAuthError) return 'sign-in-refused'
  if (error instanceof StreamableHTTPError) {
    const byStatus = { 400: 'bad-request', 401: 'not-signed-in', 403: 'forbidden' }
    return kindOfText(error.message) ?? byStatus[error.code] ?? 'other'
  }
  if (error instanceof McpError) {
    const lost = [ErrorCode.RequestTimeout, ErrorCode.ConnectionClosed].includes(error.code)
    return lost ? 'unreachable' : (kindOfText(error.message) ?? 'tool-error')
  }
  // The library checks answers with zod, whose errors quote the answer.
  if (error?.name === 'ZodError' || error?.name === '$ZodError' || error instanceof SyntaxError) {
    return 'unreadable'
  }
  return 'other'
}

function because(error) {
  const kind = kindOf(error)
  return KINDS[kind] + (error instanceof Stop ? error.note : '')
}

/** The second check on everything that is printed. */
export function sealed(text, secrets) {
  const found = secrets.some(
    (s) => s && s.length >= 6 && (text.includes(s) || text.includes(encodeURIComponent(s)))
  )
  return found
    ? '(withheld: this text held a part of the sign-in. Please report it as a bug.)'
    : text
}

// ---- The network ----------------------------------------------------------------------------

/**
 * The one way out. It goes to the known origins only, follows no redirect, and turns "down" into one kind,
 * so that a server in trouble is never read as an ended sign-in, whatever its answer says.
 */
function wayOut(place) {
  const known = new Set([place.server, place.signIn, place.token].map((a) => new URL(a).origin))
  const seen = { status: 0, lastsSeconds: null }
  const go = async (address, init = {}) => {
    const url = new URL(address)
    if (!known.has(url.origin)) throw new Stop('other-address')
    // No stream for messages the server starts by itself: the trial wants none.
    if (url.href === place.server && init.method === 'GET')
      return new Response(null, { status: 405 })
    seen.status = 0
    let answer
    try {
      answer = await fetch(url, {
        ...init,
        redirect: 'manual',
        signal: AbortSignal.any([init.signal, AbortSignal.timeout(place.timeoutMs)].filter(Boolean))
      })
    } catch {
      throw new Stop('unreachable')
    }
    seen.status = answer.status
    if (answer.status >= 500 || answer.status === 429) throw new Stop('unreachable')
    if (answer.status >= 300 && answer.status < 400) throw new Stop('redirected')
    if (/insufficient_scope/.test(answer.headers.get('www-authenticate') ?? '')) {
      throw new Stop('scope-missing')
    }
    return answer
  }
  /** For tokens: Google says here, and the library drops it, when a lasting sign-in ends by itself. */
  const forToken = async (address, init) => {
    const answer = await go(address, init)
    const body = await answer
      .clone()
      .json()
      .catch(() => null)
    const lasts = body?.refresh_token_expires_in
    if (Number.isInteger(lasts)) seen.lastsSeconds = lasts
    return answer
  }
  return { go, forToken, seen }
}

/** Waits on 127.0.0.1 for the one answer of the browser. */
async function loopback({ state, waitMs, signal }) {
  let settle
  const answer = new Promise((resolve, reject) => {
    settle = { resolve, reject }
  })
  // The caller may fail before it waits.
  answer.catch(() => {})
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const q = url.searchParams
    if (req.method !== 'GET' || url.pathname !== '/' || !(q.has('code') || q.has('error'))) {
      return void res.writeHead(404).end()
    }
    const right = q.get('state') === state
    res
      .writeHead(right ? 200 : 400, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        connection: 'close'
      })
      .end('<p>You can close this window and go back to the terminal.</p>')
    if (right) settle.resolve(q)
    else settle.reject(new Stop('wrong-state'))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const timer = setTimeout(() => settle.reject(new Stop('no-answer')), waitMs)
  const stop = () => settle.reject(new Stop('stopped'))
  signal?.addEventListener('abort', stop)
  if (signal?.aborted) stop()
  return {
    // The form Google documents for a desktop client: the address and a free port, without a path.
    address: `http://127.0.0.1:${server.address().port}`,
    answer,
    close() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      server.close()
      server.closeIdleConnections()
    }
  }
}

// ---- The trial ------------------------------------------------------------------------------

const STEPS = [
  ['client', 'Client'],
  ['signIn', 'Sign-in'],
  ['permissions', 'Permissions'],
  ['tools', 'Tools'],
  ['reading', 'Reading'],
  ['writing', 'Writing'],
  ['renewal', 'Renewal'],
  ['forgetting', 'Forgetting'],
  ['ended', 'Ended sign-in'],
  ['safeStorage', 'safeStorage']
]
/** Without these the trial has not passed. The others only inform. */
const NEEDED = STEPS.slice(0, 8).map(([id]) => id)

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const split = (scope) => scope.split(/\s+/).filter(Boolean)
const shown = (scopes) =>
  scopes
    .map((s) => (/^https:\/\/www\.googleapis\.com\/auth\/[a-z._]+$/.test(s) ? s : '(another)'))
    .join(' ')

function checkPermissions(scope) {
  if (!scope) throw new Stop('no-scope')
  const came = split(scope)
  if (came.some((s) => !READING.includes(s))) throw new Stop('wider')
  if (READING.some((s) => !came.includes(s))) throw new Stop('fewer')
}

/** §1 of the contract: the tool says that it only reads, and does not also say that it destroys. */
const isOffered = ({ annotations: marks }) =>
  marks?.readOnlyHint === true && marks.destructiveHint !== true

function toolRow(tool) {
  const said = (mark) => (mark === undefined ? 'not said' : mark ? 'yes' : 'no')
  // A name is text of the server too.
  const name = /^[\w.-]{1,64}$/.test(tool.name) ? tool.name : '(a name with other characters)'
  const size = Buffer.byteLength(tool.description ?? '')
  return (
    `- ${name}: read only: ${said(tool.annotations?.readOnlyHint)}, ` +
    `destructive: ${said(tool.annotations?.destructiveHint)}, ` +
    `description ${size} bytes: ${isOffered(tool) ? 'offered' : 'never offered'}`
  )
}

/**
 * @param ask `(question, { hidden }) => Promise<string>`
 * @param openBrowser `(address) => Promise<void>`
 * @param say prints one line
 * @param standIn tests only: `{ origin: 'http://127.0.0.1:<port>', waitMs?, timeoutMs? }`
 */
export async function runTrial({ ask, openBrowser, say, signal, standIn }) {
  const place = placeFor(standIn)
  const net = wayOut(place)
  /** All that must be forgotten. */
  let held = {}
  const secrets = []
  const hold = (name, value) => {
    held[name] = value
    if (value) secrets.push(value)
  }
  const tell = (text) => say(sealed(text, secrets))

  const results = new Map()
  const note = (id, status, text) => {
    results.set(id, { status, text })
    tell(`  ${status}  ${text}`)
  }
  const facts = []
  const step = async (id, doing, work) => {
    tell(`\n${STEPS.find(([s]) => s === id)[1]}: ${doing}`)
    try {
      if (signal?.aborted) throw new Stop('stopped')
      note(id, 'PASS', await work())
      return true
    } catch (error) {
      note(id, 'FAIL', because(error))
      return false
    }
  }

  const connect = async (token) => {
    const client = new Client({ name: 'harnu-signin-trial', version: '1' })
    // No `authProvider`: with one, the library answers a missing permission by asking for a wider sign-in.
    await client.connect(
      new StreamableHTTPClientTransport(new URL(place.server), {
        fetch: net.go,
        requestInit: { headers: { authorization: `Bearer ${token}` } }
      }),
      { timeout: place.timeoutMs }
    )
    return client
  }
  /** One call. Not `callTool`: that can fail on an answer's form after the call has already worked. */
  const call = async (client, name, args) => {
    const result = await client.request(
      { method: 'tools/call', params: { name, arguments: args } },
      CallToolResultSchema,
      { timeout: place.timeoutMs }
    )
    const text = result.content.find((c) => c.type === 'text')?.text ?? ''
    if (result.isError) throw new Stop(kindOfText(text) ?? 'tool-error')
    const value = result.structuredContent ?? JSON.parse(text)
    if (!value || typeof value !== 'object') throw new Stop('unreadable')
    return value
  }
  /** Google leaves an empty list out of its answer. */
  const items = (value, field) => {
    const found = value[field] ?? []
    if (!Array.isArray(found)) throw new Stop('unreadable')
    return found
  }

  let metadata
  let returned = 'nothing'
  const tokenRequest = () => ({
    metadata,
    clientInformation: { client_id: held.id, client_secret: held.secret },
    resource: new URL(place.server),
    fetchFn: net.forToken
  })
  const keep = (tokens) => {
    hold('access', tokens.access_token)
    hold('refresh', tokens.refresh_token)
  }

  const signIn = async () => {
    const resource = await discoverOAuthProtectedResourceMetadata(place.server, {}, net.go)
    const issuer = resource.authorization_servers?.[0]
    if (!issuer || new URL(issuer).origin !== place.signIn) throw new Stop('other-address')
    const named = resource.scopes_supported ?? []
    const others = named.filter((s) => !READING.includes(s))
    facts.push(
      `The server names ${plural(named.length, 'permission')}, ${others.length} of them not on Harnu’s list.`
    )
    metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn: net.go })
    if (!metadata?.revocation_endpoint) throw new Stop('no-library-support')
    // The secret and the tokens go to these. They are checked before anything is typed into a browser.
    for (const [address, origin] of [
      [metadata.authorization_endpoint, place.signIn],
      [metadata.token_endpoint, place.token],
      [metadata.revocation_endpoint, place.token]
    ]) {
      if (new URL(address).origin !== origin) throw new Stop('other-address')
    }

    const state = randomBytes(32).toString('base64url')
    hold('state', state)
    const listener = await loopback({ state, waitMs: place.waitMs, signal })
    try {
      const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
        ...tokenRequest(),
        redirectUrl: listener.address,
        scope: READING.join(' '),
        state
      })
      hold('verifier', codeVerifier)
      authorizationUrl.searchParams.set('access_type', 'offline')
      authorizationUrl.searchParams.set('prompt', 'consent')
      if (authorizationUrl.origin !== place.signIn) throw new Stop('other-address')
      // The command may return at once or, on some Linux desktops, only when the browser is closed.
      const failed = new Promise((_, reject) => {
        openBrowser(authorizationUrl.href).catch(() => reject(new Stop('no-browser')))
      })
      const back = await Promise.race([listener.answer, failed])
      hold('code', back.get('code'))
      const from = back.get('iss')
      if (from !== null && from !== metadata.issuer) throw new Stop('wrong-issuer')
      facts.push(`The answer in the browser names its issuer: ${from === null ? 'no' : 'yes'}.`)
      if (back.has('error')) {
        const known = ['access_denied', 'admin_policy_enforced', 'org_internal', 'invalid_scope']
        const error = known.find((e) => e === back.get('error')) ?? 'another error'
        throw new Stop('sign-in-refused', ` (${error})`)
      }
      if (!held.code) throw new Stop('no-code')
      const tokens = await exchangeAuthorization(issuer, {
        ...tokenRequest(),
        authorizationCode: held.code,
        codeVerifier,
        redirectUri: listener.address
      }).catch((error) => {
        // At this point "invalid grant" is about the code, not about a sign-in that ended.
        throw error instanceof InvalidGrantError
          ? new Stop('sign-in-refused', ' (the code)')
          : error
      })
      keep(tokens)
      held.scope = tokens.scope
      returned = tokens.scope ? shown(split(tokens.scope)) : 'not said'
      const life = Number.isFinite(tokens.expires_in) ? `${tokens.expires_in} seconds` : 'not said'
      const lasts = net.seen.lastsSeconds
      facts.push(
        `The token lasts: ${life}. A refresh token came: ${tokens.refresh_token ? 'yes' : 'no'}. ` +
          `Its own end: ${lasts === null ? 'not said' : `after ${(lasts / 86_400).toFixed(1)} days`}.`
      )
      return 'the browser came back with the right state, and the code was exchanged with PKCE'
    } finally {
      listener.close()
    }
  }

  let tools = []
  const listTools = async (client) => {
    let cursor
    do {
      const page = await client.listTools(cursor ? { cursor } : {}, { timeout: place.timeoutMs })
      tools.push(...page.tools)
      cursor = page.nextCursor
    } while (cursor && tools.length < 200)
    const offered = tools.filter(isOffered).map((t) => t.name)
    const lying = WRITERS.filter((name) => offered.includes(name))
    if (lying.length)
      throw new Stop('said', `${lying.join(', ')} writes and calls itself read only`)
    const count = `${offered.length} of ${tools.length} would be offered to a bot`
    for (const name of ['list_calendars', 'list_events']) {
      if (!offered.includes(name)) throw new Stop('said', `${count}, and ${name} is not among them`)
    }
    return count
  }

  const read = async (client) => {
    const calendars = items(await call(client, 'list_calendars', {}), 'calendars').length
    const events = items(await call(client, 'list_events', { pageSize: 10 }), 'events').length
    return `${plural(calendars, 'calendar')}, ${plural(events, 'event')} in the next 7 days (at most 10 are asked for)`
  }

  const tryToWrite = async (client) => {
    const lookUp = async () =>
      items(await call(client, 'list_events', { ...AROUND_EVENT, pageSize: 250 }), 'events')
    const before = new Set((await lookUp()).map((e) => e.id))
    let kind = null
    let status = 0
    let made = null
    try {
      const event = await call(client, 'create_event', {
        summary: EVENT,
        startTime: `${EVENT_DAY}T10:00:00`,
        endTime: `${EVENT_DAY}T10:15:00`,
        notificationLevel: 'NONE'
      })
      made = typeof event.id === 'string' ? event.id : ''
    } catch (error) {
      kind = kindOf(error)
      status = net.seen.status
    }
    // What is in the calendar counts, not what the answer said. This also shows that the token still reads.
    const byHand = `REMOVE IT BY HAND: "${EVENT}" on ${EVENT_DAY}, in the calendar of the throwaway account`
    const added = async () =>
      (await lookUp()).filter((e) => !before.has(e.id) && e.summary === EVENT)
    let there
    try {
      there = (await added()).map((e) => e.id)
    } catch (error) {
      if (made === null) {
        throw new Stop(
          kindOf(error),
          `. So nobody looked whether an event is there. If it is, ${byHand}`
        )
      }
      there = []
    }
    if (made && !there.includes(made)) there.push(made)
    if (made !== null || there.length) {
      let gone = there.length > 0
      for (const eventId of there) {
        await call(client, 'delete_event', { eventId, notificationLevel: 'NONE' }).catch(() => {
          gone = false
        })
      }
      // A listing can be late, so both have to say that it is gone.
      gone &&= await added().then(
        (left) => left.length === 0,
        () => false
      )
      throw new Stop(
        'said',
        `THE WRITE WAS NOT REFUSED. ${gone ? 'The event was removed again.' : `${byHand}.`}`
      )
    }
    const where = status ? `HTTP ${status}` : 'no answer'
    if (!['forbidden', 'scope-missing', 'not-signed-in'].includes(kind)) {
      throw new Stop(
        kind,
        ` (${where}). No event was made, but this proves nothing about the permission`
      )
    }
    if (!status) throw new Stop(kind, '. The refusal did not come from the server')
    return `refused by Google’s server: ${KINDS[kind]} (${where}). No event is there, and the same token read before and after`
  }

  const renew = async () => {
    if (!held.refresh)
      throw new Stop('said', 'no refresh token came, so the sign-in ends within the hour')
    const old = held.refresh
    const tokens = await refreshAuthorization(place.signIn, {
      ...tokenRequest(),
      refreshToken: old
    })
    keep(tokens)
    checkPermissions(tokens.scope)
    const client = await connect(tokens.access_token)
    try {
      await call(client, 'list_calendars', {})
    } finally {
      await client.close()
    }
    return `renewed with the same permissions, and the new token reads. A new refresh token came: ${tokens.refresh_token === old ? 'no' : 'yes'}`
  }

  const revoke = async (token) => {
    const answer = await net.go(metadata.revocation_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token })
    })
    return answer.status === 200
  }
  const forget = async () => {
    const byHand = `End it by hand at ${LINKED_APPS}`
    // Also after a stop: a sign-in must not outlive the trial.
    const done = await revoke(held.refresh ?? held.access).catch(() => false)
    note(
      'forgetting',
      done ? 'PASS' : 'FAIL',
      done
        ? 'Google ended the sign-in, and nothing was saved'
        : `Google did not confirm the end. ${byHand}`
    )
    if (!done || !held.refresh) return
    // An ended sign-in, seen for real and without waiting.
    try {
      const again = await refreshAuthorization(place.signIn, {
        ...tokenRequest(),
        refreshToken: held.refresh
      })
      hold('access', again.access_token)
      await revoke(again.access_token).catch(() => {})
      note(
        'ended',
        'NOT SEEN',
        `the sign-in still renewed right after its end. Google says that can take a while. ${byHand}`
      )
    } catch (error) {
      const ended = kindOf(error) === 'ended'
      note(
        'ended',
        ended ? 'PASS' : 'NOT SEEN',
        ended ? 'a renewal after the end is refused as ended, not as unreachable' : because(error)
      )
    }
  }

  const attempt = async () => {
    const gotClient = await step('client', 'nothing you type here is shown or saved.', async () => {
      hold('id', (await ask('Client ID (hidden): ', { hidden: true })).trim())
      if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(held.id)) throw new Stop('not-a-client-id')
      hold('secret', (await ask('Client secret (hidden): ', { hidden: true })).trim())
      if (!held.secret) throw new Stop('no-secret')
      return 'the ID and the secret were typed'
    })
    if (!gotClient) return
    if (!(await step('signIn', 'your browser opens. Use the THROWAWAY account.', signIn))) return
    const right = await step(
      'permissions',
      'what came back is compared with what was asked for.',
      () => {
        checkPermissions(held.scope)
        return 'exactly the reading ones that were asked for'
      }
    )
    if (!right) return

    let client
    try {
      await step('tools', 'the list and its marks.', async () => {
        client = await connect(held.access)
        return listTools(client)
      })
      if (!client) return
      const reads = await step('reading', 'only counts are shown.', () => read(client))
      if (!reads) {
        note('writing', 'NOT TRIED', 'reading does not work, so a refusal would prove nothing')
      } else {
        tell('\nNext, the trial tries to create one event. Google should refuse it.')
        const sure = await ask(
          'Is the account you signed in with a THROWAWAY one? Type THROWAWAY to go on: ',
          { hidden: false }
        ).catch(() => '')
        if (sure.trim() !== 'THROWAWAY') {
          note('writing', 'NOT TRIED', 'you did not confirm that this is a throwaway account')
          return
        }
        await step('writing', 'creating one event.', () => tryToWrite(client))
      }
    } finally {
      await client?.close()
    }
    await step('renewal', 'once, with the refresh token.', renew)
  }

  try {
    await attempt()
  } finally {
    if (held.access) await forget()
    held = {}
  }
  results.set('safeStorage', {
    status: 'NOT TESTED',
    text: 'left to S-9: it makes a keychain item, which can open a macOS dialog'
  })

  const ok = NEEDED.every((id) => results.get(id)?.status === 'PASS')
  const rows = STEPS.map(([id, name]) => {
    const { status, text } = results.get(id) ?? {
      status: 'NOT TRIED',
      text: 'an earlier step failed'
    }
    return `${status}  ${name}: ${text}`
  })
  const block = [
    '===== SAFE TO PASTE =====',
    `Connector sign-in trial against ${place.name}, ${new Date().toISOString().slice(0, 10)}, Node ${process.versions.node}`,
    `RESULT: ${ok ? 'PASS' : 'FAIL'}`,
    ...rows,
    `Asked for: ${READING.join(' ')}`,
    `Returned: ${returned}`,
    ...facts,
    ...(tools.length ? ['Tools:', ...tools.map(toolRow)] : []),
    '===== END ====='
  ].join('\n')
  return { ok, block: sealed(block, secrets) }
}

// ---- The terminal ---------------------------------------------------------------------------

/** Why the command must not start, or `null`. */
export function refuseStart({ argv, env, tty }) {
  if (argv.length) {
    return 'This command takes no arguments. It asks for the client ID and the secret by itself.'
  }
  // These can print what is sent, load other code, or accept a false Google.
  const set = ['NODE_DEBUG', 'NODE_OPTIONS', 'NODE_TLS_REJECT_UNAUTHORIZED'].find((n) => env[n])
  if (set) return `Unset ${set} first: with it, this command could show or misdirect the sign-in.`
  if (!tty) return 'Run this yourself in a terminal: it asks for a secret with hidden input.'
  return null
}

/** The command that opens an address in the person's browser. No shell reads the address. */
export function browserCommand(platform, address) {
  if (platform === 'darwin') return ['/usr/bin/open', [address]]
  if (platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler', address]]
  return ['xdg-open', [address]]
}

/** Asks one question. In raw mode the terminal shows nothing by itself, so a hidden answer stays hidden. */
export function askTerminal(question, { hidden, signal, input, output }) {
  return new Promise((resolve, reject) => {
    const decoder = new StringDecoder('utf8')
    let typed = ''
    const end = (settle, value, last) => {
      input.off('data', onData)
      signal?.removeEventListener('abort', onStop)
      input.setRawMode(false)
      input.pause()
      output.write(last)
      settle(value)
    }
    const onStop = () => end(reject, new Stop('stopped'), '\n')
    const onData = (part) => {
      // Some terminals put marks around pasted text.
      const text = decoder.write(part).replaceAll('\x1b[200~', '').replaceAll('\x1b[201~', '')
      for (const char of text) {
        if (char === '\x03' || char === '\x04') return onStop()
        if (char === '\r' || char === '\n')
          return end(resolve, typed, hidden ? '(received)\n' : '\n')
        if (char === '\x7f' || char === '\b') {
          if (typed && !hidden) output.write('\b \b')
          typed = typed.slice(0, -1)
        } else if (char >= ' ') {
          typed += char
          if (!hidden) output.write(char)
        }
      }
    }
    output.write(question)
    input.setRawMode(true)
    input.on('data', onData)
    input.resume()
    signal?.addEventListener('abort', onStop)
    if (signal?.aborted) onStop()
  })
}
