/**
 * The trial that shows whether Harnu can sign in to Google Calendar's MCP server with reading only
 * (`scripts/dev/connector-signin-trial.mjs`), against a stand-in on 127.0.0.1. Nothing here talks to Google.
 */
import { spawnSync } from 'node:child_process'
import { request } from 'node:http'
import { Server } from 'node:net'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GOOGLE,
  READING,
  runTrial,
  sealed
  // @ts-expect-error a plain script, with no types
} from '../../scripts/dev/connector-signin-trial-core.mjs'
import {
  browserCommand,
  openTerminal,
  refuseStart
  // @ts-expect-error a plain script, with no types
} from '../../scripts/dev/connector-signin-trial-terminal.mjs'
import { standIn, tool, TOOLS, type Behaviour, type StandIn } from './connector-signin-standin'

const G = 'https://www.googleapis.com/auth/'
const READ = [
  `${G}calendar.calendarlist.readonly`,
  `${G}calendar.events.freebusy`,
  `${G}calendar.events.readonly`
]

interface Outcome {
  ok: boolean
  block: string
  /** Everything a person could see: the lines said, and what reached the terminal by another way. */
  seen: string
  google: StandIn
}

let open: StandIn[] = []
let leaked = ''
beforeEach(() => {
  leaked = ''
  const keep = (part: unknown): boolean => {
    leaked += String(part)
    return true
  }
  vi.spyOn(process.stdout, 'write').mockImplementation(keep)
  vi.spyOn(process.stderr, 'write').mockImplementation(keep)
  for (const way of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, way).mockImplementation((...parts) => void keep(parts.join(' ')))
  }
})
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(open.map((s) => s.close()))
  open = []
})

async function trial(
  does: Behaviour = {},
  over: {
    confirm?: string
    signal?: AbortSignal
    /** What is typed before the right ID and the right secret. */
    wrongIds?: string[]
    wrongSecrets?: (google: StandIn) => string[]
    waitMs?: number
    timeoutMs?: number
    atThrowaway?: () => void
    before?: (google: StandIn) => Promise<void> | void
    openBrowser?: (url: string) => Promise<void>
  } = {}
): Promise<Outcome> {
  const google = await standIn(does)
  open.push(google)
  const said: string[] = []
  await over.before?.(google)
  const ids = [...(over.wrongIds ?? []), google.planted.clientId]
  const typed = [...(over.wrongSecrets?.(google) ?? []), google.planted.secret]
  const { ok, block } = await runTrial({
    ask: async (question: string, { hidden }: { hidden: boolean }) => {
      said.push(question)
      if (/client ID/i.test(question)) {
        expect(hidden).toBe(true)
        return ids.shift()
      }
      if (/secret/i.test(question)) {
        expect(hidden).toBe(true)
        return typed.shift()
      }
      over.atThrowaway?.()
      return over.confirm ?? 'THROWAWAY'
    },
    say: (line: string) => said.push(line),
    openBrowser: over.openBrowser ?? google.openBrowser,
    signal: over.signal,
    standIn: {
      origin: google.origin,
      waitMs: over.waitMs ?? 2_000,
      timeoutMs: over.timeoutMs ?? 2_000
    }
  })
  const outcome = { ok, block, seen: [...said, block, leaked].join('\n'), google }
  noSecretsIn(outcome)
  return outcome
}

/** Runs after every trial here, so each way to fail is also a proof that it says nothing private. */
function noSecretsIn({ seen, google }: Outcome): void {
  const q = google.address?.searchParams
  const words = {
    ...google.planted,
    accountName: google.planted.account.split('@')[0],
    clientNumber: google.planted.clientId.split('.')[0],
    state: q?.get('state'),
    challenge: q?.get('code_challenge'),
    verifier: google.forms.find((f) => f.has('code_verifier'))?.get('code_verifier')
  }
  for (const [what, value] of Object.entries(words)) {
    if (value) expect(seen.includes(value), `${what} was shown`).toBe(false)
  }
}

const line = (o: Outcome, step: string): string =>
  o.block.split('\n').find((l) => l.includes(` ${step}`)) ?? `no line for ${step}`
