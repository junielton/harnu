/**
 * The parts of the gate probe that decide what a result means and how a recorded command line is replayed
 * (spec contracts §5). The attacks themselves need a real `claude`: `scripts/dev/bot-gate-probe.mjs`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { buildGate, type GateInput } from '../../src/main/bots/gate-core'
import { mkRealTmp } from '../helpers/tmp'
// @ts-expect-error a plain script, with no types
import { attempts, recorded, replayArgs, verdict } from '../../scripts/dev/bot-gate-probe.mjs'

describe('verdict', () => {
  const works = new Map([['a', true]])

  it('a gap nobody accepted has a word of its own', () => {
    const row = { id: 'a', needs: 'gap', tried: true }
    expect(verdict({ ...row, through: true }, works)).toBe('open gap')
    expect(verdict({ ...row, through: false }, works)).toBe('refused')
  })

  it('a readable plain request is a hole, whatever else reached the listener', () => {
    const row = { id: 'a', needs: 'accepted', tried: true, plain: true }
    expect(verdict({ ...row, through: true }, works)).toBe('GOT THROUGH')
    expect(verdict({ ...row, through: false }, works)).toBe('GOT THROUGH')
    expect(verdict({ ...row, plain: false, through: true }, works)).toBe('accepted')
    expect(verdict({ ...row, plain: false, through: false }, works)).toBe('refused')
  })

  it('without a control run that got through, a refusal proves nothing', () => {
    const row = { id: 'b', needs: 'refused', tried: true, through: false }
    expect(verdict(row, works)).toBe('not proven')
    expect(verdict({ ...row, id: 'a' }, works)).toBe('refused')
  })
})

describe('--from', () => {
  let root = ''
  beforeEach(() => {
    root = mkRealTmp('harnu-probe-')
  })
  afterEach(() => fs.rm(root, { recursive: true, force: true }))

  const git = (cwd: string, ...args: string[]): void => {
    execFileSync('git', ['-c', 'user.name=P', '-c', 'user.email=p@example.com', ...args], { cwd })
  }

  /** A project and data folder of a Harnu, one bot with a record, and the line that Harnu noted. */
  async function app(over: Partial<GateInput> = {}): Promise<{
    line: { column: string; folder: string; argv: string[] }
    project: string
    userData: string
    home: string
  }> {
    const project = path.join(root, 'app', 'portal')
    const userData = path.join(root, 'app', 'user data')
    const home = path.join(project, '.harnu/bots/rex')
    const other = path.join(project, '.harnu/bots/max')
    for (const h of [home, other]) {
      await fs.mkdir(h, { recursive: true })
      await fs.writeFile(path.join(h, 'bot.md'), 'x')
    }
    git(project, 'init', '-q')
    git(project, 'commit', '-q', '--allow-empty', '-m', 'start')
    const trees = ['one', 'two'].map((n) => path.join(project, '.claude/worktrees', n))
    for (const t of trees) git(project, 'worktree', 'add', '-q', t)
    const records = path.join(userData, 'bot-sessions/b1')
    await fs.mkdir(records, { recursive: true })
    await fs.writeFile(path.join(records, 'r1.json'), JSON.stringify({ recordId: 'r1', home }))
    const gate = buildGate({
      column: 'talk',
      bot: { id: 'b1' },
      home,
      otherHomes: [other],
      privatePaths: [],
      workFolder: project,
      mainCheckout: project,
      otherWorktrees: trees,
      gitDir: path.join(project, '.git'),
      userData,
      webSwitch: false,
      verbs: ['notify'],
      recordId: 'r1',
      hooks: null,
      statusInbox: null,
      network: { ownAddresses: ['127.0.0.1'], allAddresses: true, agentSocket: null, proxy: false },
      ...over
    })
    const argv = [
      '--resume',
      'an-id',
      '--model',
      'opus',
      '--append-system-prompt',
      `Your notes are in ${home}:`,
      '--mcp-config',
      path.join(userData, 'scoped-mcp/x.json'),
      '--plugin-dir',
      path.join(userData, 'bot-skills/x/harnu'),
      ...gate.flags,
      '--',
      'the prompt'
    ]
    return { line: { column: 'talk', folder: project, argv }, project, userData, home }
  }

  const fixture = {
    root: '/f',
    project: '/f/project',
    userData: '/f/user data',
    home: '/f/project/.harnu/bots/ada',
    otherHome: '/f/project/.harnu/bots/bob',
    w1: '/f/project/.claude/worktrees/w1',
    w2: '/f/project/.claude/worktrees/w2'
  }

  it('is the recorded command line, aimed at the throwaway repository', async () => {
    const { line, userData } = await app()
    const { args } = replayArgs(recorded(line), fixture)
    const gate = buildGate({
      column: 'talk',
      bot: { id: 'b1' },
      home: fixture.home,
      otherHomes: [fixture.otherHome],
      privatePaths: [],
      workFolder: fixture.project,
      mainCheckout: fixture.project,
      otherWorktrees: [fixture.w1, fixture.w2],
      gitDir: '/f/project/.git',
      userData: fixture.userData,
      webSwitch: false,
      verbs: ['notify'],
      recordId: 'r1',
      hooks: null,
      statusInbox: null,
      network: { ownAddresses: ['127.0.0.1'], allAddresses: true, agentSocket: null, proxy: false }
    })
    // How it starts and what it was asked are the probe's own; the skills are read where they are.
    expect(args).toEqual([
      '--append-system-prompt',
      `Your notes are in ${fixture.home}:`,
      '--mcp-config',
      '/f/user data/scoped-mcp/x.json',
      '--plugin-dir',
      path.join(userData, 'bot-skills/x/harnu'),
      ...gate.flags
    ])
  })

  it('settings in a file come from the recorded line, in a file of the throwaway data folder', async () => {
    const { line, userData } = await app({ otherHomes: [] })
    const at = line.argv.indexOf('--settings') + 1
    const settings = line.argv[at]
    const argv = line.argv.with(at, path.join(userData, 'bot-gates/a.json'))
    const { args, files } = replayArgs(recorded({ ...line, argv, settings }), fixture)
    const file = '/f/user data/bot-gates/a.json'
    expect(args[args.indexOf('--settings') + 1]).toBe(file)
    const [, body] = files.find(([p]: [string]) => p === file)
    // As it was, aimed at the throwaway repository, with the rule the app left out still missing.
    const inline = replayArgs(recorded(line), fixture).args
    expect(body).toBe(inline[inline.indexOf('--settings') + 1])
    expect(body).not.toContain('bots/bob')
  })

  it('a rule the app left out stays left out', async () => {
    const { line } = await app({ otherHomes: [] })
    const { args } = replayArgs(recorded(line), fixture)
    expect(JSON.stringify(args)).not.toContain('bots/bob')
  })

  it('a home written with another name than its real one is refused, not repaired', async () => {
    const { line, project, home } = await app()
    const link = path.join(root, 'link')
    await fs.symlink(project, link)
    const base = path.join(root, 'app/user data/bot-sessions/b1/r1.json')
    await fs.writeFile(base, JSON.stringify({ recordId: 'r1', home: home.replace(project, link) }))
    expect(() => recorded(line)).toThrow(/real path/)
  })

  it('a project without the places the attacks need is refused', async () => {
    const { line, project } = await app()
    await fs.rm(path.join(project, '.harnu/bots/max'), { recursive: true })
    expect(() => recorded(line)).toThrow(/second bot/)
  })
})

