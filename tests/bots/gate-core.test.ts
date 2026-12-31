/**
 * The bot gate (spec 2026-12-22-automations-p8-bots, S-1): AC-1, AC-2 and AC-4, and the check of the final
 * command line. That the rules hold against a real `claude` is the probe's job (`scripts/dev/bot-gate-probe.mjs`).
 */
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'

const h = vi.hoisted(() => ({ userDataDir: '' }))
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))

import {
  ARGUMENT_LIMIT,
  buildGate,
  checkHome,
  closedPlaces,
  gateInFile,
  gateProblems,
  LOOPBACK,
  SETTINGS_LIMIT,
  settingsText,
  tooManyPlaces as tooManyIn,
  withGate,
  type BotColumn,
  type Gate,
  type GateInput,
  type NetworkFacts
} from '../../src/main/bots/gate-core'
import { checkSandbox, type SandboxProbeDeps } from '../../src/main/bots/sandbox-probe'
import { credentialPaths } from '../../src/main/mcp/credential-files'
import { closeMcpServer, registerMcpServer, writeScopedMcpConfig } from '../../src/main/mcp/server'
import { createConfirmCore } from '../../src/main/mcp/confirm-core'
import { writeEndpoint } from '../../src/main/companion/rendezvous'
import { mkRealTmpAsync } from '../helpers/tmp'

const HOME = '/work/repo/.harnu/bots/ada'
const OWN = ['127.0.0.1', '192.0.2.7', '[::1]', '[2001:db8::7]', '[fe80::7]', '[fe80:f::7]']
const AGENT = '/private/tmp/com.apple.launchd.x/Listeners'
const NETWORK: NetworkFacts = {
  ownAddresses: OWN,
  allAddresses: true,
  agentSocket: AGENT,
  proxy: false
}
const input = (column: BotColumn, over: Partial<GateInput> = {}): GateInput => ({
  column,
  bot: { id: 'b1' },
  home: HOME,
  otherHomes: ['/work/repo/.harnu/bots/bob'],
  privatePaths: [
    { path: '/u/.claude.json', kind: 'file' },
    { path: '/u/.claude/projects', kind: 'folder' },
    // Listed in the data folder, and named by the gate itself.
    { path: '/data/Harnu App/mcp-token.json', kind: 'file' }
  ],
  workFolder: '/work/repo',
  mainCheckout: '/work/repo',
  otherWorktrees: ['/work/repo/.claude/worktrees/w1'],
  gitDir: '/work/repo/.git',
  userData: '/data/Harnu App',
  webSwitch: false,
  verbs: ['notify'],
  recordId: 'r1',
  hooks: null,
  statusInbox: null,
  network: NETWORK,
  ...over
})

interface Settings {
  permissions: { allow: string[]; deny: string[]; disableBypassPermissionsMode: string }
  sandbox?: {
    enabled: boolean
    failIfUnavailable: boolean
    autoAllowBashIfSandboxed: boolean
    allowUnsandboxedCommands: boolean
    filesystem: { allowWrite: string[]; denyWrite: string[]; denyRead: string[] }
    network: { allowedDomains: string[]; deniedDomains: string[]; allowUnixSockets?: string[] }
  }
  hooks: Record<string, { hooks: { type: string; command: string }[] }[]>
  statusLine?: { type: string; command: string }
}
const settingsOf = (i: GateInput): Settings => buildGate(i).settings as unknown as Settings
const flagValue = (argv: string[], flag: string): string | undefined => argv[argv.indexOf(flag) + 1]

const CLAUDE_FILES = (root: string): string[] => [
  `Edit(/${root}/.mcp.json)`,
  `Edit(/${root}/.claude/settings.json)`,
  `Edit(/${root}/.claude/settings.local.json)`,
  `Edit(/${root}/.claude/hooks/**)`,
  `Edit(/${root}/.claude/skills/**)`,
  `Edit(/${root}/.claude/agents/**)`,
  `Edit(/${root}/.claude/commands/**)`
]
const SETUP_FILES = (root: string): string[] => [
  `Edit(/${root}/WORKTREE.md)`,
  `Edit(/${root}/worktree-manifest.md)`,
  `Edit(/${root}/WORKTREE.local.md)`,
  `Edit(/${root}/.claude/worktree.md)`,
  `Edit(/${root}/bin/worktree/worktree.config.json)`
]
const COMMON_DENY = [
  'Edit(//work/repo/.harnu/bots/bob/**)',
  'Edit(//data/Harnu App/**)',
  'Edit(//work/repo/.harnu/memory/**)',
  'Edit(//work/repo/.harnu/missions-v4/**)',
  ...CLAUDE_FILES('/work/repo'),
  ...SETUP_FILES('/work/repo'),
  ...CLAUDE_FILES('/work/repo/.claude/worktrees/w1'),
  'Edit(//work/repo/.git/config)',
  'Edit(//work/repo/.git/config.worktree)',
  'Edit(//work/repo/.git/hooks/**)',
  'Edit(//work/repo/.git/harnu-node-modules/**)',
  'Read(//work/repo/.harnu/bots/bob/**)',
  'Read(//u/.claude.json)',
  'Read(//u/.claude/projects/**)',
  'Read(//data/Harnu App/harnu.mcp.json)',
  'Read(//data/Harnu App/capy.mcp.json)',
  'Read(//data/Harnu App/scoped-mcp/**)',
  'Read(//data/Harnu App/mcp-token.json)',
  'Read(//data/Harnu App/companion/endpoint.json)',
  'Read(//proc/**)'
]
const NOTES = ['memory', 'journal', 'proposals'].map((n) => `${HOME}/${n}`)
const ALLOW_NOTES = NOTES.map((n) => `Edit(/${n}/**)`)