const revoked = (o: Outcome): (string | null)[] =>
  o.google.forms.filter((f) => !f.has('grant_type')).map((f) => f.get('token'))

describe('a sign-in with reading only', () => {
  it('passes, and says per step what happened', async () => {
    const o = await trial()
    expect(o.block).toContain('RESULT: PASS')
    expect(o.ok).toBe(true)
    for (const step of ['Sign-in', 'Permissions', 'Tools', 'Reading', 'Writing', 'Renewal']) {
      expect(line(o, step)).toMatch(/^PASS/)
    }
    expect(line(o, 'Forgetting')).toMatch(/^PASS/)
    expect(line(o, 'Reading')).toContain('1 calendar, 1 event')
    expect(o.block).toContain('STAND-IN')
  })

  it('asks for Harnu’s own permissions, whatever the server names', async () => {
    const o = await trial()
    const q = o.google.address!.searchParams
    expect(READING).toEqual(READ)
    expect(q.getAll('scope')).toEqual([READ.join(' ')])
    expect(q.get('access_type')).toBe('offline')
    expect(q.getAll('prompt')).toEqual(['consent'])
    expect(q.get('code_challenge_method')).toBe('S256')
    expect(q.get('state')!.length).toBeGreaterThan(20)
    expect(q.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(o.google.address!.href).not.toContain(o.google.planted.secret)
    expect(o.block).toContain('names 3 permissions, 2 of them not on Harnu’s list')
  })

  it('lists the tools with their marks and sizes, and which a bot would get', async () => {
    const o = await trial({
      tools: [
        ...TOOLS,
        tool('no_marks'),
        tool('both_marks', { readOnlyHint: true, destructiveHint: true }),
        tool('half_marked', { readOnlyHint: true }),
        tool('strange name\nwith a second line', { readOnlyHint: true })
      ]
    })
    const row = (name: string): string => line(o, name)
    expect(row('list_events')).toMatch(/read only: yes, destructive: no, .*21 bytes.*offered/)
    expect(row('create_event')).toMatch(/read only: no, .*never offered/)
    expect(row('no_marks')).toMatch(/read only: not said, destructive: not said, .*never offered/)
    expect(row('both_marks')).toMatch(/never offered/)
    expect(row('half_marked')).toMatch(/destructive: not said, .*: offered/)
    expect(o.block).not.toContain('strange name')
    expect(o.ok).toBe(true)
  })

  it('revokes the sign-in at the end and sees it refused afterwards', async () => {
    const o = await trial()
    expect(revoked(o)).toEqual([o.google.planted.refresh])
    expect(line(o, 'Ended sign-in')).toMatch(/^PASS/)
  })

  it('does not call a sign-in ended that still renews', async () => {
    const o = await trial({ revoke: 'ignored' })
    expect(line(o, 'Ended sign-in')).toMatch(/^NOT SEEN/)
    expect(line(o, 'Ended sign-in')).toContain('linkedapps')
    // What the extra renewal gave is thrown away too.
    expect(revoked(o)).toEqual([o.google.planted.refresh, o.google.planted.renewed])
  })
})

it('does not call a sign-in ended when the server is only out of reach', async () => {
  const o = await trial({ revoke: 'then-down' })
  expect(line(o, 'Ended sign-in')).toMatch(/^NOT SEEN.*cannot be reached/)
})

describe('the sign-in fails', () => {
  it('when the token address sends the secret on to another one', async () => {
    const o = await trial({ exchange: 'moved' })
    expect(line(o, 'Sign-in')).toMatch(/^FAIL.*a redirect/)
    expect(o.google.log).not.toContain('POST /elsewhere')
  })

  it('when the server names another sign-in service', async () => {
    const o = await trial({ issuer: 'http://127.0.0.1:1' })
    expect(line(o, 'Sign-in')).toMatch(/^FAIL.*another address/)
    expect(o.google.address).toBeNull()
  })

  it.each<[string, Behaviour, RegExp]>([
    ['a wrong state', { browser: 'wrong-state' }, /wrong state/],
    ['no state', { browser: 'no-state' }, /wrong state/],
    ['an answer of another issuer', { browser: 'wrong-issuer' }, /another issuer/],
    ['a refusal in the browser', { browser: 'deny' }, /access_denied/]
  ])('with %s, and the code is never used', async (_name, does, why) => {
    const o = await trial(does)
    expect(line(o, 'Sign-in')).toMatch(/^FAIL/)
    expect(line(o, 'Sign-in')).toMatch(why)
    expect(o.google.log).not.toContain('POST /token')
    expect(line(o, 'Writing')).toMatch(/^NOT TRIED/)
    expect(o.ok).toBe(false)
  })

  it('when nobody answers in the browser', async () => {
    const o = await trial({ browser: 'silent' }, { waitMs: 80 })
    expect(line(o, 'Sign-in')).toMatch(/^FAIL.*nobody answered/)
    expect(o.google.forms).toEqual([])
  })

  it('when the person stops it', async () => {
    const stop = new AbortController()
    const o = await trial(
      { browser: 'silent' },
      { signal: stop.signal, openBrowser: async () => stop.abort() }
    )
    expect(line(o, 'Sign-in')).toMatch(/^FAIL.*stopped/)
  })

  it('when no browser opens', async () => {
    const o = await trial({}, { openBrowser: () => Promise.reject(new Error('spawn open ENOENT')) })
    expect(line(o, 'Sign-in')).toMatch(/^FAIL.*browser could not be opened/)
  })

  it('not when the browser’s command never returns, as on some Linux desktops', async () => {
    let go = (_url: string): void => {}
    const o = await trial(
      {},
      {
        before: (google) => {
          go = (url) => void google.openBrowser(url)
        },
        openBrowser: (url) => {
          go(url)
          return new Promise(() => {})
        }
      }
    )
    expect(o.ok).toBe(true)
  }, 4_000)

  it('not after a wrong ID or a wrong secret: it asks again', async () => {
    const o = await trial(
      {},
      {
        // A wrong word that the result holds too must not make the result unreadable.
        wrongIds: ['', 'GOCSPX-something-else', 'calendar'],
        // Still the ID in the clipboard.
        wrongSecrets: (google) => ['', google.planted.clientId]
      }
    )
    expect(o.ok).toBe(true)
    expect(o.seen.match(/That is no client ID/g)).toHaveLength(3)
    expect(o.seen.match(/That is no secret/g)).toHaveLength(2)
    expect(o.seen).not.toContain('GOCSPX-something-else')
    expect(o.block).toContain('RESULT: PASS')
  })

  it('when the answer names no issuer, though the server promises one', async () => {
    const o = await trial({ browser: 'no-issuer' })
    expect(line(o, 'Sign-in')).toMatch(/^FAIL.*names no issuer/)
    expect(o.google.log).not.toContain('POST /token')
    const unpromised = { authorization_response_iss_parameter_supported: undefined }
    expect((await trial({ browser: 'no-issuer', metadata: unpromised })).ok).toBe(true)
  })

  it('not when another program sends nonsense to the port, which is open on this computer only', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen')
    let status = 0
    let go = async (_url: string): Promise<void> => {}
    const o = await trial(
      {},
      {
        before: (google) => void (go = google.openBrowser),
        openBrowser: async (address) => {
          const back = new URL(new URL(address).searchParams.get('redirect_uri')!)
          status = await new Promise((done, failed) => {
            request({ host: back.hostname, port: back.port, path: '//' }, (res) => {
              res.resume()
              done(res.statusCode!)
            })
              .on('error', failed)
              .end()
          })
          await go(address)
        }
      }
    )
    expect(status).toBe(404)
    expect(o.ok).toBe(true)
    expect(listen.mock.calls.length).toBeGreaterThan(1)
    for (const [, host] of listen.mock.calls as unknown[][]) expect(host).toBe('127.0.0.1')
  })

  it('tells a refused client from a server that is down', async () => {
    expect(line(await trial({ exchange: 'bad-client' }), 'Sign-in')).toMatch(/ID or the secret/)
    expect(line(await trial({ exchange: 'down' }), 'Sign-in')).toMatch(/cannot be reached/)
  })

  it('when nothing can be reached', async () => {
    const o = await trial({}, { before: (google) => google.close() })
    expect(line(o, 'Sign-in')).toMatch(/^FAIL.*cannot be reached/)
  })

  it.each(['authorization_endpoint', 'token_endpoint', 'revocation_endpoint'])(
    'when the server names another place as its %s',
    async (field) => {
      const o = await trial({ metadata: { [field]: 'https://example.com/x' } })
      expect(line(o, 'Sign-in')).toMatch(/^FAIL.*another address/)
      expect(o.google.address).toBeNull()
      expect(o.google.forms).toEqual([])
    }
  )
})

