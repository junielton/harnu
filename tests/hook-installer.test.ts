import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawn } from 'node:child_process'
import { createServer, type RequestListener } from 'node:http'
import { createServer as createTcpServer, type Socket } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildHookConfig,
  mergeHooks,
  stripOurHooks,
  hasOurHooks,
  SENTINEL,
  LEGACY_SENTINELS,
  installHooks,
  uninstallHooks,
  reconcileHooks
} from '../src/main/hook-installer'
import { readClaudeSettings } from '../src/main/claude-settings'
import { realTmpdir } from './helpers/tmp'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('buildHookConfig', () => {
  it('registers all observed events with sentinel-tagged http handlers', () => {
    const cfg = buildHookConfig(54231, 'tok')
    expect(Object.keys(cfg).sort()).toEqual(
      [
        'Notification',
        'PermissionRequest',
        'PreCompact',
        'PreToolUse',
        'SessionEnd',
        'SessionStart',
        'Stop',
        'StopFailure',
        'UserPromptSubmit'
      ].sort()
    )
    expect(cfg.Notification).toHaveLength(2)
    expect(cfg.Notification.map((e: any) => e.matcher).sort()).toEqual([
      'idle_prompt',
      'permission_prompt'
    ])
    const handler = cfg.Stop[0].hooks[0] as any
    expect(handler.type).toBe('http')
    expect(handler.url).toBe('http://127.0.0.1:54231/hook/tok/Stop/_')
    expect(handler[SENTINEL]).toBeDefined()
  })

  it('T5: no global PostToolUse — the pr_create hook rides only the spawn blob', () => {
    // A global PostToolUse/Bash entry would post every Bash call of every Claude Code session on
    // the machine to the bridge; a dispatched card always runs in a session Harnu spawned.
    expect(buildHookConfig(7, 'tok').PostToolUse).toBeUndefined()
  })

  it('T5: a global PostToolUse entry an earlier build installed is pruned on reinstall', () => {
    const old = {
      hooks: {
        PostToolUse: [
          {
            matcher: 'Bash',
            hooks: [{ type: 'http', url: 'http://127.0.0.1:7/hook/tok/PostToolUse/pr_create' }]
          }
        ]
      }
    }
    const next = reconcileHooks(old, { ourToken: 'tok', add: buildHookConfig(7, 'tok') }) as any
    expect(next.hooks.PostToolUse).toBeUndefined()
  })

  it('encodes the Notification type into the url path so the bridge can read it', () => {
    const cfg = buildHookConfig(7, 'tok')
    const perm = cfg.Notification.find((e: any) => e.matcher === 'permission_prompt') as any
    expect(perm.hooks[0].url).toBe('http://127.0.0.1:7/hook/tok/Notification/permission_prompt')
  })

  it('can emit command/curl handlers for the fallback transport', () => {
    const cfg = buildHookConfig(1234, 'tok', 'command')
    const handler = cfg.Stop[0].hooks[0] as any
    expect(handler.type).toBe('command')
    expect(handler.command).toContain('curl')
    expect(handler.command).toContain('http://127.0.0.1:1234/hook/tok/Stop/_')
    expect(handler[SENTINEL]).toBeDefined()
  })
})

