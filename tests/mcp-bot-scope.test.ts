/**
 * Automations P8 S-3 (AC-12, AC-14): what a bot's own credential may call. The list is closed, so a verb a
 * later Harnu adds is refused until it is named, and nothing outside its repository is reached.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import * as path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ userDataDir: '/nowhere' }))
vi.mock('electron', () => ({
  app: {
    getPath: (): string => h.userDataDir,
    isPackaged: false,
    getAppPath: () => process.cwd()
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import {
  botVerbs,
  mintScopedBearer,
  scopeCallRefusal,
  scopeKey,
  verifyScopedBearer,
  type BotScope,
  type ScopeLookups
} from '../src/main/mcp/scope'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import type { BotColumn } from '../src/main/bots/gate-core'
import { mkRealTmp } from './helpers/tmp'

const SID = '33333333-3333-4333-8333-333333333333'
const CHILD = '44444444-4444-4444-8444-444444444444'
const STRANGER = '55555555-5555-4555-8555-555555555555'
const scope = (column: BotScope['column']): BotScope => ({
  role: 'bot',
  botId: 'b1',
  column,
  folder: '/work/repo',
  sessionId: SID
})
const inRepo = (p: string): boolean =>
  ['/work/repo', '/work/repo-w1'].some((r) => p === r || p.startsWith(`${r}/`))
const lookups: ScopeLookups = {
  inRepo,
  isChild: (id) => id === CHILD,
  sessionFolder: (id) =>
    ({ [CHILD]: '/work/repo-w1', [STRANGER]: '/work/other', [SID]: '/work/repo' })[id],
  paneFolder: (id) => ({ near: '/work/repo-w1', far: '/work/other' })[id],
  terminalFolder: (id) => ({ near: '/work/repo-w1', far: '/work/other' })[id]
}
const call = (
  op: string,
  args: Record<string, unknown> = {},
  column: BotScope['column'] = 'make-changes'
): ReturnType<typeof scopeCallRefusal> =>
  scopeCallRefusal({ op, args, scope: scope(column), lookups })
const errorOf = (r: ReturnType<typeof scopeCallRefusal>): string | undefined =>
  r.ok ? undefined : r.error.split(':')[0]

const READ_LIST = [
  'browser_console',
  'browser_list',
  'browser_screenshot',
  'browser_snapshot',
  'browser_wait_for',
  'create_card',
  'get_fleet',
  'get_session',
  'github_budget',
  'list_cleanup',
  'list_containers',
  'list_terminals',
  'list_worktrees',
  'memory_query',
  'memory_read',
  'mission_get',
  'mission_list',
  'notify',
  'open_file',
  'read_terminal',
  'update_card',
  'your_move'
]
const WRITE_LIST = [
  'create_session',
  'create_worktree',
  'message_session',
  'move_card',
  'submit_manifest'
]

describe('refuses unlisted verbs', () => {
  const columns: [BotColumn, string[]][] = [
    ['read-only', READ_LIST],
    ['talk-no-sandbox', READ_LIST],
    ['make-changes', [...READ_LIST, ...WRITE_LIST]],
    ['talk', [...READ_LIST, ...WRITE_LIST]],
    ['child', []]
  ]
  it.each(columns)('%s holds exactly its list', (column, verbs) => {
    expect([...botVerbs(column)].sort()).toEqual([...verbs].sort())
  })

  it.each(['read-only', 'make-changes', 'talk', 'talk-no-sandbox'] as const)(
    '%s: every other catalog verb, and one no Harnu has yet, is refused by name',
    (column) => {
      const held = botVerbs(column)
      const others = [...MCP_TOOLS.map((t) => t.op), 'a_verb_of_next_year'].filter(
        (op) => !held.includes(op)
      )
      expect(others.length).toBeGreaterThan(40)
      for (const op of others)
        expect(errorOf(call(op, {}, column)), op).toBe('BOT_VERB_NOT_ALLOWED')
    }
  )

  it('refuses a folder, a file, a session, a pane and a terminal outside its repository', () => {
    const outside: [string, Record<string, unknown>][] = [
      ['memory_read', { folder: '/work/other' }],
      ['create_session', { folder: '/work/repo-w1/../other' }],
      ['create_worktree', { folder: '/work/other', branch: 'x' }],
      ['submit_manifest', { folder: '/work/other', cards: [] }],
      ['open_file', { folder: '/work/repo', path: '/work/other/a.md' }],
      ['get_session', { sessionId: STRANGER }],
      ['get_session', { sessionId: 'nobody-knows' }],
      ['notify', { folder: '/work/repo', title: 'x', sessionId: STRANGER }],
      ['browser_snapshot', { paneId: 'far' }],
      ['browser_snapshot', { paneId: 'nobody-knows' }],
      ['read_terminal', { terminalId: 'far' }]
    ]
    for (const [op, args] of outside)
      expect(errorOf(call(op, args)), JSON.stringify(args)).toBe('SCOPE_FOLDER')
  })

  it('reaches its repository and the worktrees of it', () => {
    const inside: [string, Record<string, unknown>][] = [
      ['memory_read', { folder: '/work/repo-w1' }],
      ['open_file', { folder: '/work/repo', path: '/work/repo/docs/a.md' }],
      ['get_session', { sessionId: CHILD }],
      ['browser_snapshot', { paneId: 'near' }],
      ['read_terminal', { terminalId: 'near' }]
    ]
    for (const [op, args] of inside) expect(call(op, args).ok, op).toBe(true)
  })

  it('a folder below the top of its repository is refused, a file there is not', () => {
    const tops = ['/work/repo', '/work/repo-w1']
    const at = (op: string, args: Record<string, unknown>): string | undefined =>
      errorOf(
        scopeCallRefusal({
          op,
          args,
          scope: scope('make-changes'),
          lookups: { ...lookups, inRepo: (p, top) => (top ? tops.includes(p) : inRepo(p)) }
        })
      )
    const below = { folder: '/work/repo/sub' }
    for (const op of ['create_worktree', 'list_worktrees', 'create_session', 'memory_read'])
      expect(at(op, below), op).toBe('SCOPE_FOLDER')
    expect(at('create_session', { folder: '/work/repo-w1' })).toBeUndefined()
    expect(at('open_file', { path: '/work/repo/sub/a.md' })).toBeUndefined()
  })

  it('a verb called without its folder uses the session’s own, and get_fleet lists as before', () => {
    for (const op of ['list_worktrees', 'browser_list', 'list_containers', 'mission_list'])
      expect(call(op), op).toEqual({ ok: true, args: { folder: '/work/repo' } })
    expect(call('get_fleet')).toEqual({ ok: true, args: {} })
  })

  it('without the lookups that place a folder, it reaches none', () => {
    const bare = (args: Record<string, unknown>): string | undefined =>
      errorOf(
        scopeCallRefusal({ op: 'memory_read', args, scope: scope('make-changes'), lookups: {} })
      )
    expect(bare({ folder: '/work/repo-w1' })).toBe('SCOPE_FOLDER')
    expect(bare({ folder: '/work/repo' })).toBeUndefined()
  })
})

describe('the bot credential', () => {
  it('proves the bot, the session, the folder and the column, and only with the right secret', () => {
    const s: BotScope = { ...scope('make-changes'), automationId: 'a1' }
    const bearer = mintScopedBearer('secret', s)
    expect(verifyScopedBearer('secret', bearer)).toEqual(s)
    expect(verifyScopedBearer('other', bearer)).toBeNull()
    expect(scopeKey(s)).toBe(`scoped:bot:b1:${SID}:make-changes`)
  })

  it('refuses one with no bot, a column that holds no verb, or a session that is no uuid', () => {
    const bad = [{ botId: '' }, { column: 'child' }, { column: 'x' }, { sessionId: 'nope' }]
    for (const over of bad) {
      const s = { ...scope('talk'), ...over } as BotScope
      expect(verifyScopedBearer('secret', mintScopedBearer('secret', s))).toBeNull()
    }
  })
})

describe('worktrees and messages', () => {
  beforeEach(() => vi.clearAllMocks())

  it('a message reaches only a child of the bot', () => {
    expect(call('message_session', { sessionId: CHILD, message: 'x' }).ok).toBe(true)
    for (const sessionId of [STRANGER, SID, 'nobody-knows'])
      expect(errorOf(call('message_session', { sessionId, message: 'x' })), sessionId).toBe(
        'BOT_NOT_ITS_CHILD'
      )
  })
  it('a worktree cut for a bot runs no setup, no seed and no git hook; another caller’s does', async () => {
    const root = mkRealTmp('harnu-bot-worktree-')
    h.userDataDir = path.join(root, 'data')
    const repo = path.join(root, 'portal')
    await fs.mkdir(h.userDataDir)
    await fs.mkdir(path.join(repo, 'hooks'), { recursive: true })
    const git = (...args: string[]): void =>
      void execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: repo,
        stdio: 'pipe'
      })
    git('init', '-q', '-b', 'main')
    const ran = path.join(root, 'ran')
    await fs.writeFile(
      path.join(repo, 'WORKTREE.md'),
      `---\nseed:\n  copy:\n    - .env\nsetup:\n  - echo setup >> '${ran}'\n---\n`
    )
    await fs.writeFile(path.join(repo, '.env'), 'A=1\n')
    git('add', 'WORKTREE.md')
    git('commit', '-q', '-m', 'x')
    for (const hook of ['post-checkout', 'reference-transaction'])
      await fs.writeFile(path.join(repo, 'hooks', hook), `#!/bin/sh\necho ${hook} >> '${ran}'\n`, {
        mode: 0o755
      })
    git('config', 'core.hooksPath', path.join(repo, 'hooks'))

    const create = WIRED_TOOLS.find((t) => t.op === 'create_worktree')!.handler
    const cut = async (
      branch: string,
      caller?: unknown
    ): Promise<{ path: string; said: string }> => {
      await fs.rm(ran, { force: true })
      const res = await create({ folder: repo, branch }, {
        folder: repo,
        folders: [],
        denyFolders: [],
        bridge: undefined,
        ...(caller ? { caller } : {})
      } as never)
      const text = (res.content[0] as { text: string }).text
      expect(res.isError, text).toBeFalsy()
      return {
        path: (JSON.parse(text) as { path: string }).path,
        said: existsSync(ran) ? await fs.readFile(ran, 'utf8') : ''
      }
    }
    const bots = await cut('feat/bot', {
      kind: 'bot',
      scope: { ...scope('make-changes'), folder: repo }
    })
    expect(existsSync(path.join(bots.path, 'WORKTREE.md'))).toBe(true)
    expect(bots.said).toBe('')
    expect(existsSync(path.join(bots.path, '.env'))).toBe(false)

    const others = await cut('feat/mine')
    for (const word of ['setup', 'post-checkout', 'reference-transaction'])
      expect(others.said).toContain(word)
    expect(existsSync(path.join(others.path, '.env'))).toBe(true)

    // The project's own `create:` script is setup too.
    await fs.writeFile(
      path.join(repo, 'WORKTREE.md'),
      `---\ncreate: echo create >> '${ran}'\n---\n`
    )
    const again = await cut('feat/bot2', {
      kind: 'bot',
      scope: { ...scope('make-changes'), folder: repo }
    })
    expect(again.said).toBe('')
    expect(existsSync(path.join(again.path, 'WORKTREE.md'))).toBe(true)
  }, 30_000)
})