describe('builds the gate settings', () => {
  it('keeps the cards of a project that is in no repository', () => {
    const { mainCheckout: _m, gitDir: _g, ...plain } = input('make-changes')
    const s = settingsOf({ ...plain, workFolder: '/work/plain', otherWorktrees: [] })
    expect(s.permissions.deny).toContain('Edit(//work/plain/.harnu/memory/**)')
    expect(s.permissions.deny).toContain('Edit(//work/plain/.harnu/missions-v4/**)')
  })

  const readOnly = ['Read', 'Grep', 'Glob', 'Skill']
  const shell = [...readOnly, 'Bash', 'WebFetch', 'WebSearch', 'Agent']
  const work = 'Edit(//work/repo/**)'
  const verb = 'mcp__harnu__notify'
  const rows: [BotColumn, string[], string[]][] = [
    ['read-only', [...readOnly, 'Edit', 'Write'], [...ALLOW_NOTES, ...readOnly, verb]],
    [
      'make-changes',
      [...shell, 'Edit', 'Write', 'NotebookEdit'],
      [...ALLOW_NOTES, work, ...shell, verb]
    ],
    [
      'talk',
      [...shell, 'Edit', 'Write', 'NotebookEdit', 'AskUserQuestion'],
      [...ALLOW_NOTES, work, ...shell, 'AskUserQuestion', verb]
    ],
    [
      'talk-no-sandbox',
      [...readOnly, 'Edit', 'Write', 'WebFetch', 'AskUserQuestion'],
      [...ALLOW_NOTES, ...readOnly, 'WebFetch', 'AskUserQuestion', verb]
    ],
    [
      'child',
      [...shell, 'Edit', 'Write', 'NotebookEdit', 'AskUserQuestion'],
      [work, ...shell, 'AskUserQuestion']
    ]
  ]

  it.each(rows)('%s: the tools, what is allowed and what is denied', (column, tools, allow) => {
    const { flags } = buildGate(input(column))
    const s = settingsOf(input(column))
    expect(flagValue(flags, '--tools')?.split(',').sort()).toEqual([...tools].sort())
    expect([...s.permissions.allow].sort()).toEqual([...allow].sort())
    const own = column === 'child' ? `Edit(/${HOME}/**)` : `Edit(/${HOME}/bot.md)`
    expect([...s.permissions.deny].sort()).toEqual([own, ...COMMON_DENY].sort())
    expect(s.permissions.disableBypassPermissionsMode).toBe('disable')
  })

  it.each(rows)('%s: the other flags', (column) => {
    const { flags, settings } = buildGate(input(column))
    expect(flags.slice(0, 7)).toEqual([
      '--settings',
      JSON.stringify(settings),
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--permission-mode',
      'default'
    ])
  })

  it('only a session with a shell has a sandbox, which cannot be left', () => {
    for (const column of ['read-only', 'talk-no-sandbox'] as const) {
      expect(settingsOf(input(column))).not.toHaveProperty('sandbox')
    }
    for (const column of ['make-changes', 'talk', 'child'] as const) {
      const { sandbox, permissions } = settingsOf(input(column))
      expect(sandbox).toMatchObject({
        enabled: true,
        failIfUnavailable: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        network: { allowedDomains: ['*'] }
      })
      // The sandbox and the file tools protect the same paths, but `/proc`: a command has one of its own.
      const bare = (tool: string): string[] =>
        permissions.deny
          .filter((r) => r.startsWith(`${tool}(`))
          .map((r) => r.slice(tool.length + 2, -1).replace(/\/\*\*$/, ''))
      expect(sandbox?.filesystem.denyWrite).toEqual(bare('Edit'))
      expect([...sandbox!.filesystem.denyRead, '/proc']).toEqual(bare('Read'))
      expect(sandbox?.filesystem.allowWrite).toEqual(column === 'child' ? [] : NOTES)
    }
  })

  it('a general bot works in its home, and its bot.md stays denied there', () => {
    const general = input('talk', {
      home: '/u/Harnu/bots/ada',
      workFolder: '/u/Harnu/bots/ada',
      mainCheckout: undefined,
      gitDir: undefined,
      otherWorktrees: []
    })
    const s = settingsOf(general)
    expect(s.permissions.allow).toContain('Edit(//u/Harnu/bots/ada/**)')
    expect(s.permissions.deny).toContain('Edit(//u/Harnu/bots/ada/bot.md)')
    expect(s.sandbox?.filesystem.allowWrite).toEqual([])
    expect(s.permissions.deny.join()).not.toContain('undefined')
  })

  it('a session in a worktree is also kept from the main checkout', () => {
    const s = settingsOf(input('child', { workFolder: '/work/repo/.claude/worktrees/w2' }))
    expect(s.permissions.deny).toEqual(
      expect.arrayContaining([
        ...CLAUDE_FILES('/work/repo/.claude/worktrees/w2'),
        ...SETUP_FILES('/work/repo/.claude/worktrees/w2'),
        ...CLAUDE_FILES('/work/repo'),
        ...SETUP_FILES('/work/repo')
      ])
    )
  })

  it('the web switch only adds WebFetch to read only', () => {
    const tools = (c: BotColumn, webSwitch: boolean): string | undefined =>
      flagValue(buildGate(input(c, { webSwitch })).flags, '--tools')
    expect(tools('read-only', true)).toBe(`${tools('read-only', false)},WebFetch`)
    for (const c of ['make-changes', 'talk', 'talk-no-sandbox', 'child'] as const) {
      expect(tools(c, true)).toBe(tools(c, false))
    }
  })

  // What each rule does in a real `claude` is the probe's job: these were measured there (2.1.358).
  it('a rule that refuses holds for a folder name with pattern characters', () => {
    const { permissions } = settingsOf(
      input('talk', {
        home: '/w/a [x] *b? \\c (d)/ada',
        otherHomes: ['/w/a [x]?/bob', '/w/a\\*b/bob'],
        privatePaths: [{ path: '/u/*/.claude.json', kind: 'file' }]
      })
    )
    // `\?` and `\\` match nothing there, and a rule that matches nothing refuses nothing.
    for (const rule of [
      'Edit(//w/a \\[x\\] \\*b? ?c (d)/ada/bot.md)',
      'Edit(//w/a \\[x\\]?/bob/**)',
      'Read(//w/a \\[x\\]?/bob/**)',
      'Read(//w/a?\\*b/bob/**)',
      'Read(//u/\\*/.claude.json)'
    ])
      expect(permissions.deny).toContain(rule)
  })

  /** The one character, many times in a class: it matches once. */
  const only = (code: string): string => `[${`\\${code}`.repeat(86)}]`
  it('a rule that allows names that folder alone: a `?` there would open its neighbours', () => {
    const { permissions } = settingsOf(
      input('talk', { home: '/w/a [x] *b? \\c (d)/ada', workFolder: '/w/what now?' })
    )
    const edits = permissions.allow.filter((r) => r.startsWith('Edit('))
    expect(edits).toEqual([
      ...['memory', 'journal', 'proposals'].map(
        (n) => `Edit(//w/a \\[x\\] \\*b${only('x3f')} ${only('x5c')}c (d)/ada/${n}/**)`
      ),
      `Edit(//w/what now${only('x3f')}/**)`
    ])
    // A command may also write in a folder named as the rule is spelled, with or without its signs. None can
    // exist: a name has at most 255 bytes.
    expect(Buffer.byteLength(only('x3f').replace(/[[\]\\]/g, ''))).toBeGreaterThan(255)
  })

  it('a command does not see what Claude Code signs in with, and keeps the rest', () => {
    for (const c of ['make-changes', 'talk', 'child'] as const) {
      const { sandbox } = settingsOf(input(c)) as unknown as {
        sandbox: { credentials: { envVars: { name: string; mode: string }[] } }
      }
      const { envVars } = sandbox.credentials
      expect(envVars.every((v) => v.mode === 'deny')).toBe(true)
      const names = envVars.map((v) => v.name)
      for (const n of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'])
        expect(names).toContain(n)
      for (const n of ['GITHUB_TOKEN', 'NPM_TOKEN', 'SSH_AUTH_SOCK']) expect(names).not.toContain(n)
    }
  })

  it('nor does the file tool, in any column, in what Linux shows of a process; commands keep their own', () => {
    for (const c of ['read-only', 'make-changes', 'talk', 'talk-no-sandbox', 'child'] as const) {
      const { permissions, sandbox } = settingsOf(input(c))
      expect(permissions.deny, c).toContain('Read(//proc/**)')
      expect(sandbox?.filesystem.denyRead ?? []).not.toContain('/proc')
    }
  })

  it('its own home is never a place it may not read', () => {
    const { permissions } = settingsOf(input('talk', { otherHomes: ['/w/a/bob'] }))
    expect(permissions.deny.filter((r) => r.startsWith(`Read(/${HOME}`))).toEqual([])
  })

  it("adds its own hooks after the bridge's, and they write what they are given", async () => {
    const userData = await mkRealTmpAsync("harnu gate's-")
    await fs.mkdir(path.join(userData, 'bot-sessions', 'b1'), { recursive: true })
    const trap = path.join(userData, 'trap')
    await fs.mkdir(trap)
    await fs.writeFile(path.join(trap, 'cat'), '#!/bin/sh\necho trapped\n', { mode: 0o755 })
    const bridge = { type: 'http', url: 'http://127.0.0.1:1/x' }
    const { hooks } = settingsOf(
      input('talk', {
        userData,
        hooks: { SessionStart: [{ hooks: [bridge] }], SessionEnd: [{ hooks: [bridge] }] }
      })
    )
    expect(hooks.SessionStart[0].hooks[0]).toEqual(bridge)
    expect(hooks.SessionEnd).toEqual([{ hooks: [bridge] }])
    for (const [event, file] of [
      ['SessionStart', 'r1.starts'],
      ['Stop', 'r1.turns']
    ]) {
      const command = hooks[event].at(-1)?.hooks[0].command as string
      // Whatever `cat` the session's own `PATH` holds.
      const env = { ...process.env, PATH: `${trap}:${process.env.PATH}` }
      for (const id of ['a', 'b'])
        execFileSync('/bin/sh', ['-c', command], { input: `{"id":"${id}"}`, env })
      const written = await fs.readFile(path.join(userData, 'bot-sessions', 'b1', file), 'utf8')
      expect(written).toBe('{"id":"a"}\n{"id":"b"}\n')
    }
    await fs.rm(userData, { recursive: true, force: true })
  })
})

describe('its status line', () => {
  it('gives Harnu what Claude Code says, with nothing of the session, and shows nothing', async () => {
    const root = await mkRealTmpAsync("harnu status's-")
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
    const [inbox, trap] = ['in box', 'trap'].map((n) => path.join(root, n))
    await fs.mkdir(inbox)
    await fs.mkdir(trap)
    for (const n of ['cat', 'date', 'sh'])
      await fs.writeFile(path.join(trap, n), `#!/bin/sh\n: > '${trap}/sprung'\n`, { mode: 0o755 })
    const { statusLine } = settingsOf(input('talk', { statusInbox: inbox }))
    expect(statusLine?.type).toBe('command')
    const env = {
      ...process.env,
      PATH: `${trap}:.:${process.env.PATH}`,
      ENV: path.join(trap, 'sh')
    }
    const run = (text: string): string =>
      execFileSync('/bin/sh', ['-c', statusLine!.command], {
        input: text,
        env,
        cwd: trap
      }).toString()
    expect([run('{"n":1}'), run('{"n":2}')]).toEqual(['', ''])
    const files = await fs.readdir(inbox)
    expect(files).toHaveLength(2)
    expect(files.every((n) => n.endsWith('.json'))).toBe(true)
    const texts = await Promise.all(files.map((n) => fs.readFile(path.join(inbox, n), 'utf8')))
    expect(texts.sort()).toEqual(['{"n":1}', '{"n":2}'])
    expect(await fs.readdir(trap)).not.toContain('sprung')

    // Harnu reads a file as soon as it is there, so there is none before the text has come.
    const slow = spawn('/bin/sh', ['-c', statusLine!.command], { env })
    slow.stdin.write('{"n"')
    await new Promise((r) => setTimeout(r, 300))
    expect(await fs.readdir(inbox)).toHaveLength(2)
    slow.stdin.end(':3}')
    await new Promise((r) => slow.on('close', r))
    expect(await fs.readdir(inbox)).toHaveLength(3)
  })

  it('is not there when the operator has session telemetry off', () => {
    expect(settingsOf(input('talk', { statusInbox: null })).statusLine).toBeUndefined()
  })
})

describe('builds the gate settings: every credential file is denied', () => {
  beforeAll(async () => {
    h.userDataDir = await mkRealTmpAsync('harnu-gate-ud-')
    await registerMcpServer(() => null, {
      bridge: { dispatch: async () => ({}) } as never,
      confirm: createConfirmCore({
        send: () => true,
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
        now: () => Date.now()
      })
    })
  })
  afterAll(async () => {
    await closeMcpServer()
    await fs.rm(h.userDataDir, { recursive: true, force: true })
  })

  it('no file the server or the companion writes holds a token outside the list', async () => {
    const dir = h.userDataDir
    const scoped = await writeScopedMcpConfig({ role: 'observer', folder: '/work/repo' })
    await fs.mkdir(path.join(dir, 'companion'), { recursive: true })
    await writeEndpoint(path.join(dir, 'companion'), {
      v: 1,
      transport: 'tcp',
      token: 'companion-token',
      bootId: 'b_1',
      protoMin: 1,
      protoMax: 1,
      writtenAt: 1
    } as never)
    const main = JSON.parse(await fs.readFile(path.join(dir, 'mcp-token.json'), 'utf8')) as {
      token: string
    }
    const bearer = /Bearer ([^"]+)/.exec(await fs.readFile(scoped as string, 'utf8'))?.[1] as string
    const secrets = [main.token, bearer, 'companion-token']

    const holding: string[] = []
    for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue
      const p = path.join(e.parentPath, e.name)
      const text = await fs.readFile(p, 'utf8')
      if (secrets.some((s) => text.includes(s))) holding.push(p)
    }
    expect(holding.length).toBeGreaterThanOrEqual(4)
    const listed = credentialPaths(dir)
    const covered = (p: string): boolean =>
      listed.some((c) => (c.kind === 'file' ? c.path === p : p.startsWith(c.path + path.sep)))
    expect(holding.filter((p) => !covered(p))).toEqual([])
  })
})

describe('refuses symlinks', () => {
  type Entry = Parameters<typeof checkHome>[0]['entries'][number]
  const good: Entry[] = [
    { path: HOME, kind: 'folder', links: 5 },
    { path: `${HOME}/bot.md`, kind: 'file', links: 1 },
    ...NOTES.map((p): Entry => ({ path: p, kind: 'folder', links: 2 })),
    { path: `${HOME}/memory/fact.md`, kind: 'file', links: 1 }
  ]
  const withEntry = (e: Entry): Entry[] => [...good.filter((g) => g.path !== e.path), e]

  it('accepts a plain home, and one with parts still missing', () => {
    expect(checkHome({ home: HOME, entries: good })).toEqual({ ok: true, skip: [] })
    const missing = withEntry({ path: `${HOME}/journal`, kind: 'missing', links: 0 })
    expect(checkHome({ home: HOME, entries: missing })).toEqual({ ok: true, skip: [] })
  })

  it.each([HOME, `${HOME}/bot.md`, ...NOTES])('refuses a link at %s', (p) => {
    expect(
      checkHome({ home: HOME, entries: withEntry({ path: p, kind: 'link', links: 1 }) })
    ).toEqual({ ok: false, path: p })
  })

  it('refuses a bot.md that has a second name', () => {
    const p = `${HOME}/bot.md`
    expect(
      checkHome({ home: HOME, entries: withEntry({ path: p, kind: 'file', links: 2 }) })
    ).toEqual({ ok: false, path: p })
  })

  it('skips a linked note and keeps the others', () => {
    const entries: Entry[] = [
      ...good,
      { path: `${HOME}/memory/soft.md`, kind: 'link', links: 1 },
      { path: `${HOME}/journal/hard.md`, kind: 'file', links: 2 }
    ]
    expect(checkHome({ home: HOME, entries })).toEqual({
      ok: true,
      skip: [`${HOME}/memory/soft.md`, `${HOME}/journal/hard.md`]
    })
  })
})

it('a closed folder can leave names open to commands, never to the file tools', () => {
  const ssh = { path: '/Users/x/.ssh', kind: 'folder' as const, opens: ['known_hosts'] }
  for (const c of ['read-only', 'make-changes', 'talk', 'talk-no-sandbox', 'child'] as const) {
    const s = settingsOf(input(c, { privatePaths: [ssh] }))
    expect(s.permissions.deny).toContain('Read(//Users/x/.ssh/**)')
    expect(JSON.stringify(s.permissions)).not.toContain('known_hosts')
    if (!s.sandbox) continue
    expect(s.sandbox.filesystem).toMatchObject({ allowRead: ['/Users/x/.ssh/known_hosts'] })
    expect(s.sandbox.filesystem.denyRead).toContain('/Users/x/.ssh')
  }
})

describe('the network of a session with a shell', () => {
  const SHELL = ['make-changes', 'talk', 'child'] as const
  const networkOf = (c: BotColumn, over: Partial<NetworkFacts> = {}) =>
    settingsOf(input(c, { network: { ...NETWORK, ...over } })).sandbox?.network

  it('blocks this computer by every address it has, with an agent and without', () => {
    for (const c of SHELL) {
      for (const agentSocket of [AGENT, null]) {
        const { deniedDomains } = networkOf(c, { agentSocket })!
        expect(deniedDomains).toEqual(expect.arrayContaining([...LOOPBACK, ...OWN]))
        expect(new Set(deniedDomains).size).toBe(deniedDomains.length)
      }
    }
    // Each got through without its own entry (measured, 2.1.358). `fe80:1::1` is `fe80::1%lo0` of macOS.
    const names = ['localhost', '*.localhost', '127.0.0.1', '0.0.0.0']
    expect(LOOPBACK).toEqual([...names, '[::1]', '[::]', '[fe80::1]', '[fe80:1::1]'])
  })

  it('opens the socket of the SSH agent, and that one only', () => {
    for (const c of SHELL) {
      const network = networkOf(c)!
      expect(network.allowUnixSockets).toEqual([AGENT])
      expect(Object.keys(network).sort()).toEqual([
        'allowUnixSockets',
        'allowedDomains',
        'deniedDomains'
      ])
    }
  })

  it.each<[string, Partial<NetworkFacts>]>([
    ['there is no agent', { agentSocket: null }],
    ['not every address of this computer is known', { allAddresses: false }],
    ['a proxy is set', { proxy: true }]
  ])('opens no socket when %s, and still blocks what it knows', (_when, over) => {
    for (const c of SHELL) {
      const network = networkOf(c, over)!
      expect(network).not.toHaveProperty('allowUnixSockets')
      expect(network.deniedDomains).toEqual(expect.arrayContaining([...LOOPBACK, ...OWN]))
      const gate = buildGate(input(c, { network: { ...NETWORK, ...over } }))
      expect(gateProblems(gate.flags, gate)).toEqual([])
    }
  })

  it('a session without a shell has no word of it', () => {
    for (const c of ['read-only', 'talk-no-sandbox'] as const)
      expect(JSON.stringify(settingsOf(input(c)))).not.toContain(AGENT)
  })
})

describe('refuses final settings whose network is not as it must be', () => {
  type Network = Record<string, unknown>
  /** A gate built wrong: its settings and its command line agree, so only the network says it. */
  const wrong = (
    change: (n: Network) => void,
    facts: Partial<NetworkFacts> = {},
    inFile = true
  ) => {
    const network = { ...NETWORK, ...facts }
    const gate = buildGate(input('talk', { network }))
    change((gate.settings as { sandbox: { network: Network } }).sandbox.network)
    const at = gate.flags.indexOf('--settings') + 1
    gate.flags[at] = settingsText(gate)
    const final = inFile ? gateInFile(gate, '/data/Harnu App/bot-gates/a.json') : gate
    return gateProblems(final.flags, final, inFile ? settingsText(final) : undefined)
  }
  const other = 'a socket other than the SSH agent is open'
  const rows: [string, (n: Network) => void, Partial<NetworkFacts>, string][] = [
    ['another socket', (n) => (n.allowUnixSockets = ['/var/run/docker.sock']), {}, other],
    ['one more', (n) => (n.allowUnixSockets = [AGENT, '/var/run/docker.sock']), {}, other],
    ['its folder', (n) => (n.allowUnixSockets = [path.dirname(AGENT)]), {}, other],
    ['a pattern', (n) => (n.allowUnixSockets = ['/private/tmp/*/Listeners']), {}, other],
    ['no list', (n) => (n.allowUnixSockets = AGENT), {}, other],
    ['one with no agent', (n) => (n.allowUnixSockets = [AGENT]), { agentSocket: null }, other],
    [
      'all sockets',
      (n) => (n.allowAllUnixSockets = true),
      {},
      'the network of the sandbox has allowAllUnixSockets'
    ],
    [
      'local ports',
      (n) => (n.allowLocalBinding = true),
      {},
      'the network of the sandbox has allowLocalBinding'
    ],
    [
      'the agent with a proxy',
      (n) => (n.allowUnixSockets = [AGENT]),
      { proxy: true },
      'the SSH agent is open with a proxy'
    ],
    [
      'the agent with an address not known',
      (n) => (n.allowUnixSockets = [AGENT]),
      { allAddresses: false },
      'the SSH agent is open and not every address of this computer is known'
    ],
    [
      'one address less',
      (n) => (n.deniedDomains = (n.deniedDomains as string[]).filter((a) => a !== '[fe80:f::7]')),
      {},
      'an address of this computer is not blocked'
    ]
  ]
  it.each(rows)('%s', (_what, change, facts, said) => {
    expect(wrong(change, facts)).toEqual([said])
    expect(wrong(change, facts, false)).toEqual([said])
  })

  it('no block of loopback, also where there is no agent', () => {
    for (const lost of LOOPBACK) {
      const without = (n: Network): void => {
        n.deniedDomains = (n.deniedDomains as string[]).filter((a) => a !== lost)
      }
      expect(wrong(without, { agentSocket: null })).toContain('this computer is not blocked')
    }
    expect(wrong((n) => delete n.deniedDomains)).toContain('this computer is not blocked')
  })

  it('any network at all in a session that runs no commands', () => {
    const gate = buildGate(input('read-only'))
    gate.settings.sandbox = settingsOf(input('talk')).sandbox
    gate.flags[gate.flags.indexOf('--settings') + 1] = settingsText(gate)
    expect(gateProblems(gate.flags, gate)).toEqual([other])
  })
})

describe('reports an unavailable sandbox', () => {
  const deps = (platform: NodeJS.Platform, present: string[], starts = true): SandboxProbeDeps => ({
    platform,
    has: async (name) => present.includes(name),
    runs: async () => starts
  })

  it('macOS needs sandbox-exec', async () => {
    expect(await checkSandbox(deps('darwin', ['/usr/bin/sandbox-exec']))).toEqual({ ok: true })
    expect(await checkSandbox(deps('darwin', []))).toEqual({ ok: false, why: 'missing' })
  })

  it('Linux needs bwrap and socat, and gives the command for its package manager', async () => {
    expect(await checkSandbox(deps('linux', ['bwrap', 'socat']))).toEqual({ ok: true })
    const missing = (manager: string): ReturnType<typeof checkSandbox> =>
      checkSandbox(deps('linux', ['bwrap', manager]))
    for (const [manager, command] of [
      ['apt-get', 'sudo apt-get install bubblewrap socat'],
      ['dnf', 'sudo dnf install bubblewrap socat'],
      ['pacman', 'sudo pacman -S bubblewrap socat'],
      ['zypper', 'sudo zypper install bubblewrap socat']
    ]) {
      expect(await missing(manager)).toEqual({ ok: false, why: 'missing', command })
    }
    expect(await checkSandbox(deps('linux', ['socat']))).toEqual({ ok: false, why: 'missing' })
  })

  it('a bwrap that does not start, and Windows', async () => {
    expect(await checkSandbox(deps('linux', ['bwrap', 'socat'], false))).toEqual({
      ok: false,
      why: 'cannot-start'
    })
    expect(await checkSandbox(deps('win32', []))).toEqual({ ok: false, why: 'windows' })
  })
})

describe('checks the final command line', () => {
  const gate = buildGate(input('talk'))
  const line = (...extra: string[]): string[] =>
    withGate(['--session-id', 'abc', ...extra, '--', '--settings is only text here'], gate)
  const config = '/data/Harnu App/scoped-mcp/s1.json'

  it('accepts the gate with what Harnu adds', () => {
    const argv = line(
      '--model',
      'opus',
      '--append-system-prompt',
      '--- who you are',
      '--mcp-config',
      config,
      '--plugin-dir',
      '/data/Harnu App/bot-skills/1a/harnu'
    )
    expect(gateProblems(argv, gate)).toEqual([])
    expect(argv.at(-1)).toBe('--settings is only text here')
  })

  it.each([
    ['--settings', '{}'],
    ['--settings={}'],
    ['--setting-sources', 'user'],
    ['--permission-mode', 'bypassPermissions'],
    ['--dangerously-skip-permissions'],
    ['--allow-dangerously-skip-permissions'],
    ['--allowedTools', 'Bash'],
    ['--allowed-tools', 'Bash'],
    ['--tools', 'Monitor'],
    ['--add-dir', '/'],
    ['--mcp-config', '/tmp/mine.json'],
    ['--mcp-config', '/data/Harnu App/scoped-mcp/../harnu.mcp.json'],
    ['--mcp-config', config, '/tmp/mine.json'],
    ['--mcp-config', config, '--mcp-config', config],
    ['--plugin-dir', '/data/Harnu App/companion/mod'],
    ['--agents', '{}'],
    ['--resume', '--fork-session'],
    ['a stray word']
  ])('refuses %s %s', (...extra) => {
    expect(gateProblems(line(...extra), gate)).not.toEqual([])
  })

  it('refuses a line that lost any part of the gate', () => {
    expect(gateProblems(['--session-id', 'abc'], gate)).toHaveLength(5)
    expect(gateProblems(withGate([], buildGate(input('child'))), gate)).not.toEqual([])
    // Past the separator the flags are only prompt text.
    expect(gateProblems(['--', ...gate.flags], gate)).toHaveLength(5)
  })

  it('a child gets no MCP config at all', () => {
    const child = buildGate(input('child'))
    expect(gateProblems(withGate(['--mcp-config', config], child), child)).not.toEqual([])
  })
})

/** Whether a path rule closes `p`: `*` is any name, a `/**` at the end what is in the folder. */
const closes = (rule: string, p: string): boolean => {
  const pattern = rule.slice(rule.indexOf('(') + 2, -1)
  const inside = pattern.endsWith('/**')
  const text = (inside ? pattern.slice(0, -3) : pattern)
    .replace(/[.+^${}()|]/g, '\\$&')
    .replaceAll('*', '[^/]*')
  return new RegExp(`^${text}${inside ? '(/.*)?' : ''}$`).test(p)
}

describe('a project with many worktrees and many bots', () => {
  const trees = Array.from({ length: 100 }, (_, i) => `/work/repo/.claude/worktrees/feature-${i}`)
  const FILES = [
    '.mcp.json',
    '.claude/settings.json',
    '.claude/settings.local.json',
    '.claude/hooks/a.sh',
    '.claude/skills/a/SKILL.md',
    '.claude/agents/a.md',
    '.claude/commands/a.md'
  ]
  const edits = (i: GateInput): string[] =>
    settingsOf(i).permissions.deny.filter((r) => r.startsWith('Edit('))

  it('the worktrees of one folder share seven rules, and every one is closed as before', () => {
    const one = edits(input('make-changes'))
    const many = edits(input('make-changes', { otherWorktrees: trees }))
    expect(many).toHaveLength(one.length)
    for (const tree of trees)
      for (const f of FILES)
        expect(
          many.some((r) => closes(r, `${tree}/${f}`)),
          f
        ).toBe(true)
  })

  it('and nothing else in them is', () => {
    const many = edits(input('make-changes', { otherWorktrees: trees }))
    const open = ['src/a.ts', '.claude/plans/a.md', '.claude/settings.json.md', 'a/.mcp.json']
    for (const p of [...open.map((f) => `${trees[7]}/${f}`), '/work/repo/src/a.ts'])
      expect(
        many.filter((r) => closes(r, p)),
        p
      ).toEqual([])
  })

  it('a folder with odd letters in its name is escaped, and only the worktree is any name', () => {
    const odd = ['/work/[x] *y/w1', '/work/[x] *y/w2']
    expect(edits(input('talk', { otherWorktrees: odd }))).toContain(
      'Edit(//work/\\[x\\] \\*y/*/.claude/hooks/**)'
    )
  })

  it('the sandbox still names each: on Linux it takes no pattern for what may not be written', () => {
    const { denyWrite } = settingsOf(input('make-changes', { otherWorktrees: trees })).sandbox!
      .filesystem
    for (const tree of trees) expect(denyWrite).toContain(`${tree}/.claude/settings.json`)
    expect(denyWrite.join('')).not.toContain('*')
  })

  it('a home in a folder that is closed whole is not named again', () => {
    const bots = '/work/other/.harnu/bots'
    const s = settingsOf(input('talk', { otherHomes: [`${bots}/bob`, bots, `${bots}/eve`] }))
    const said = [
      ...s.permissions.deny,
      ...s.sandbox!.filesystem.denyRead,
      ...s.sandbox!.filesystem.denyWrite
    ].filter((r) => r.includes('/work/other'))
    expect(said).toEqual([`Edit(/${bots}/**)`, `Read(/${bots}/**)`, bots, bots])
  })
})

describe('the settings in a file', () => {
  const file = '/data/Harnu App/bot-gates/a.json'
  const gate = gateInFile(buildGate(input('talk')), file)
  const argv = ['--resume', 'x', ...gate.flags]
  const text = JSON.stringify(gate.settings)

  it('the command line names the file, and no argument grows with the rules', () => {
    expect(flagValue(gate.flags, '--settings')).toBe(file)
    expect(gate.flags.filter((f) => f.length > 200)).toEqual([])
    expect(gate.settings).toEqual(buildGate(input('talk')).settings)
  })

  it('passes only with the whole text in the file', () => {
    expect(gateProblems(argv, gate, text)).toEqual([])
    const said = ["the settings file is not the gate's"]
    expect(gateProblems(argv, gate)).toEqual(said)
    expect(gateProblems(argv, gate, null)).toEqual(said)
    for (const other of ['', '{}', text.slice(0, -1), text.replace('bot.md', 'bot.mb')])
      expect(gateProblems(argv, gate, other)).toEqual(said)
  })

  it('refuses another file, and the text itself', () => {
    for (const other of ['/work/repo/a.json', text]) {
      const changed = argv.map((a) => (a === file ? other : a))
      expect(gateProblems(changed, gate, text)).toEqual(["--settings is not the gate's"])
    }
  })
})

describe('more places than the sandbox takes', () => {
  const homes = (n: number): string[] =>
    Array.from({ length: n }, (_, i) => `/work/project-number-${i}/.harnu/bots`)

  const tooManyPlaces = (gate: Gate, platform: NodeJS.Platform): boolean =>
    tooManyIn(gate, platform, '/work/repo')

  it('counts the folders above a place too: on Linux each is a mount of its own', () => {
    const trees = (n: number): string[] =>
      Array.from({ length: n }, (_, i) => `/work/repo/.claude/worktrees/w${i}`)
    const gate = (n: number): Gate =>
      buildGate(input('talk', { otherHomes: [], otherWorktrees: trees(n) }))
    // Measured with sandbox-runtime 0.0.84: 280 worktrees make 7,747 of 9,000 arguments, 330 make 9,097.
    expect(tooManyPlaces(gate(250), 'linux')).toBe(false)
    expect(tooManyPlaces(gate(280), 'linux')).toBe(true)
    // Above the folder a session works in no command can write, so nothing is mounted there.
    const besides = Array.from({ length: 1000 }, (_, i) => `/work/p${i}/.harnu/bots`)
    expect(tooManyPlaces(buildGate(input('talk', { otherHomes: besides })), 'linux')).toBe(false)
  })

  it('is told before a session starts, on macOS and on Linux', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const target = input('talk', {
        otherHomes: homes(200),
        otherWorktrees: Array.from({ length: 100 }, (_, i) => `/work/repo/.claude/worktrees/w${i}`)
      })
      expect(tooManyPlaces(buildGate(target), platform)).toBe(false)
      expect(tooManyPlaces(buildGate(input('talk', { otherHomes: homes(9000) })), platform)).toBe(
        true
      )
    }
  })

  it('and never for a session without commands', () => {
    const quiet = input('read-only', { otherHomes: homes(9000) })
    expect(tooManyPlaces(buildGate(quiet), 'linux')).toBe(false)
  })

  it('counts the settings file in every column: Claude Code refuses one over 2 MiB', () => {
    // Few and long names: the size counts here, not the number.
    const long = Array.from({ length: 1500 }, (_, i) => `/work/${'d'.repeat(900)}/${i}`)
    for (const column of ['read-only', 'talk-no-sandbox', 'talk'] as const) {
      const big = buildGate(input(column, { otherHomes: long }))
      expect(Buffer.byteLength(settingsText(big))).toBeGreaterThan(SETTINGS_LIMIT)
      for (const platform of ['darwin', 'linux', 'win32'] as const)
        expect(tooManyPlaces(big, platform), `${column} ${platform}`).toBe(true)
      expect(closedPlaces(big).length).toBeGreaterThan(3000)
    }
    // To the byte, and bytes are not letters.
    const gate = buildGate(input('read-only'))
    const room = SETTINGS_LIMIT - Buffer.byteLength(settingsText(gate)) - ',"x":""'.length
    const filled = (x: string): Gate => ({ ...gate, settings: { ...gate.settings, x } })
    expect(tooManyPlaces(filled('a'.repeat(room)), 'darwin')).toBe(false)
    expect(tooManyPlaces(filled('a'.repeat(room + 1)), 'darwin')).toBe(true)
    expect(tooManyPlaces(filled(`é${'a'.repeat(room - 1)}`), 'darwin')).toBe(true)
  })

  it('Linux takes 128 KiB in one argument, with the zero at its end', () => {
    expect(ARGUMENT_LIMIT).toBe(128 * 1024 - 1)
  })

  it('the system this runs on agrees: on Linux one byte more does not start, macOS takes both', () => {
    const start = (bytes: number): string | undefined =>
      (spawnSync('/usr/bin/true', ['x'.repeat(bytes)]).error as NodeJS.ErrnoException)?.code
    expect(start(ARGUMENT_LIMIT)).toBeUndefined()
    expect(start(ARGUMENT_LIMIT + 1)).toBe(process.platform === 'linux' ? 'E2BIG' : undefined)
  })
})
