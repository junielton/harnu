import { describe, it, expect, afterEach } from 'vitest'
import { request } from 'node:http'
import {
  buildHookSettingsBlob,
  buildHookSettingsBlobJson,
  composeSettingsArgs,
  sessionStartRole,
  injectHookSettings,
  mergeInlineSettings,
  HOOK_TIMEOUT_S,
  NEEDS_YOU_NOTIFICATION_TYPES
} from '../src/main/hook-settings-blob'
import { startHookServer, type BridgeEvent } from '../src/main/hook-bridge'
import { trustFor } from '../src/main/companion/spawn-inject'

/**
 * T92 per-session hook injection blob (`hook-settings-blob.ts`). Two concerns:
 *  1. The blob is a well-formed Claude Code settings source pointing at the bridge.
 *  2. Injecting it into an argv NEVER clobbers a user-provided `--settings` (the
 *     three merge cases: none / file path / inline JSON).
 * Plus a live-bridge auth check: the blob's own URLs authenticate, and a tampered
 * token is rejected (listener auth — "reject without token").
 */

const PORT = 54321
const TOKEN = 'tok-abc'

describe('buildHookSettingsBlob', () => {
  const blob = buildHookSettingsBlob(PORT, TOKEN)

  it('sets preferredNotifChannel to notifications_disabled (Harnu owns notifications)', () => {
    expect(blob.preferredNotifChannel).toBe('notifications_disabled')
  })

  it('subscribes exactly the narrow state event set (no chatty/decision events)', () => {
    expect(Object.keys(blob.hooks).sort()).toEqual(
      [
        'Notification',
        'PostToolUse',
        'PreCompact',
        'SessionEnd',
        'SessionStart',
        'Stop',
        'StopFailure',
        'UserPromptSubmit'
      ].sort()
    )
    // never the high-frequency / decision-carrying events (those stay global-only)
    expect(blob.hooks.PreToolUse).toBeUndefined()
    expect(blob.hooks.PermissionRequest).toBeUndefined()
    // T5: the one PostToolUse is narrow — Bash only, read by the `gh pr create` fast path.
    expect(blob.hooks.PostToolUse).toHaveLength(1)
    expect(blob.hooks.PostToolUse[0].matcher).toBe('Bash')
    expect(blob.hooks.PostToolUse[0].hooks[0].url).toMatch(/\/PostToolUse\/pr_create$/)
  })

  it('T90: an operator session gets no run tool hooks; a run session gets them, observers only', () => {
    expect(blob.hooks.PostToolUseFailure).toBeUndefined()
    const run = buildHookSettingsBlob(PORT, TOKEN, { runTools: true })
    expect(run.hooks.PreToolUse).toEqual([
      { matcher: 'Bash', hooks: [expect.objectContaining({ type: 'http' })] }
    ])
    expect(String(run.hooks.PreToolUse[0].hooks[0].url)).toMatch(/\/PreToolUse\/run_tool$/)
    // The pr_create hook stays, and the run hook joins it.
    expect(run.hooks.PostToolUse.map((e) => e.matcher)).toEqual([
      'Bash',
      'Edit|Write|MultiEdit|NotebookEdit|Bash'
    ])
    expect(String(run.hooks.PostToolUse[1].hooks[0].url)).toMatch(/\/PostToolUse\/run_tool$/)
    expect(String(run.hooks.PostToolUseFailure[0].hooks[0].url)).toMatch(
      /\/PostToolUseFailure\/run_tool$/
    )
  })

  it('every observer handler is an http hook at the bridge URL with the 5s timeout', () => {
    const handlers = Object.values(blob.hooks)
      .flatMap((entries) => entries.flatMap((e) => e.hooks))
      .filter((h) => h.type === 'http')
    expect(handlers.length).toBeGreaterThan(0)
    for (const h of handlers) {
      expect(h.timeout).toBe(HOOK_TIMEOUT_S)
      expect(h.timeout).toBe(5)
      expect(String(h.url)).toMatch(
        new RegExp(`^http://127\\.0\\.0\\.1:${PORT}/hook/${TOKEN}/[A-Za-z]+/[A-Za-z_]+$`)
      )
    }
  })

  it('has three command handlers, all on SessionStart: boot, recap and the compaction summary', () => {
    const others = Object.entries(blob.hooks).flatMap(([event, entries]) =>
      entries.flatMap((e) =>
        e.hooks.filter((h) => h.type !== 'http').map((h) => ({ event, matcher: e.matcher, h }))
      )
    )
    expect(others.map((o) => [o.event, o.matcher, o.h.type, o.h.timeout])).toEqual([
      ['SessionStart', undefined, 'command', HOOK_TIMEOUT_S],
      ['SessionStart', 'startup|clear|compact', 'command', HOOK_TIMEOUT_S],
      ['SessionStart', 'compact', 'command', HOOK_TIMEOUT_S]
    ])
  })

  // The CLI skips `http` hooks on SessionStart, so the start is posted by `curl`.
  it('posts SessionStart through a command hook that carries who started the session', () => {
    const command = (role?: 'inject' | 'agent'): string =>
      String(buildHookSettingsBlob(PORT, TOKEN, { role }).hooks.SessionStart[0].hooks[0].command)
    const post = (tag: string): string =>
      `curl -s --noproxy 127.0.0.1 --max-time 4 -X POST --data-binary @- http://127.0.0.1:${PORT}/hook/${TOKEN}/SessionStart/${tag} || true`
    expect(command('inject')).toBe(post('inject'))
    expect(command('agent')).toBe(post('agent'))
    // Only a caller that says so injects.
    expect(command()).toBe(post('agent'))
  })

  it('posts PreCompact, so the handoff is written before a compaction without the global install', () => {
    expect(blob.hooks.PreCompact).toEqual([
      {
        hooks: [
          expect.objectContaining({
            type: 'http',
            url: `http://127.0.0.1:${PORT}/hook/${TOKEN}/PreCompact/_`
          })
        ]
      }
    ])
  })

  it('the summary hook posts the hook body to the mission route and can never fail a session', () => {
    const entry = blob.hooks.SessionStart.find((e) => e.matcher === 'compact')
    const command = String(entry?.hooks[0].command)
    expect(command).toBe(
      `curl -s --max-time 4 -X POST --data-binary @- http://127.0.0.1:${PORT}/mission/${TOKEN}/summary || true`
    )
    // `|| true`: Harnu down, a stale token or a slow bridge fails no session
    expect(command.endsWith(' || true')).toBe(true)
    // the boot hook's own SessionStart entry stays, before it, with no matcher
    expect(blob.hooks.SessionStart).toHaveLength(3)
    expect(blob.hooks.SessionStart[0].matcher).toBeUndefined()
  })

  it('routes each blocking notification type on its own matcher entry', () => {
    const matchers = blob.hooks.Notification.map((e) => e.matcher)
    for (const t of NEEDS_YOU_NOTIFICATION_TYPES) expect(matchers).toContain(t)
    // idle_prompt is still subscribed (so idle relaxes event-drivenly), just not "needs-you"
    expect(matchers).toContain('idle_prompt')
    // the URL tag matches the notification_type so the bridge recovers the matcher
    for (const entry of blob.hooks.Notification) {
      expect(String(entry.hooks[0].url)).toContain(`/Notification/${entry.matcher}`)
    }
  })

  it('buildHookSettingsBlobJson is compact, single-line, parseable', () => {
    const json = buildHookSettingsBlobJson(PORT, TOKEN)
    expect(json).not.toContain('\n')
    expect(JSON.parse(json)).toEqual(blob)
  })
})