describe('mergeHooks / stripOurHooks (non-destructive)', () => {
  const userSettings = (): Record<string, unknown> => ({
    model: 'opus',
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user' }] }]
    }
  })

  it("adds our hooks without touching the user's existing hooks", () => {
    const merged = mergeHooks(userSettings(), buildHookConfig(5, 't')) as any
    const userEntry = merged.hooks.PreToolUse.find((e: any) => e.matcher === 'Bash')
    expect(userEntry.hooks[0].command).toBe('echo user')
    expect(hasOurHooks(merged)).toBe(true)
    expect(merged.model).toBe('opus')
  })

  it('stripOurHooks removes exactly our sentinel entries and leaves user hooks', () => {
    const merged = mergeHooks(userSettings(), buildHookConfig(5, 't'))
    const stripped = stripOurHooks(merged) as any
    expect(hasOurHooks(stripped)).toBe(false)
    expect(stripped.hooks.PreToolUse.find((e: any) => e.matcher === 'Bash')).toBeTruthy()
    expect(stripped.model).toBe('opus')
  })

  it('re-merging replaces stale entries instead of duplicating (port change)', () => {
    const first = mergeHooks(userSettings(), buildHookConfig(1111, 't'))
    const second = mergeHooks(first, buildHookConfig(2222, 't')) as any
    expect(second.hooks.Stop).toHaveLength(1)
    expect(second.hooks.Stop[0].hooks[0].url).toContain(':2222/')
    expect(second.hooks.PreToolUse.filter((e: any) => e.matcher === 'Bash')).toHaveLength(1)
  })
})

describe('install / uninstall round-trip (temp settings.json)', () => {
  let dir: string
  let path: string
  beforeEach(() => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu-hooks-'))
    path = join(dir, 'settings.json')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('installs a PreCompact handler', async () => {
    // An install from before PreCompact was observed: Harnu's block without it, beside a
    // foreign PreCompact hook the user wrote.
    const foreign = { type: 'command', command: 'echo compacting' }
    const old = buildHookConfig(54000, 'tok') as any
    delete old.PreCompact
    const settings = mergeHooks({ hooks: { PreCompact: [{ hooks: [foreign] }] } }, old)
    writeFileSync(path, JSON.stringify(settings, null, 2) + '\n', 'utf8')

    await installHooks(54000, 'tok', { path })
    const out = (await readClaudeSettings(path)) as any

    const ours = out.hooks.PreCompact.flatMap((e: any) => e.hooks).filter((h: any) => h._harnu)
    expect(ours).toHaveLength(1)
    expect(ours[0].url).toBe('http://127.0.0.1:54000/hook/tok/PreCompact/_')
    const entry = out.hooks.PreCompact.find((e: any) => e.hooks.includes(ours[0]))
    expect(entry.matcher).toBeUndefined()
    expect(
      out.hooks.PreCompact.some((e: any) => e.hooks.some((h: any) => h.command === foreign.command))
    ).toBe(true)
    const all = Object.values(out.hooks).flatMap((entries: any) =>
      entries.flatMap((e: any) => e.hooks)
    ) as any[]
    const harnu = all.filter((h) => h._harnu)
    expect(new Set(harnu.map((h) => h.url ?? h.command)).size).toBe(harnu.length)
  })

  it('install then uninstall restores the user file (minus our hooks)', async () => {
    const original =
      JSON.stringify(
        { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } },
        null,
        2
      ) + '\n'
    writeFileSync(path, original, 'utf8')

    await installHooks(54000, 'tok', { path })
    const installed = await readClaudeSettings(path)
    expect(hasOurHooks(installed)).toBe(true)
    expect((installed.hooks as any).Stop).toHaveLength(2) // user's + ours

    await uninstallHooks({ path })
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(JSON.parse(original))
  })

  it('install into a missing file creates a well-formed settings.json', async () => {
    await installHooks(54000, 'tok', { path })
    expect(existsSync(path)).toBe(true)
    expect(hasOurHooks(await readClaudeSettings(path))).toBe(true)
  })

  it('readClaudeSettings returns {} for a missing or invalid file', async () => {
    expect(await readClaudeSettings(join(dir, 'nope.json'))).toEqual({})
    writeFileSync(path, '{ not json', 'utf8')
    expect(await readClaudeSettings(path)).toEqual({})
  })
})