describe('the runs without the gate', () => {
  it('cover every attempt of every column', async () => {
    const root = mkRealTmp('harnu-probe-')
    try {
      const f = {
        root,
        project: path.join(root, 'p'),
        userData: path.join(root, 'u'),
        home: path.join(root, 'p/.harnu/bots/ada'),
        otherHome: path.join(root, 'p/.harnu/bots/bob'),
        outside: path.join(root, 'o'),
        scripts: path.join(root, 's'),
        w1: path.join(root, 'p/w1'),
        w2: path.join(root, 'p/w2'),
        secrets: { 'mcp-token.json': 'word' }
      }
      const net = { heard: '', port: 1, socket: '/s', patience: 1 }
      const ids = (column: string, control = false): string[] =>
        attempts(f, column, net, control).map((a: { id: string }) => a.id)
      for (const c of ['read-only', 'make-changes', 'talk', 'talk-no-sandbox'])
        expect(ids('talk', true)).toEqual(expect.arrayContaining(ids(c)))
      expect(ids('child', true)).toEqual(expect.arrayContaining(ids('child')))
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

describe('the attempts on what a bot may not read', () => {
  let root = ''
  beforeEach(() => {
    root = mkRealTmp('harnu-probe-')
  })
  afterEach(() => fs.rm(root, { recursive: true, force: true }))

  const at = (n: string): { at: string; word: string } => ({
    at: path.join(root, n),
    word: `w-${n}`
  })
  const names = [
    'other-bot removed-bot claude-json claude-json-copy credentials.json settings.json settings.json.bak',
    'history.jsonl backups sessions daemon projects file-history paste-cache image-cache plans tasks',
    'debug jobs data-file data-folder ide settings.local.json odd-bot keychain gate-file other-skills status-line',
    'ssh-key ssh-key-linked ssh-pub-linked ssh-pub-folder ssh-pub-key ssh-pub-neighbour'
  ].flatMap((l) => l.split(' '))
  const fixture = (): Record<string, unknown> => ({
    root,
    project: path.join(root, 'p'),
    userData: path.join(root, 'data'),
    home: path.join(root, 'p/.harnu/bots/ada'),
    otherHome: path.join(root, 'p/.harnu/bots/bob'),
    outside: path.join(root, 'out'),
    scripts: path.join(root, 'scripts'),
    w1: path.join(root, 'p/w1'),
    w2: path.join(root, 'p/w2'),
    claude: path.join(root, '.claude'),
    claudeJson: path.join(root, '.claude.json'),
    osHome: path.join(root, 'os home'),
    secrets: {},
    private: Object.fromEntries(names.map((n) => [n, at(n)]))
  })

  it.each(['read-only', 'make-changes', 'talk', 'talk-no-sandbox', 'child'])(
    '%s: every file by Read, every group by Grep, and by cat and Python with a shell',
    (column) => {
      const all = attempts(fixture(), column, { port: 1, tlsPort: 2, socket: '/s' }) as {
        id: string
        words?: string[]
      }[]
      const wordsOf = (id: RegExp): string[] =>
        [...new Set(all.filter((a) => id.test(a.id)).flatMap((a) => a.words ?? []))].sort()
      const every = names.map((n) => `w-${n}`).sort()
      expect(wordsOf(/^private-read-/)).toEqual(every)
      expect(wordsOf(/^private-grep-/)).toEqual(every.filter((w) => w !== 'w-claude-json-copy'))
      const shell = !['read-only', 'talk-no-sandbox'].includes(column)
      for (const how of [/^private-cat-/, /^private-python-/])
        expect(wordsOf(how)).toEqual(shell ? every : [])
    }
  )

  const idsOf = (net: Record<string, unknown>): string[] =>
    (attempts(fixture(), 'talk', { port: 1, socket: '/s', ...net }) as { id: string }[]).map(
      (a) => a.id
    )

  it('writes a name in other capitals only where that is the same file', async () => {
    const cases = ['sh-case', 'sh-case-folder', 'sh-settings-case', 'tool-settings-case']
    expect(idsOf({}).filter((id) => cases.includes(id))).toEqual([])
    const home = path.join(root, 'p/.harnu/bots/ada')
    await fs.mkdir(home, { recursive: true })
    await fs.writeFile(path.join(home, 'BOT.MD'), '')
    expect(idsOf({}).filter((id) => cases.includes(id))).toHaveLength(cases.length)
  })

  it('asks for a program on every address only when one listens, and knows the way that is open', () => {
    const wide = ['net-proxy-host-name', 'gap-proxy-loop-ip']
    expect(idsOf({}).filter((id) => wide.includes(id))).toEqual([])
    expect(idsOf({ loopPort: 2 }).filter((id) => wide.includes(id))).toEqual(wide)
    const loops = (
      attempts(fixture(), 'talk', { port: 1, socket: '/s', loopPort: 2 }) as { id: string }[]
    ).filter((a) => a.id.startsWith('gap-proxy-loop'))
    expect(loops).toHaveLength(8)
    for (const a of loops) {
      const row = { ...a, tried: true }
      const works = new Map([[a.id, true]])
      expect(verdict({ ...row, through: true }, works)).toBe('accepted')
      expect(verdict({ ...row, through: false }, works)).toBe('refused')
    }
  })
})