describe('the SessionStart of a fork', () => {
  const SOURCE = '0b9e1d52-6f0a-4c43-9a1e-3f4d2c7a8b10'
  const command = (opts: { role?: 'inject' | 'agent'; forkOf?: string }): string =>
    String(buildHookSettingsBlob(PORT, TOKEN, opts).hooks.SessionStart[0].hooks[0].command)

  it('names the source on the inject route, and nothing that is not a session id', () => {
    expect(command({ role: 'inject', forkOf: SOURCE })).toContain(
      `/SessionStart/inject/${SOURCE} ||`
    )
    expect(command({ role: 'inject', forkOf: 'x; rm -rf ~' })).toContain('/SessionStart/inject ||')
    expect(command({ role: 'agent', forkOf: SOURCE })).toContain('/SessionStart/agent ||')
  })
})

describe('injectHookSettings (merge with a user --settings)', () => {
  const blobJson = buildHookSettingsBlobJson(PORT, TOKEN)
  const parseAfterFlag = (args: string[]): string[] => {
    // collect every --settings value (both forms)
    const vals: string[] = []
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--settings') vals.push(args[i + 1])
      else if (args[i].startsWith('--settings=')) vals.push(args[i].slice(11))
    }
    return vals
  }

  it('CASE none: no user --settings → appends our blob', () => {
    const out = injectHookSettings(['--resume', 'uuid', '--model', 'opus'], blobJson)
    expect(out).toEqual(['--resume', 'uuid', '--model', 'opus', '--settings', blobJson])
  })

  it('CASE file path: keeps the user path verbatim and does NOT add ours (no clobber)', () => {
    const out = injectHookSettings(
      ['--settings', '/home/u/settings.json', '--model', 'opus'],
      blobJson
    )
    const vals = parseAfterFlag(out)
    expect(vals).toEqual(['/home/u/settings.json']) // ours skipped — path never lost
    expect(out).toContain('--model') // other flags preserved
  })

  it('CASE inline JSON: deep-merges our hooks in, keeps the user hooks + keys', () => {
    const userInline = JSON.stringify({
      hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] },
      permissions: { allow: ['Bash'] }
    })
    const out = injectHookSettings(['--settings', userInline], blobJson)
    const vals = parseAfterFlag(out)
    expect(vals).toHaveLength(1) // composed into ONE --settings value
    const merged = JSON.parse(vals[0])
    // user's UserPromptSubmit entry preserved AND ours appended after it
    expect(merged.hooks.UserPromptSubmit).toHaveLength(2)
    expect(merged.hooks.UserPromptSubmit[0].hooks[0].command).toBe('echo hi')
    expect(merged.hooks.UserPromptSubmit[1].hooks[0].type).toBe('http')
    // our other events added
    expect(merged.hooks.Stop[0].hooks[0].type).toBe('http')
    // unrelated user key untouched; our notif channel filled in
    expect(merged.permissions).toEqual({ allow: ['Bash'] })
    expect(merged.preferredNotifChannel).toBe('notifications_disabled')
  })

  it('CASE inline JSON: never overrides a user-chosen preferredNotifChannel', () => {
    const userInline = JSON.stringify({ preferredNotifChannel: 'iterm2' })
    const merged = JSON.parse(
      parseAfterFlag(injectHookSettings(['--settings', userInline], blobJson))[0]
    )
    expect(merged.preferredNotifChannel).toBe('iterm2')
  })

  it('handles the --settings=<v> single-token form', () => {
    const out = injectHookSettings(['--settings=/etc/s.json'], blobJson)
    expect(parseAfterFlag(out)).toEqual(['/etc/s.json'])
  })

  it('more than one user --settings → keeps them all, skips ours (too ambiguous to merge)', () => {
    const out = injectHookSettings(['--settings', 'a.json', '--settings', 'b.json'], blobJson)
    expect(parseAfterFlag(out)).toEqual(['a.json', 'b.json'])
  })

  it('composeSettingsArgs: unparseable inline (starts with { but broken) → kept verbatim', () => {
    const broken = '{not json'
    expect(composeSettingsArgs(broken, blobJson)).toEqual(['--settings', broken])
  })

  it('mergeInlineSettings returns null for a non-object user value', () => {
    expect(mergeInlineSettings('[1,2,3]', blobJson)).toBeNull()
    expect(mergeInlineSettings('"a string"', blobJson)).toBeNull()
  })
})

