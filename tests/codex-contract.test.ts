import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CODEX_BEHAVIOUR_PINS,
  CODEX_DECLARED_CLIENT_REQUESTS,
  CODEX_DECLARED_EXPERIMENTAL_REQUESTS,
  CODEX_DECLARED_FLAGS,
  CODEX_DECLARED_NOTIFICATIONS,
  CODEX_DECLARED_SERVER_REQUESTS
} from '../src/main/providers/codex/contract/contract'
import {
  buildCodexSurface,
  methodsFromSchema,
  missingCodexDeclared,
  type CodexSurface
} from '../src/main/providers/codex/contract/surface'
import snapshot from '../src/main/providers/codex/contract/surface.json'

const FIXTURES = join(__dirname, 'fixtures/codex/0.180.0')
const text = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8')
const schema = (name: string): unknown => JSON.parse(text(`schema/${name}`))

const built = (): CodexSurface =>
  buildCodexSurface({
    version: '0.180.0',
    topHelp: text('help.txt'),
    subcommandHelp: {
      'app-server': text('help-app-server.txt'),
      exec: text('help-exec.txt'),
      resume: text('help-resume.txt')
    },
    schema: {
      clientRequests: schema('ClientRequest.json'),
      serverRequests: schema('ServerRequest.json'),
      notifications: schema('ServerNotification.json')
    }
  })