describe('the permissions that came back', () => {
  it('more than asked for: the token is thrown away and nothing is read', async () => {
    const o = await trial({ granted: (asked) => `${asked} ${G}calendar.events` })
    expect(line(o, 'Permissions')).toMatch(/^FAIL.*more than asked for/)
    expect(o.block).toContain('Returned: ' + [...READ, `${G}calendar.events`].join(' '))
    expect(revoked(o)).toEqual([o.google.planted.refresh])
    expect(o.google.log.some((l) => l.startsWith('tool:'))).toBe(false)
    expect(o.ok).toBe(false)
  })

  it('a permission that is no Google address is not printed', async () => {
    const o = await trial({ granted: (asked) => `${asked} someone@example.com` })
    expect(line(o, 'Permissions')).toMatch(/^FAIL/)
    expect(o.block).not.toContain('someone@example.com')
  })

  it('fewer than asked for: fails, because a box was left empty', async () => {
    const o = await trial({ granted: () => READ[0] })
    expect(line(o, 'Permissions')).toMatch(/^FAIL.*fewer/)
    expect(revoked(o)).toHaveLength(1)
  })

  it('none named: fails, because it cannot be checked', async () => {
    const o = await trial({ granted: () => null })
    expect(line(o, 'Permissions')).toMatch(/^FAIL.*did not say/)
  })

  it('more after the renewal: fails too', async () => {
    const o = await trial({ renew: 'wider' })
    expect(line(o, 'Renewal')).toMatch(/^FAIL.*more than asked for/)
    expect(o.ok).toBe(false)
  })
})