describe('blob URLs authenticate against the live bridge (listener auth)', () => {
  let close: (() => Promise<void>) | null = null
  afterEach(async () => {
    if (close) await close()
    close = null
  })

  const post = (
    port: number,
    path: string,
    body: unknown
  ): Promise<{ status: number; text: string }> =>
    new Promise((resolve, reject) => {
      const data = JSON.stringify(body)
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path,
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }
        },
        (res) => {
          let text = ''
          res.on('data', (c) => (text += c))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
        }
      )
      req.on('error', reject)
      req.write(data)
      req.end()
    })

  it('a POST to a blob URL is accepted (200) and emits; a tampered token is rejected (403)', async () => {
    const events: BridgeEvent[] = []
    const started = await startHookServer((e) => events.push(e), TOKEN)
    close = started.close
    // Take one of the blob's own hook URLs (built for the real port + token).
    const blob = buildHookSettingsBlob(started.port, TOKEN)
    const url = new URL(String(blob.hooks.UserPromptSubmit[0].hooks[0].url))

    const ok = await post(started.port, url.pathname, { session_id: 'S1', cwd: '/x' })
    expect(ok.status).toBe(200)
    expect(ok.text).toBe('{}') // pure observer — never a decision
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ sessionId: 'S1', event: 'UserPromptSubmit' })

    // Same path, wrong token → rejected, nothing emitted.
    const badPath = url.pathname.replace(`/hook/${TOKEN}/`, '/hook/WRONG/')
    const bad = await post(started.port, badPath, { session_id: 'S2' })
    expect(bad.status).toBe(403)
    expect(events).toHaveLength(1)
  })
})