describe('Codex CLI contract', () => {
  it('surface.json is what the 0.180.0 fixtures build', () => {
    expect(built()).toEqual(snapshot)
  })

  it('reads commands and options out of the clap help pages', () => {
    const s = built()
    expect(s.commands['']).toContain('app-server')
    expect(s.commands['']).toContain('resume')
    expect(s.commands['']).not.toContain('help')
    expect(s.commands['app-server']).toContain('generate-json-schema')
    for (const flag of ['--remote', '--config', '-c', '--listen', '--version']) {
      expect(s.options).toContain(flag)
    }
    // A wrapped description line that starts with a flag is not an option.
    expect(s.options.every((o) => /^--?[A-Za-z][\w-]*$/.test(o))).toBe(true)
  })

  it('the schema lists hold every method, sorted and unique', () => {
    const { protocol } = built()
    // 0.174.0 had 110, 10 and 87 (the plan's counts, read 2026-12-21).
    expect(protocol.clientRequests).toHaveLength(111)
    expect(protocol.serverRequests).toHaveLength(10)
    expect(protocol.notifications).toHaveLength(88)
    for (const list of Object.values(protocol)) {
      expect(list).toEqual([...new Set(list)].sort())
    }
  })

  it('every declared item is in the snapshot', () => {
    expect(missingCodexDeclared(snapshot)).toEqual([])
  })

  it.each([
    ['clientRequests', 'thread/start', 'client-request', []],
    [
      'serverRequests',
      'item/commandExecution/requestApproval',
      'server-request',
      ['answersApprovals']
    ],
    ['notifications', 'serverRequest/resolved', 'notification', ['answersApprovals']]
  ] as const)(
    'removing a declared method breaks the contract: %s %s',
    (list, name, kind, gates) => {
      const surface = structuredClone(snapshot) as CodexSurface
      surface.protocol[list] = surface.protocol[list].filter((m) => m !== name)
      const missing = missingCodexDeclared(surface)
      expect(missing).toHaveLength(1)
      expect(missing[0]).toMatchObject({ kind, name, gates })
      expect(missing[0].usedBy).toBeTruthy()
    }
  )

  it('a protocol list that was never read is not a list of removals', () => {
    const helpOnly = buildCodexSurface({
      version: '0.180.0',
      topHelp: text('help.txt'),
      subcommandHelp: {
        'app-server': text('help-app-server.txt'),
        exec: text('help-exec.txt'),
        resume: text('help-resume.txt')
      }
    })
    expect(missingCodexDeclared(helpOnly)).toEqual([])
  })

  it('methodsFromSchema refuses a branch without a method enum', () => {
    expect(() => methodsFromSchema({ oneOf: [{ properties: {} }] }, 'ClientRequest.json')).toThrow(
      'ClientRequest.json: oneOf[0] names no method'
    )
    expect(() => methodsFromSchema({}, 'ClientRequest.json')).toThrow(
      'ClientRequest.json: names no method'
    )
  })

  it.each(['ThreadStartParams', 'ThreadResumeParams', 'ThreadForkParams'])(
    '%s of the stable protocol takes the operator as the reviewer (stp-10)',
    (name) => {
      const { definitions } = JSON.parse(text('schema/ClientRequest.json')) as {
        definitions: Record<string, { properties?: object; enum?: string[]; oneOf?: object[] }>
      }
      expect(definitions[name].properties).toHaveProperty('approvalsReviewer')
      expect(JSON.stringify(definitions.ApprovalsReviewer)).toContain('"user"')
    }
  )

  it('the pins carry their evidence', () => {
    expect(CODEX_BEHAVIOUR_PINS.map((p) => p.id)).toEqual([
      'experimental-adds-only',
      'left-out-access-shows',
      'more-access-keeps-sandbox',
      'workspace-folder-in-every-root',
      'thread-name-resume',
      'first-answer-wins',
      'late-answer-silent',
      'ws-over-unix',
      'effort-in-config',
      'prompt-after-dashes',
      'posture-survives-attach',
      'operator-is-asked',
      'reviewer-set-later',
      'turn-keeps-reviewer',
      'open-threads-listed',
      'status-told-to-all',
      'id-tells-when',
      'read-only-set-later',
      'delete-one-thread',
      'quiet-until-resumed',
      'total-after-resume',
      'running-turn-listed',
      'subagent-thread-id',
      'new-thread-source',
      'opened-thread-snapshot',
      'empty-thread-needs-name',
      'pending-request-sent-again',
      'list-needs-a-turn',
      'fork-leaves-source',
      'instructions-beside-codex',
      'own-instructions-replaced',
      'start-trusts-the-folder',
      'new-in-the-terminal-saves-no-trust',
      'trust-shows-in-a-start',
      'trust-shows-in-the-settings',
      'one-writer',
      'exec-event-stream',
      'exec-rules-and-reviewer',
      'hook-trust-by-place-and-entry',
      'hook-matcher-takes-patches',
      'patch-headers',
      'hook-exit-2-denies',
      'hook-failure-blocks',
      'no-hook-for-typed-input',
      'message-beside-draft',
      'client-id-listed',
      'marker-loads',
      'remote-terminal-options',
      'thread-keeps-its-choices',
      'blank-thread-forgets',
      'workspace-write-forgotten',
      'profile-wins-over-sandbox',
      'turns-of-a-closed-thread',
      'config-write-is-not-exact',
      'config-read-user-layer',
      'auto-wins',
      'sandbox-table-forgets',
      'folders-stay-with-a-thread',
      'reviewer-reads-a-project',
      'review-says-it-failed',
      'profile-narrowed-per-thread',
      'sandbox-drops-a-read-list',
      'deny-holds-outside-the-sandbox',
      'fork-taken-back'
    ])
    // Every one was seen on the tested version, not only on the spike's.
    for (const pin of CODEX_BEHAVIOUR_PINS) {
      expect(pin.evidence).toMatch(/(T545-F([5689]|10)|T545-stp-11|BUG-37|BUG-55), on 0\.180\.0/)
    }
  })

  it('Harnu passes no setting on the server’s command line, so none is declared (T545 F5)', () => {
    const flags = CODEX_DECLARED_FLAGS.map((f) => f.flag)
    expect(flags).toEqual([
      '--remote',
      '--listen',
      '--version',
      // The terminal's (T545 F8).
      '--no-alt-screen',
      // A headless run (T545 F9).
      '--json',
      '--ephemeral',
      '--sandbox',
      '--ignore-rules',
      '--approvals-reviewer',
      '--skip-git-repo-check',
      '--model',
      '--effort'
    ])
  })

  it('every method the adapter names is declared', () => {
    const dir = join(__dirname, '../src/main/providers/codex')
    const code = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && f !== 'rpc-client.ts') // its list is of what it drops
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .join('\n')
    const named = [...code.matchAll(/'((?:config|thread|turn|item|serverRequest)\/[A-Za-z/]+)'/g)]
    const declared = [
      ...CODEX_DECLARED_CLIENT_REQUESTS,
      ...CODEX_DECLARED_EXPERIMENTAL_REQUESTS,
      ...CODEX_DECLARED_SERVER_REQUESTS,
      ...CODEX_DECLARED_NOTIFICATIONS
    ].map((m) => m.method)
    expect([...new Set(named.map((m) => m[1]))].filter((m) => !declared.includes(m))).toEqual([])
  })
})