describe('Harnu sentinel + legacy (_capy / _om2tab) migration', () => {
  let dir: string
  let path: string
  beforeEach(() => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu-hooks-'))
    path = join(dir, 'settings.json')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const userHook = { type: 'command', command: 'echo user' }
  /** A handler as the OLD build wrote it: legacy sentinel, a (dead) peer port, a different token. */
  const legacyHandler = (
    sentinel: string,
    event: string,
    tag: string
  ): Record<string, unknown> => ({
    type: 'http',
    url: `http://127.0.0.1:41111/hook/old-token/${event}/${tag}`,
    timeout: 5,
    [sentinel]: 'v1'
  })

  it('writes the _harnu sentinel, never a legacy one', () => {
    expect(SENTINEL).toBe('_harnu')
    expect([...LEGACY_SENTINELS]).toEqual(['_capy', '_om2tab'])
    const cfg = buildHookConfig(54231, 'tok', 'command') as any
    for (const entries of Object.values(cfg) as any[])
      for (const e of entries)
        for (const h of e.hooks) {
          expect(h._harnu).toBe('v1')
          expect('_capy' in h).toBe(false)
          expect('_om2tab' in h).toBe(false)
        }
  })

  it('install over _capy and _om2tab entries leaves exactly one _harnu entry per hook, user hooks untouched', async () => {
    writeFileSync(
      path,
      JSON.stringify({
        model: 'opus',
        hooks: {
          Stop: [
            { hooks: [userHook] },
            { hooks: [legacyHandler('_capy', 'Stop', '_')] },
            { hooks: [legacyHandler('_om2tab', 'Stop', '_')] }
          ],
          SessionStart: [{ hooks: [legacyHandler('_capy', 'SessionStart', '_')] }],
          PreToolUse: [{ matcher: 'Bash', hooks: [userHook] }]
        }
      }),
      'utf8'
    )

    await installHooks(54000, 'tok', { path })
    const out = (await readClaudeSettings(path)) as any

    const handlers = Object.values(out.hooks).flatMap((entries: any) =>
      entries.flatMap((e: any) => e.hooks)
    ) as any[]
    expect(handlers.filter((h) => '_capy' in h || '_om2tab' in h)).toEqual([])
    // one handler per spec'd event/matcher (EVENT_SPECS), all _harnu, none duplicated
    const ours = handlers.filter((h) => '_harnu' in h)
    // Notification has 2 matchers, and SessionStart a boot and a recap hook.
    expect(ours).toHaveLength(Object.keys(buildHookConfig(54000, 'tok')).length + 2)
    expect(new Set(ours.map((h) => h.url ?? h.command)).size).toBe(ours.length)
    expect(out.hooks.Stop.filter((e: any) => e.hooks.some((h: any) => h._harnu))).toHaveLength(1)
    expect(out.hooks.SessionStart).toHaveLength(2)
    // unrelated user hooks and keys survive
    expect(out.hooks.Stop.some((e: any) => e.hooks[0].command === 'echo user')).toBe(true)
    expect(out.hooks.PreToolUse.find((e: any) => e.matcher === 'Bash').hooks).toEqual([userHook])
    expect(out.model).toBe('opus')
  })

  it('a second install is idempotent (no duplicates)', async () => {
    writeFileSync(
      path,
      JSON.stringify({ hooks: { Stop: [{ hooks: [legacyHandler('_capy', 'Stop', '_')] }] } }),
      'utf8'
    )
    await installHooks(54000, 'tok', { path })
    const once = await readClaudeSettings(path)
    await installHooks(54000, 'tok', { path })
    expect(await readClaudeSettings(path)).toEqual(once)
  })

  it('recognizes legacy-sentinel handlers as ours even when the URL shape is foreign', () => {
    const settings = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x', _capy: 'v1' }] }] }
    }
    expect(hasOurHooks(settings)).toBe(true)
    expect(hasOurHooks({ hooks: { Stop: [{ hooks: [{ command: 'x', _om2tab: 'v1' }] }] } })).toBe(
      true
    )
    expect(stripOurHooks(settings).hooks).toBeUndefined()
  })
})