/** Memory chapter 6, A-S-1 (AC-1): who the session is decides what its start is given. */
describe('boot roles', () => {
  type Shape = Parameters<typeof trustFor>[0]
  const role = (
    shape: Shape,
    over: { scoped?: boolean; run?: boolean; origin?: 'yours' | 'spawned' | 'dispatched' } = {}
  ): string => sessionStartRole({ trust: trustFor(shape), scoped: false, run: false, ...over })

  const bridge: Array<() => Promise<void>> = []
  afterEach(async () => {
    for (const close of bridge.splice(0)) await close()
  })

  const post = (port: number, path: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method: 'POST' }, (res) => {
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () => resolve(text))
      })
      req.on('error', reject)
      req.end(JSON.stringify({ session_id: 'S1', cwd: '/x', source: 'startup' }))
    })

  it('every spawn shape gets its boot role', async () => {
    // Yours.
    expect(role({})).toBe('inject')
    expect(role({ spawnedBy: 'operator' })).toBe('inject')
    // `create_session`, and a card or manifest dispatch, step sessions included.
    expect(role({ agentControlled: true, spawnedBy: 'agent' })).toBe('brief')
    expect(role({ spawnedBy: 'agent' })).toBe('brief')
    expect(role({ agentControlled: true, spawnedBy: 'agent' }, { scoped: true })).toBe('brief')
    // Resumed by the operator: the stored origin still says who started it.
    expect(role({}, { origin: 'spawned' })).toBe('brief')
    expect(role({}, { origin: 'dispatched' })).toBe('brief')
    // A read-only companion, an automation run, and anything nobody named (a job).
    expect(role({ readOnly: true })).toBe('agent')
    expect(role({ agentControlled: true, spawnedBy: 'agent' }, { run: true })).toBe('agent')
    expect(role({}, { run: true })).toBe('agent')
    expect(sessionStartRole({ trust: 'job', scoped: false, run: false })).toBe('agent')

    // Both hooks carry the role.
    for (const tag of ['inject', 'brief', 'global', 'agent'] as const) {
      const [boot, recap] = buildHookSettingsBlob(PORT, TOKEN, { role: tag }).hooks.SessionStart
      expect(String(boot.hooks[0].command)).toContain(`/hook/${TOKEN}/SessionStart/${tag} `)
      expect(recap.matcher).toBe('startup|clear|compact')
      expect(String(recap.hooks[0].command)).toContain(`/hook/${TOKEN}/Recap/${tag} `)
    }

    // A tag the bridge does not know is given nothing.
    const started = await startHookServer(() => undefined, TOKEN, {
      sessionStart: async () => ({ context: 'CONTEXT', delivered: () => {} }),
      recap: async () => 'RECAP'
    })
    bridge.push(started.close)
    for (const tag of ['agent', '_', 'root', 'INJECT']) {
      expect(await post(started.port, `/hook/${TOKEN}/SessionStart/${tag}`)).toBe('{}')
      expect(await post(started.port, `/hook/${TOKEN}/Recap/${tag}`)).toBe('')
    }
    expect(await post(started.port, `/hook/${TOKEN}/SessionStart/brief`)).toContain('CONTEXT')
    expect(await post(started.port, `/hook/${TOKEN}/Recap/brief`)).toBe('RECAP')
  })

  it('names the session a spawn is for on every role, so a /clear can inherit its origin', () => {
    const SID = '0b9e1d52-6f0a-4c43-9a1e-3f4d2c7a8b10'
    const FORK = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'
    const command = (opts: Parameters<typeof buildHookSettingsBlob>[2]): string =>
      String(buildHookSettingsBlob(PORT, TOKEN, opts).hooks.SessionStart[0].hooks[0].command)
    expect(command({ role: 'brief', sid: SID })).toContain(`/SessionStart/brief/-/${SID} ||`)
    expect(command({ role: 'inject', forkOf: FORK, sid: SID })).toContain(
      `/SessionStart/inject/${FORK}/${SID} ||`
    )
    // It goes into a shell command: only a bare session uuid may.
    expect(command({ role: 'brief', sid: 'x; rm -rf ~' })).toContain('/SessionStart/brief ||')
  })
})