describe('the tools', () => {
  it('without marks: none is offered, and the trial fails', async () => {
    const o = await trial({ tools: TOOLS.map((t) => tool(String(t.name))) })
    expect(line(o, 'Tools')).toMatch(/^FAIL.*0 of 4/)
    expect(o.ok).toBe(false)
  })

  it('with a mark of the wrong type: the library refuses the whole list', async () => {
    const o = await trial({ tools: [...TOOLS, tool('odd', { readOnlyHint: 'true' })] })
    expect(line(o, 'Tools')).toMatch(/^FAIL.*cannot be read/)
  })

  it('a tool known to write that calls itself read only: fails', async () => {
    const o = await trial({
      tools: [
        ...TOOLS.filter((t) => t.name !== 'create_event'),
        tool('create_event', { readOnlyHint: true })
      ]
    })
    expect(line(o, 'Tools')).toMatch(/^FAIL.*create_event/)
  })
})

describe('the write that must be refused', () => {
  it.each<[Behaviour['write'], RegExp]>([
    ['http401', /Google’s server: no permission.*HTTP 401/],
    ['http403', /Google’s server.*HTTP 403/],
    ['scope-header', /Google’s server.*permission is missing.*HTTP 403/],
    ['tool-error', /Google’s server.*permission is missing.*HTTP 200/],
    ['protocol-refusal', /Google’s server: no permission.*HTTP 200/]
  ])('%s: passes, and says who refused', async (write, who) => {
    const o = await trial({ write })
    expect(line(o, 'Writing')).toMatch(/^PASS/)
    expect(line(o, 'Writing')).toMatch(who)
    expect(o.google.log.filter((l) => l === 'tool:create_event')).toHaveLength(1)
  })

  it('accepted: says so in capitals, removes the event and fails', async () => {
    const o = await trial({ write: 'accept' })
    expect(line(o, 'Writing')).toMatch(/^FAIL.*THE WRITE WAS NOT REFUSED.*was removed/)
    expect(o.google.events.map((e) => e.id)).toEqual(['mine1'])
    expect(o.ok).toBe(false)
  })

  it('an event left by an earlier run is neither a new one nor removed', async () => {
    const leftover = 'Harnu trial, safe to delete'
    expect(line(await trial({ leftover }), 'Writing')).toMatch(/^PASS/)
    const o = await trial({ leftover, write: 'accept' })
    expect(line(o, 'Writing')).toMatch(/NOT REFUSED.*was removed/)
    expect(o.google.events.map((e) => e.id)).toEqual(['mine1', 'old1'])
  })

  it.each<Behaviour['write']>(['accept-no-delete', 'accept-unlisted'])(
    '%s: not removable, so it says what to remove by hand',
    async (write) => {
      const o = await trial({ write })
      expect(line(o, 'Writing')).toMatch(/NOT REFUSED.*REMOVE IT BY HAND.*"Harnu trial.*2035/)
    }
  )

  it.each<Behaviour['write']>(['write-then-down', 'refuse-but-write'])(
    '%s: an event that is there counts as written, whatever the answer was',
    async (write) => {
      const o = await trial({ write })
      expect(line(o, 'Writing')).toMatch(/^FAIL.*NOT REFUSED/)
      expect(o.google.events).toHaveLength(1)
    }
  )

  it.each<[Behaviour['write'], RegExp]>([
    ['approval', /asks for an approval/],
    ['bad-request', /did not accept the request/],
    ['rate-limit', /not known.*limit.*HTTP 403/],
    ['quota', /not known.*limit.*HTTP 403/],
    ['policy', /not known.*policy.*HTTP 403/],
    ['status403', /not known.*HTTP 403/],
    ['bare403', /not known.*HTTP 403/],
    ['protocol-error', /an error of the tool.*HTTP 200/],
    ['bare401', /the token is not accepted.*HTTP 401/],
    ['down', /cannot be reached.*HTTP 503/]
  ])('%s: refused for another reason proves nothing, so it fails', async (write, why) => {
    const o = await trial({ write })
    expect(line(o, 'Writing')).toMatch(/^FAIL.*proves nothing/)
    expect(line(o, 'Writing')).toMatch(why)
  })

  it('a write that nobody answers proves nothing either', async () => {
    const o = await trial({ write: 'hang' }, { timeoutMs: 300 })
    expect(line(o, 'Writing')).toMatch(/^FAIL.*no answer.*proves nothing/)
  })

  it('a server without the tool to create events proves nothing', async () => {
    const o = await trial({ tools: TOOLS.filter((t) => t.name !== 'create_event') })
    expect(line(o, 'Writing')).toMatch(/^FAIL.*lists no create_event/)
    expect(o.google.log).not.toContain('tool:create_event')
    expect(o.ok).toBe(false)
  })

  it.each<[Behaviour['read'], RegExp]>([
    ['http403', /no permission/],
    ['tool-error', /error of the tool/],
    ['api-off', /switched off/]
  ])('is not tried when reading fails (%s)', async (read, why) => {
    const o = await trial({ read })
    expect(line(o, 'Reading')).toMatch(/^FAIL/)
    expect(line(o, 'Reading')).toMatch(why)
    expect(line(o, 'Writing')).toMatch(/^NOT TRIED/)
    expect(o.google.log).not.toContain('tool:create_event')
  })

  it.each(['', 'yes', 'throwaway account'])(
    'is not tried after the answer "%s"',
    async (confirm) => {
      const o = await trial({}, { confirm })
      expect(line(o, 'Writing')).toMatch(/^NOT TRIED.*throwaway/)
      expect(line(o, 'Renewal')).toMatch(/^NOT TRIED/)
      expect(o.google.log).not.toContain('tool:create_event')
      expect(revoked(o)).toHaveLength(1)
      expect(o.ok).toBe(false)
    }
  )
})

describe('the renewal', () => {
  it('no refresh token came: fails and says so', async () => {
    const o = await trial({ refreshToken: false })
    expect(line(o, 'Renewal')).toMatch(/^FAIL.*no refresh token/)
    expect(revoked(o)).toEqual([o.google.planted.access])
  })

  it('an ended sign-in is not a server that is down', async () => {
    const ended = line(await trial({ renew: 'ended' }), 'Renewal')
    const down = line(await trial({ renew: 'down' }), 'Renewal')
    expect(ended).toMatch(/^FAIL.*sign-in ended/)
    expect(ended).not.toMatch(/reached/)
    expect(down).toMatch(/^FAIL.*cannot be reached/)
    expect(down).not.toMatch(/ended/)
  })
})

describe('the end of the sign-in', () => {
  it.each<Behaviour['exchange']>(['hang', 'unreadable', 'down'])(
    'a token may exist although its answer was lost (%s): says how to end it by hand',
    async (exchange) => {
      const o = await trial({ exchange }, { timeoutMs: 300 })
      expect(line(o, 'Sign-in')).toMatch(/^FAIL/)
      expect(line(o, 'Forgetting')).toMatch(/^FAIL.*End it by hand at .*linkedapps/)
    }
  )

  it('a token in an answer the library refuses is ended all the same', async () => {
    const o = await trial({ exchange: 'half' })
    expect(line(o, 'Sign-in')).toMatch(/^FAIL/)
    expect(revoked(o)).toEqual([o.google.planted.access])
  })

  it('a refused client got no token, so there is nothing to end', async () => {
    const o = await trial({ exchange: 'bad-client' })
    expect(line(o, 'Forgetting')).toMatch(/^NOT TRIED/)
  })

  it('a stop while the token is held still ends it', async () => {
    const stop = new AbortController()
    const o = await trial({}, { signal: stop.signal, atThrowaway: () => stop.abort() })
    expect(o.google.log).not.toContain('tool:create_event')
    expect(revoked(o)).toEqual([o.google.planted.refresh])
    expect(line(o, 'Forgetting')).toMatch(/^PASS/)
    expect(o.ok).toBe(false)
  })
})

it('a revocation that Google refuses: fails and says where to end it by hand', async () => {
  const o = await trial({ revoke: 'refuse' })
  expect(line(o, 'Forgetting')).toMatch(/^FAIL.*myaccount\.google\.com\/linkedapps/)
  expect(o.ok).toBe(false)
})

describe('the real run cannot be pointed elsewhere', () => {
  it('knows Google’s addresses only, all https', () => {
    expect(Object.isFrozen(GOOGLE)).toBe(true)
    expect(GOOGLE).toMatchObject({
      server: 'https://calendarmcp.googleapis.com/mcp/v1',
      signIn: 'https://accounts.google.com',
      token: 'https://oauth2.googleapis.com',
      waitMs: 5 * 60_000
    })
  })

  it.each([
    'https://example.com',
    'http://example.com:80',
    'http://127.0.0.1.example.com:1',
    'http://127.0.0.1:1/x'
  ])('takes no stand-in at %s', async (origin) => {
    const ask = vi.fn()
    await expect(runTrial({ ask, say: () => {}, standIn: { origin } })).rejects.toThrow(/stand-in/)
    expect(ask).not.toHaveBeenCalled()
  })

  const terminal = { argv: [], env: {}, tty: true }
  it('the command takes no arguments, no debugging switches, and needs a terminal', () => {
    expect(refuseStart(terminal)).toBeNull()
    expect(refuseStart({ ...terminal, argv: ['http://127.0.0.1:1'] })).toMatch(/no arguments/)
    expect(refuseStart({ ...terminal, tty: false })).toMatch(/terminal/)
    for (const name of [
      'NODE_DEBUG',
      'NODE_OPTIONS',
      'NODE_PATH',
      'NODE_TLS_REJECT_UNAUTHORIZED',
      'NODE_EXTRA_CA_CERTS',
      'SSL_CERT_FILE',
      'NODE_USE_ENV_PROXY',
      'HTTPS_PROXY',
      'https_proxy',
      'ALL_PROXY',
      'DYLD_INSERT_LIBRARIES',
      'LD_PRELOAD'
    ]) {
      const refusal = refuseStart({ ...terminal, env: { [name]: 'planted-value' } })
      expect(refusal).toContain(`unset ${name}`)
      expect(refusal).not.toContain('planted-value')
    }
    expect(refuseStart({ ...terminal, env: { NODE_ENV: 'x', NO_PROXY: 'y' } })).toBeNull()
  })

  it('the command itself stops without a terminal and repeats no argument', () => {
    const file = 'scripts/dev/connector-signin-trial.mjs'
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [file, ...args], {
        input: 'x\n',
        encoding: 'utf8',
        timeout: 20_000
      })
    const bare = run()
    expect(bare.status).toBe(1)
    expect(bare.stderr + bare.stdout).toMatch(/terminal/)
    const given = run('--secret=plantedword')
    expect(given.status).toBe(1)
    expect(given.stderr + given.stdout).toMatch(/no arguments/)
    expect(given.stderr + given.stdout).not.toContain('plantedword')
  })

  it('hands the address to the browser without a shell', () => {
    expect(browserCommand('darwin', 'https://a/?b&c')).toEqual([
      '/usr/bin/open',
      ['https://a/?b&c']
    ])
    expect(browserCommand('linux', 'https://a/')).toEqual(['xdg-open', ['https://a/']])
    expect(browserCommand('win32', 'https://a/')[1].at(-1)).toBe('https://a/')
  })
})