/** Run one installed hook command the way the CLI does: through a shell, the body on its stdin. */
function runHook(
  command: string,
  env: Record<string, string>,
  body: string
): Promise<{ stdout: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', command], { env: { PATH: process.env.PATH ?? '', ...env } })
    let stdout = ''
    child.stdout.on('data', (c) => (stdout += c))
    // A guarded hook exits without reading its input.
    child.stdin.on('error', () => {})
    child.on('error', reject)
    child.on('close', (code) => resolve({ stdout, code }))
    child.stdin.end(body)
  })
}

describe('the global SessionStart hooks (memory chapter 6, S-4)', () => {
  let dir: string
  let path: string
  beforeEach(() => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu-hooks-'))
    path = join(dir, 'settings.json')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const startEntries = async (): Promise<Array<{ matcher?: string; hooks: any[] }>> =>
    ((await readClaudeSettings(path)) as any).hooks?.SessionStart ?? []

  it('installs a boot and a recap command hook with the role global', async () => {
    await installHooks(54000, 'tok', { path })
    const entries = await startEntries()
    expect(entries.map((e) => e.matcher)).toEqual([undefined, 'startup|clear|compact'])
    const commands = entries.map((e) => e.hooks[0])
    for (const h of commands) {
      expect(h.type).toBe('command')
      expect(h.command.startsWith('[ -n "$HARNU_BOOT_HOOK" ] || curl ')).toBe(true)
      expect(h.command.endsWith(' || true')).toBe(true)
    }
    expect(commands[0].command).toContain('http://127.0.0.1:54000/hook/tok/SessionStart/global ')
    expect(commands[1].command).toContain('http://127.0.0.1:54000/hook/tok/Recap/global ')
  })

  it.skipIf(process.platform === 'win32')(
    'the global boot hook stays quiet inside Harnu',
    async () => {
      const posted: Array<{ url: string; body: string }> = []
      const server = createServer((req, res) => {
        let body = ''
        req.on('data', (c) => (body += c))
        req.on('end', () => {
          posted.push({ url: req.url ?? '', body })
          res.end(`ANSWER ${req.url}`)
        })
      })
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
      const port = (server.address() as { port: number }).port
      await installHooks(port, 'tok', { path })
      const commands = (await startEntries()).map((e) => e.hooks[0].command as string)
      const body = '{"session_id":"s","source":"startup"}'
      try {
        for (const command of commands)
          expect(await runHook(command, { HARNU_BOOT_HOOK: '1' }, body)).toEqual({
            stdout: '',
            code: 0
          })
        expect(posted).toEqual([])

        const answers = []
        for (const command of commands) answers.push(await runHook(command, {}, body))
        expect(answers).toEqual([
          { stdout: 'ANSWER /hook/tok/SessionStart/global', code: 0 },
          { stdout: 'ANSWER /hook/tok/Recap/global', code: 0 }
        ])
        expect(posted).toEqual([
          { url: '/hook/tok/SessionStart/global', body },
          { url: '/hook/tok/Recap/global', body }
        ])
      } finally {
        await new Promise((r) => server.close(r))
      }
      // With Harnu closed nothing listens: the start goes on, and nothing is printed.
      for (const command of commands)
        expect(await runHook(command, {}, body)).toEqual({ stdout: '', code: 0 })
    }
  )

  // The CLI reports a hook that exits before it has read its input as failed.
  it.skipIf(process.platform === 'win32')(
    'takes all of its input when it stays quiet',
    async () => {
      await installHooks(54000, 'tok', { path })
      // Far more than a pipe holds, so a command that leaves it unread is seen.
      const body = 'x'.repeat(4 * 1024 * 1024)
      for (const { hooks } of await startEntries()) {
        const child = spawn('sh', ['-c', hooks[0].command], {
          env: { PATH: process.env.PATH ?? '', HARNU_BOOT_HOOK: '1' }
        })
        let broken: string | undefined
        child.stdin.on('error', (e: NodeJS.ErrnoException) => (broken = e.code))
        const closed = new Promise((r) => child.on('close', r))
        child.stdin.end(body)
        expect(await closed).toBe(0)
        expect(broken).toBeUndefined()
      }
    }
  )

  /** The boot command installed for a server that answers with `handler`, or never answers. */
  async function bootFor(
    handler: RequestListener | null
  ): Promise<{ command: string; close: () => Promise<unknown> }> {
    const server = handler ? createServer(handler) : createTcpServer()
    const open: Socket[] = []
    server.on('connection', (socket: Socket) => open.push(socket))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    await installHooks((server.address() as { port: number }).port, 'tok', { path })
    return {
      command: (await startEntries())[0].hooks[0].command,
      close: () => {
        for (const socket of open) socket.destroy()
        return new Promise((r) => server.close(r))
      }
    }
  }

  it.skipIf(process.platform === 'win32')('reads no curlrc and goes through no proxy', async () => {
    writeFileSync(join(dir, '.curlrc'), 'include\n')
    const { command, close } = await bootFor((_req, res) => res.end('ANSWER'))
    const proxy = 'http://127.0.0.1:9'
    try {
      expect(
        await runHook(command, { HOME: dir, http_proxy: proxy, ALL_PROXY: proxy }, '{}')
      ).toEqual({ stdout: 'ANSWER', code: 0 })
    } finally {
      await close()
    }
  })

  it.skipIf(process.platform === 'win32').each([404, 501])(
    'prints nothing of a %i answer',
    async (status) => {
      const { command, close } = await bootFor((_req, res) =>
        res.writeHead(status).end('<html>another program</html>')
      )
      try {
        expect(await runHook(command, {}, '{}')).toEqual({ stdout: '', code: 0 })
      } finally {
        await close()
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'gives up after a second when nothing answers',
    async () => {
      const { command, close } = await bootFor(null)
      try {
        const began = Date.now()
        expect(await runHook(command, {}, '{}')).toEqual({ stdout: '', code: 0 })
        expect(Date.now() - began).toBeGreaterThan(900)
        expect(Date.now() - began).toBeLessThan(2_000)
      } finally {
        await close()
      }
    }
  )

  it('writes no start hook on Windows', async () => {
    await installHooks(54000, 'tok', { path, platform: 'win32' })
    expect(await startEntries()).toEqual([])
    expect(Object.keys((await readClaudeSettings(path)).hooks as object)).toContain('Stop')
  })

  it('installing over older entries leaves one of each kind, and uninstalling takes both away', async () => {
    const foreign = { type: 'command', command: 'echo mine' }
    const beside = { type: 'command', command: 'echo beside' }
    const older = (url: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      type: 'http',
      url,
      timeout: 5,
      ...extra
    })
    writeFileSync(
      path,
      JSON.stringify({
        hooks: {
          SessionStart: [
            { matcher: 'startup', hooks: [foreign] },
            // This instance's earlier entry, its sentinel stripped by the CLI, beside a hook of yours.
            { hooks: [beside, older('http://127.0.0.1:54000/hook/tok/SessionStart/_')] },
            // A dead instance's, and a pre-Harnu one.
            { hooks: [older('http://127.0.0.1:41111/hook/old/SessionStart/_', { _harnu: 'v1' })] },
            { hooks: [older('http://127.0.0.1:41112/hook/older/SessionStart/_', { _capy: 'v1' })] }
          ]
        }
      }),
      'utf8'
    )
    await installHooks(54000, 'tok', { path, deadPorts: new Set([41111]) })
    await installHooks(54000, 'tok', { path })
    const all = (await startEntries()).flatMap((e) => e.hooks)
    expect(all.filter((h) => h.url)).toEqual([])
    expect(all.map((h) => h.command).filter((c) => c.includes('/SessionStart/'))).toHaveLength(1)
    expect(all.map((h) => h.command).filter((c) => c.includes('/Recap/'))).toHaveLength(1)
    expect(all).toContainEqual(foreign)
    expect(all).toContainEqual(beside)

    await uninstallHooks({ path })
    expect(await startEntries()).toEqual([
      { matcher: 'startup', hooks: [foreign] },
      { hooks: [beside] }
    ])
  })
})