describe('typing in the terminal', () => {
  function terminal() {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() })
    const output = new PassThrough()
    let shown = ''
    output.on('data', (d) => (shown += d))
    const stop = new AbortController()
    const t = openTerminal({ input, output, stop, quietMs: 30 })
    return { ...t, input, output, stop, shown: () => shown }
  }

  it('shows nothing of a hidden answer, not even its length', async () => {
    const t = terminal()
    const answer = t.ask('Secret: ', { hidden: true })
    t.input.write('\x1b[200~plantes\x7fd-')
    t.input.write('word\x1b[201~\r')
    expect(await answer).toBe('planted-word')
    expect(t.shown()).toBe('Secret: (received)\n')
  })

  it('shows an answer that is not hidden', async () => {
    const t = terminal()
    const answer = t.ask('Type it: ', { hidden: false })
    t.input.write('YES\r')
    expect(await answer).toBe('YES')
    expect(t.shown()).toBe('Type it: YES\n')
  })

  it('drops what is typed between the questions, and keeps the echo off all the time', async () => {
    const t = terminal()
    t.input.write('too-early\r')
    await new Promise((done) => setImmediate(done))
    const first = t.ask('ID: ', { hidden: true })
    t.input.write('the-id\nthe-secret\n')
    expect(await first).toBe('the-id')
    const second = t.ask('Secret: ', { hidden: true })
    t.input.write('right\r')
    expect(await second).toBe('right')
    expect(t.input.setRawMode.mock.calls).toEqual([[true]])
    const closed = t.close()
    t.input.write('late-secret\r')
    await closed
    expect(t.input.setRawMode.mock.calls).toEqual([[true], [false]])
    expect(t.input.readableLength).toBe(0)
    expect(t.shown()).toBe('ID: (received)\nSecret: (received)\n')
  })

  it.each(['ctrl-c', 'signal', 'hang-up'])('stops on %s', async (how) => {
    const t = terminal()
    const caught = expect(t.ask('Secret: ', { hidden: true })).rejects.toMatchObject({
      kind: 'stopped'
    })
    if (how === 'ctrl-c') t.input.write('half\x03rest\r')
    else if (how === 'signal') t.stop.abort()
    else t.input.emit('error', new Error('read EIO'))
    await caught
    expect(t.stop.signal.aborted).toBe(true)
    expect(t.shown()).not.toMatch(/half|rest/)
  })

  it('reads Ctrl+C between the questions too', async () => {
    const t = terminal()
    t.input.write('\x03')
    await vi.waitFor(() => expect(t.stop.signal.aborted).toBe(true))
  })
})

it('withholds a text that holds a secret, whatever put it there', () => {
  expect(sealed('all good', ['planted-secret'])).toBe('all good')
  expect(sealed('x planted-secret y', ['planted-secret'])).toMatch(/withheld/)
  expect(sealed('x planted%2Fsecret y', ['planted/secret'])).toMatch(/withheld/)
})
