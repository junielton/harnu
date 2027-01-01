/**
 * T545 F5 (ac-8, ac-9): Harnu never makes Codex trust a folder. Before a new session that could write,
 * a second Codex with a home of its own says whether the operator trusts the folder. Through the
 * adapter, against a scripted Codex (`fakes/codex-trust.ts`) and real folders.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import { codexProber, fakeCodexAdapter, tick } from './helpers/codex-harness'
import { FakeCodex, type FakeCall, type FakeServer } from './fakes/codex-server'
import { TrustWorld } from './fakes/codex-trust'
import type { AgentAdapter, LaunchRequest } from '../src/shared/agent-adapter'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))

let root: string
let ud: string
let codex: FakeCodex
let world: TrustWorld
let adapter: AgentAdapter
let logged: string[]
let events: unknown[]

async function setup(over: Parameters<typeof fakeCodexAdapter>[1] = {}): Promise<void> {
  logged = []
  events = []
  const line = (m: string): void => void logged.push(m)
  adapter = fakeCodexAdapter(codex, { trust: undefined, ...over })
  await adapter.start({
    emit: (e) => events.push(e),
    dataDir: ud,
    log: { info: line, warn: line, error: line },
    runFile: async () => ({ stdout: '', stderr: '' }),
    servers: codex.servers
  })
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(realTmpdir(), 'codex-trust-')))
  ud = join(root, 'ud')
  mkdirSync(join(ud, 'codex'), { recursive: true })
  codex = new FakeCodex()
  world = new TrustWorld(codex)
  await setup()
})
afterEach(async () => {
  await adapter.dispose()
  rmSync(root, { recursive: true, force: true })
})

const dir = (name: string, ...inside: string[]): string => {
  const path = join(root, name)
  mkdirSync(path, { recursive: true })
  for (const i of inside) mkdirSync(join(path, i), { recursive: true })
  return path
}
const req = (cwd: string, over: Partial<LaunchRequest> = {}): LaunchRequest => ({
  harnuSessionId: 'row-1',
  cwd,
  posture: 'ask',
  ...over
})
const launch = (cwd: string, over: Partial<LaunchRequest> = {}) => adapter.launch(req(cwd, over))
const refusal = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => {
      throw new Error('it started')
    },
    (err: Error) => err.message
  )
const second = (s: FakeServer): boolean => s.spec.process.env.CODEX_HOME !== undefined
const seconds = (): FakeServer[] => codex.started.filter(second)
const starts = (): number =>
  codex.started
    .filter((s) => !second(s))
    .flatMap((s) => s.methods())
    .filter((m) => m === 'thread/start').length
/** What is Harnu's to keep there: the list of `saved-settings.ts`. */
const leftovers = (): string[] =>
  readdirSync(join(ud, 'codex')).filter((f) => f !== 'saved-settings.json')
/** Nothing runs and nothing is left. */
const allGone = async (): Promise<void> => {
  await vi.waitFor(() => expect(codex.live()).toEqual([]))
  await vi.waitFor(() => expect(leftovers()).toEqual([]))
}

const RUN_CODEX = /run "codex" once/
const CANNOT_TELL = /could not find out whether Codex CLI trusts/
const NO_METHOD = /cannot check .* with this Codex CLI/

describe('a new session that could write', () => {
  it.each(['ask', 'bypass'] as const)('starts in a trusted repository (%s)', async (posture) => {
    const repo = dir('repo')
    world.folders.set(repo, { project: repo })
    world.list = { [repo]: 'trusted' }
    await launch(repo, { posture })
    expect(starts()).toBe(1)
    expect(seconds()).toHaveLength(1)
  })

  it('starts in a worktree of a trusted repository, wherever it is', async () => {
    const [repo, wt] = [dir('repo'), dir('elsewhere/wt')]
    world.folders.set(wt, { project: repo })
    world.list = { [repo]: 'trusted' }
    await launch(wt)
    expect(starts()).toBe(1)
  })

  it.each(['ask', 'bypass'] as const)(
    'is not started where Codex does not trust the repository, and the message names it (%s)',
    async (posture) => {
      const [repo, wt] = [dir('repo'), dir('wt')]
      world.folders.set(wt, { project: repo })
      const said = await refusal(launch(wt, { posture }))
      expect(said).toMatch(RUN_CODEX)
      expect(said).toContain(repo)
      expect(said).not.toContain(wt)
      expect(starts()).toBe(0)
      expect(events).toEqual([])
      await allGone()
    }
  )

  it('is not started where the repository has settings of its own, and they are never loaded', async () => {
    const [repo, wt] = [dir('repo'), dir('wt', '.codex')]
    world.folders.set(wt, { project: repo, codex: true })
    const said = await refusal(launch(wt))
    expect(said).toMatch(RUN_CODEX)
    expect(said).toContain(repo)
    expect(world.asked.filter((a) => a.loadedProject)).toEqual([])
  })

  it.each([
    { sandbox: 'readOnly', approvalPolicy: 'on-request' },
    { sandbox: 'dangerFullAccess', approvalPolicy: 'never' }
  ])(
    'starts in a trusted repository whose own settings say $sandbox, without loading them elsewhere',
    async (projectAnswer) => {
      const repo = dir('repo', '.codex')
      world.folders.set(repo, { project: repo, codex: true })
      world.list = { [repo]: 'trusted' }
      world.projectAnswer = projectAnswer
      await launch(repo)
      expect(starts()).toBe(1)
      // Its MCP programs would start in the second Codex too.
      expect(world.asked.filter((a) => a.loadedProject)).toEqual([])
    }
  )

  it.each([[false], [true]])(
    'is not started where the folder is marked untrusted; running codex would not help (.codex: %s)',
    async (own) => {
      const [repo, wt] = [dir('repo'), dir('wt', ...(own ? ['.codex'] : []))]
      world.folders.set(wt, { project: repo, codex: own })
      world.list = { [repo]: 'untrusted' }
      const said = await refusal(launch(wt))
      expect(said).toMatch(/untrusted/)
      expect(said).toContain(repo)
      expect(said).not.toMatch(RUN_CODEX)
      expect(starts()).toBe(0)
    }
  )

  it('names the folder that is marked, where that is a worktree and not its repository', async () => {
    const [repo, wt] = [dir('repo'), dir('wt')]
    world.folders.set(wt, { project: repo })
    world.list = { [repo]: 'trusted', [wt]: 'untrusted' }
    const said = await refusal(launch(wt))
    expect(said).toMatch(/untrusted/)
    expect(said).toContain(wt)
    expect(said).not.toContain(repo)
  })

  it('is not started where an entry without a level hides the trusted repository', async () => {
    const repo = dir('repo')
    const cwd = dir('repo/pkg')
    world.folders.set(cwd, { project: repo })
    world.list = { [cwd]: null, [repo]: 'trusted' }
    await refusal(launch(cwd))
    expect(starts()).toBe(0)
  })

  it('is not started where the list has the repository without a level', async () => {
    const repo = dir('repo')
    world.folders.set(repo, { project: repo })
    world.list = { [repo]: null }
    expect(await refusal(launch(repo))).toMatch(RUN_CODEX)
    expect(starts()).toBe(0)
  })

  describe('a trusted folder in between, or a trusted worktree, is not the repository', () => {
    /** A start in `at` of `repo`, below `mid`, whose `.codex` is the only one that counts. */
    const below = (over: { at?: string; root?: string } = {}) => {
      const repo = dir('repo')
      const mid = over.root ?? dir('repo/pkg', '.codex')
      const cwd = dir(over.at ?? 'repo/pkg/deep')
      world.folders.set(cwd, { project: repo, above: [mid], root: over.root })
      return { repo, mid, cwd }
    }
    /** No second Codex loaded the settings of the part that is trusted. */
    const noneLoaded = (): void => expect(world.asked.filter((a) => a.loadedProject)).toEqual([])

    it.each(['ask', 'bypass'] as const)(
      'is not started where the repository is not trusted; the message names it (%s)',
      async (posture) => {
        const { repo, mid, cwd } = below()
        world.list = { [mid]: 'trusted' }
        const said = await refusal(launch(cwd, { posture }))
        expect(said).toMatch(RUN_CODEX)
        expect(said).toContain(repo)
        expect(said).not.toContain(mid)
        expect(starts()).toBe(0)
        noneLoaded()
        await allGone()
      }
    )

    it('is not started where that is a worktree trusted by an entry of its own', async () => {
      const wt = dir('wt', '.codex')
      const { repo, cwd } = below({ root: wt, at: 'wt/deep' })
      world.list = { [wt]: 'trusted' }
      const said = await refusal(launch(cwd))
      expect(said).toMatch(RUN_CODEX)
      expect(said).toContain(repo)
      expect(said).not.toContain(wt)
      expect(starts()).toBe(0)
      noneLoaded()
    })

    it.each(['ask', 'bypass'] as const)(
      'is not started where the repository is marked untrusted; the message says so (%s)',
      async (posture) => {
        const { repo, mid, cwd } = below()
        world.list = { [mid]: 'trusted', [repo]: 'untrusted' }
        const said = await refusal(launch(cwd, { posture }))
        expect(said).toMatch(/mark .* as untrusted/)
        expect(said).toContain(repo)
        expect(said).not.toContain(mid)
        expect(starts()).toBe(0)
        noneLoaded()
      }
    )

    it('is not started where the answer is trusted though Codex was given no trust to go by', async () => {
      const { mid, cwd } = below()
      world.list = { [mid]: 'trusted' }
      world.twist = (c, answer) =>
        c.method === 'thread/start' && c.params.cwd === cwd
          ? { ...(answer as object), sandbox: { type: 'workspaceWrite' } }
          : answer
      expect(await refusal(launch(cwd))).toMatch(CANNOT_TELL)
      expect(starts()).toBe(0)
    })

    it('is not started where the folder itself is marked untrusted', async () => {
      const { repo, mid, cwd } = below()
      world.list = { [mid]: 'trusted', [repo]: 'trusted', [cwd]: 'untrusted' }
      expect(await refusal(launch(cwd))).toContain(cwd)
      expect(starts()).toBe(0)
      noneLoaded()
    })

    it('with no posture of Harnu’s, the trusted part’s own settings can make it write', async () => {
      const { repo, mid, cwd } = below()
      world.list = { [mid]: 'trusted' }
      await launch(cwd, { posture: undefined })
      expect(starts()).toBe(1)
      await adapter.release({ harnuSessionId: 'row-1' })
      world.settings = { sandbox_mode: 'workspace-write' }
      expect(await refusal(launch(cwd, { posture: undefined }))).toContain(repo)
      expect(starts()).toBe(1)
    })

    it.each([['left out'], ['untrusted']])(
      'is not started in a trusted folder where the .codex above it is not (%s); the message says which',
      async (level) => {
        const repo = dir('repo', '.codex')
        const cwd = dir('repo/pkg')
        world.folders.set(cwd, { project: repo, above: [repo] })
        world.list = { [cwd]: 'trusted', ...(level === 'untrusted' ? { [repo]: level } : {}) }
        const said = await refusal(launch(cwd))
        expect(said).not.toMatch(/Try again/)
        expect(said).toContain(`[projects.${JSON.stringify(repo)}]`)
        expect(said).not.toContain(cwd)
        expect(starts()).toBe(0)
        noneLoaded()
      }
    )

    it.each<[string, (o: { repo: string; mid: string; cwd: string }) => TrustWorld['list']]>([
      ['the repository', ({ repo }) => ({ [repo]: 'trusted' })],
      ['both', ({ repo, mid }) => ({ [repo]: 'trusted', [mid]: 'trusted' })],
      ['the folder itself', ({ mid, cwd }) => ({ [mid]: 'trusted', [cwd]: 'trusted' })],
      [
        'the folder itself, in a repository marked untrusted',
        ({ repo, mid, cwd }) => ({ [repo]: 'untrusted', [mid]: 'trusted', [cwd]: 'trusted' })
      ]
    ])('starts where %s is trusted', async (_, list) => {
      const at = below()
      world.list = list(at)
      await launch(at.cwd)
      expect(starts()).toBe(1)
      noneLoaded()
    })

    it('starts in a worktree of a trusted repository that has settings of its own', async () => {
      const wt = dir('wt', '.codex')
      const { repo, cwd } = below({ root: wt, at: 'wt/deep' })
      world.folders.set(wt, { project: repo, codex: true })
      world.list = { [repo]: 'trusted' }
      await launch(wt)
      await launch(cwd, { harnuSessionId: 'row-2' })
      expect(starts()).toBe(2)
      noneLoaded()
    })
  })

  it.each([
    ['the subfolder', ['pkg'], [null, 'left out']],
    ['the root', ['.'], ['left out', null]],
    ['two of three', ['.', 'pkg'], ['left out', null, 'left out']]
  ])(
    'is not started where only a part of the .codex folders is trusted; the message says which is not (%s)',
    async (_, names, reasons) => {
      const repo = dir('repo', '.codex', 'pkg/.codex', 'mid/.codex')
      const cwd = join(repo, 'pkg')
      const at = reasons.length === 2 ? ['.', 'pkg'] : ['.', 'mid', 'pkg']
      // The operator's Codex sees the same folders.
      const above = at.filter((n) => n !== 'pkg').map((n) => join(repo, n))
      world.folders.set(cwd, { project: repo, codex: true, above })
      world.twist = (c, a) =>
        c.method === 'config/read' && c.params.cwd === cwd
          ? {
              ...(a as object),
              layers: reasons.map((disabledReason, i) => ({
                name: { type: 'project', dotCodexFolder: join(repo, at[i], '.codex') },
                disabledReason
              }))
            }
          : a
      const said = await refusal(launch(cwd))
      expect(said).not.toMatch(/Try again/)
      expect(said).not.toMatch(RUN_CODEX)
      expect(said).toMatch(/config\.toml/)
      for (const name of names)
        expect(said).toContain(`[projects.${JSON.stringify(join(repo, name))}]`)
      expect(said.match(/\[projects\./g)).toHaveLength(names.length)
      expect(starts()).toBe(0)
      // Asking on would load the settings of the part that is trusted.
      expect(world.asked.filter((a) => a.cwd === cwd)).toEqual([])
      await allGone()
    }
  )

  it('starts in a folder with nothing to trust: no git, no .codex', async () => {
    const plain = dir('plain')
    world.folders.set(plain, { project: null })
    await launch(plain)
    expect(starts()).toBe(1)
  })

  it('is not started in a folder without git that has a .codex, also through a link', async () => {
    const plain = dir('plain', '.codex')
    symlinkSync(plain, join(root, 'link'))
    for (const cwd of [plain, join(root, 'link')]) {
      const said = await refusal(launch(cwd))
      expect(said).toMatch(RUN_CODEX)
      expect(said).toContain(plain)
    }
    expect(starts()).toBe(0)
  })

  it('starts in the folder that has the home of Codex itself in it, unless that is a repository', async () => {
    const home = dir('home', '.codex')
    world.folders.set(home, { project: home, codex: 'second-only' })
    await launch(home)
    expect(starts()).toBe(1)
    await adapter.release({ harnuSessionId: 'row-1' })
    mkdirSync(join(home, '.git'))
    writeFileSync(join(home, '.git/HEAD'), 'ref: refs/heads/main\n')
    expect(await refusal(launch(home))).toMatch(RUN_CODEX)
    expect(world.asked.filter((a) => a.loadedProject)).toEqual([])
  })
})

describe('with `project_root_markers` in Codex’s settings, outside git', () => {
  const ENTRY = (folder: string): string => `[projects.${JSON.stringify(folder)}]`
  beforeEach(() => void (world.settings = { project_root_markers: ['.git', '.hg'] }))
  /** A folder with `.hg`, and one below it. */
  const marked = (...inside: string[]) => {
    const top = dir('top', '.hg', ...inside)
    const below = dir('top/pkg')
    world.folders.set(top, { project: null, hg: top, codex: inside.includes('.codex') })
    world.folders.set(below, {
      project: null,
      hg: top,
      codex: inside.includes('pkg/.codex'),
      above: inside.includes('.codex') ? [top] : []
    })
    return { top, below }
  }
  /** What the second Codex had for its settings, at the last start. */
  let wrote: string[]
  beforeEach(() => {
    wrote = []
    world.twist = (c, a) => {
      const file = join(c.server.spec.process.env.CODEX_HOME, 'config.toml')
      wrote.push(readFileSync(file, 'utf8'))
      return a
    }
  })

  const wishes: Array<[string, Partial<LaunchRequest>, Record<string, unknown>]> = [
    ['ask', {}, {}],
    ['bypass', { posture: 'bypass' }, {}],
    ['their own', { posture: undefined }, { sandbox_mode: 'workspace-write' }]
  ]
  it.each(wishes)('is not started where the folder has a marker (%s)', async (_, over, own) => {
    Object.assign(world.settings, own)
    const { top } = marked()
    const said = await refusal(launch(top, over))
    expect(said).toMatch(RUN_CODEX)
    expect(said).toContain(top)
    expect(starts()).toBe(0)
    await allGone()
  })

  it.each(wishes)(
    'is not started below a marker, and the message names the entry that helps (%s)',
    async (_, over, own) => {
      Object.assign(world.settings, own)
      const { top, below } = marked()
      for (const list of [{}, { [top]: 'trusted' }, { [top]: 'untrusted' }]) {
        world.list = list
        const said = await refusal(launch(below, over))
        expect(said).toContain(ENTRY(below))
        // Codex would ask about the folder with the marker there, or not at all.
        expect(said).not.toMatch(RUN_CODEX)
        expect(said).not.toContain(ENTRY(top))
      }
      expect(starts()).toBe(0)
      world.list = { [below]: 'trusted' }
      await launch(below, over)
      expect(starts()).toBe(1)
    }
  )

  it.each([[['.codex']], [['pkg/.codex']], [['.codex', 'pkg/.codex']]])(
    'is not started below a trusted marker where there are settings too, and none is loaded (%s)',
    async (inside) => {
      const { top, below } = marked(...inside)
      world.list = { [top]: 'trusted' }
      expect(await refusal(launch(below))).toContain(ENTRY(below))
      expect(starts()).toBe(0)
      expect(world.asked.filter((a) => a.loadedProject)).toEqual([])
    }
  )

  it('names every entry it takes where a .codex above it is not trusted either', async () => {
    const { top, below } = marked('.codex', 'pkg/.codex')
    const said = await refusal(launch(below))
    expect(said.match(/\[projects\.".*?"\]/g)).toEqual([ENTRY(below), ENTRY(top)])
    world.list = { [below]: 'trusted', [top]: 'trusted' }
    await launch(below)
    expect(starts()).toBe(1)
  })

  it('starts where Codex saves nothing: no marker, a trusted folder, an empty list', async () => {
    await launch(dir('plain'))
    const { top, below } = marked()
    world.list = { [top]: 'trusted' }
    await launch(top, { harnuSessionId: 'row-2' })
    world.list = {}
    world.settings = { project_root_markers: [] }
    await launch(below, { harnuSessionId: 'row-3' })
    expect(wrote.at(-1)).toMatch(/^project_root_markers = \[\]\n/)
    expect(starts()).toBe(3)
  })

  it('goes by the setting as it is at each start, and the control question goes without it', async () => {
    const { top } = marked()
    expect(await refusal(launch(top))).toMatch(RUN_CODEX)
    const has = wrote.map((w) => w.startsWith('project_root_markers = [".git",".hg"]\n'))
    // A marker above Harnu's data would change what the control question shows.
    expect(has.slice(0, 4)).toEqual([false, false, false, false])
    expect(has.slice(4)).toEqual(has.slice(4).map(() => true))
    expect(has.length).toBeGreaterThan(4)
    world.settings = {}
    await launch(top)
    expect(starts()).toBe(1)
    world.settings = { project_root_markers: ['.hg'] }
    expect(await refusal(launch(top, { harnuSessionId: 'row-2' }))).toMatch(RUN_CODEX)
    world.twist = (c, a) =>
      c.method === 'thread/start' && String(c.params.cwd).endsWith('/control')
        ? { ...(a as object), sandbox: { type: 'workspaceWrite' } }
        : a
    expect(await refusal(launch(top, { harnuSessionId: 'row-3' }))).toMatch(NO_METHOD)
  })

  it('goes by the operator’s setting, never by the one of a project they trust', async () => {
    const { top, below } = marked('.codex')
    world.list = { [top]: 'trusted' }
    world.projectMarkers = ['other']
    expect(await refusal(launch(below))).toContain(ENTRY(below))
    world.settings = {}
    world.projectMarkers = ['.hg']
    await launch(below)
    expect(starts()).toBe(1)
    expect(wrote.at(-1)).not.toContain('project_root_markers')
  })

  it('hands on any name as it is', async () => {
    world.settings = { project_root_markers: ['a"b\\c', 'd\u007f', 'ü'] }
    await launch(dir('plain'))
    expect(wrote.at(-1)).toMatch(/^project_root_markers = \["a\\"b\\\\c","d\\u007f","ü"\]\n/)
  })

  it('goes by the highest settings that have it: the operator’s before those for every user', async () => {
    const { top } = marked()
    const layer = (type: string, names?: string[]): unknown => ({
      name: { type, file: `/x/${type}.toml` },
      config: names ? { project_root_markers: names } : {},
      disabledReason: null
    })
    const was = codex.scripted('config/read')
    const start = async (layers: unknown[], row: string): Promise<string> => {
      codex.on('config/read', (c) =>
        world.isSecond(c) ? was(c) : c.reply({ config: { projects: null }, layers })
      )
      return launch(top, { harnuSessionId: row }).then(
        () => 'started',
        (e: Error) => e.message
      )
    }
    expect(await start([layer('user', []), layer('system', ['.hg'])], 'row-1')).toBe('started')
    expect(await start([layer('user', ['.hg']), layer('system', [])], 'row-2')).toMatch(RUN_CODEX)
    expect(await start([layer('user'), layer('system', ['.hg'])], 'row-3')).toMatch(RUN_CODEX)
  })

  it('says that the settings cannot be read, where they cannot', async () => {
    const { top } = marked()
    const bad = [
      (c: FakeCall) => c.fail('/x/config.toml:1:24: invalid type: string "secret"'),
      ...['.hg', [1], { a: 1 }].map((value) => (c: FakeCall) => {
        const user = { name: { type: 'user' }, config: { project_root_markers: value } }
        c.reply({ config: { projects: null }, layers: [user] })
      })
    ]
    const was = codex.scripted('config/read')
    for (const [i, answer] of bad.entries()) {
      codex.on('config/read', (c) => (world.isSecond(c) ? was(c) : answer(c)))
      const said = await refusal(launch(top, { harnuSessionId: `row-${i}` }))
      expect(said).toMatch(/settings cannot be read/)
      expect(said).not.toMatch(/Try again|secret/)
    }
    expect(starts()).toBe(0)
    expect(logged.join('\n')).not.toContain('secret')
  })

  it('changes nothing in a repository', async () => {
    const repo = dir('repo', '.git', 'sub/.hg')
    writeFileSync(join(repo, '.git/HEAD'), 'ref: refs/heads/main\n')
    const [sub, deep] = [join(repo, 'sub'), dir('repo/sub/deep')]
    for (const cwd of [sub, deep]) {
      world.list = {}
      const said = await refusal(launch(cwd))
      expect(said).toMatch(RUN_CODEX)
      expect(said).toContain(`${repo} yet`)
      world.list = { [repo]: 'trusted' }
      await launch(cwd)
      await adapter.release({ harnuSessionId: 'row-1' })
    }
    expect(starts()).toBe(2)
    expect(wrote.filter((w) => w.includes('project_root_markers'))).toEqual([])
  })

  it('changes nothing in a worktree, whose `.git` is a file', async () => {
    const repo = dir('repo')
    const sub = dir('elsewhere/wt/sub/.hg').replace(/\/\.hg$/, '')
    writeFileSync(join(root, 'elsewhere/wt/.git'), `gitdir: ${repo}/.git/worktrees/wt\n`)
    world.folders.set(sub, { project: repo, root: join(root, 'elsewhere/wt') })
    expect(await refusal(launch(sub))).toContain(`${repo} yet`)
    world.list = { [repo]: 'trusted' }
    await launch(sub)
    expect(starts()).toBe(1)
    expect(wrote.filter((w) => w.includes('project_root_markers'))).toEqual([])
  })

  it.each([[[]], [['config']], [['objects', 'refs']]])(
    'a `.git` folder without a HEAD is no repository, so a marker counts there (%s)',
    async (inside) => {
      const top = dir('top', '.hg', '.git', ...inside.map((i) => `.git/${i}`))
      const below = dir('top/pkg')
      const said = await refusal(launch(top))
      expect(said).toMatch(RUN_CODEX)
      expect(said).toContain(top)
      for (const list of [{}, { [top]: 'trusted' }]) {
        world.list = list
        expect(await refusal(launch(below))).toContain(ENTRY(below))
      }
      expect(starts()).toBe(0)
      world.list = { [below]: 'trusted' }
      await launch(below)
      expect(starts()).toBe(1)
    }
  )

  it('Codex’s own home beside a `.git` folder without a HEAD starts, as Codex saves nothing there', async () => {
    const home = dir('home', '.codex', '.git')
    world.codexHome = home
    await launch(home)
    world.settings = {}
    await launch(home, { harnuSessionId: 'row-2' })
    expect(starts()).toBe(2)
    writeFileSync(join(home, '.git/HEAD'), 'ref: refs/heads/main\n')
    world.settings = { project_root_markers: ['.hg'] }
    expect(await refusal(launch(home, { harnuSessionId: 'row-3' }))).toMatch(RUN_CODEX)
  })

  it('the folder that has Codex’s own home in it needs trust only with a marker', async () => {
    const home = dir('home', '.codex', 'x')
    world.folders.set(home, { project: null, codex: 'second-only' })
    await launch(home)
    expect(starts()).toBe(1)
    dir('home', '.hg')
    world.folders.set(home, { project: null, hg: home, codex: 'second-only' })
    expect(await refusal(launch(home, { harnuSessionId: 'row-2' }))).toMatch(RUN_CODEX)
    world.list = { [home]: 'trusted' }
    await launch(home, { harnuSessionId: 'row-3' })
    world.list = {}
    world.settings = { project_root_markers: [] }
    await launch(home, { harnuSessionId: 'row-4' })
    expect(starts()).toBe(3)
    expect(world.asked.filter((a) => a.loadedProject)).toEqual([])
  })
})

describe('below the folder that has Codex’s own home in it, with a marker there', () => {
  const below = (own: boolean) => {
    const home = dir('home', '.codex', '.hg')
    const cwd = dir('home/x', ...(own ? ['.codex'] : []))
    world.settings = { project_root_markers: ['.hg'] }
    world.folders.set(cwd, { project: null, hg: home, codex: own, above: [home], home })
    return { home, cwd }
  }
  const noneLoaded = (): void => expect(world.asked.filter((a) => a.loadedProject)).toEqual([])

  it.each([[false], [true]])(
    'only the folder itself has to be trusted (settings of its own: %s)',
    async (own) => {
      const { home, cwd } = below(own)
      for (const list of [{}, { [home]: 'trusted' }]) {
        world.list = list
        const said = await refusal(launch(cwd))
        expect(said).toContain(`[projects.${JSON.stringify(cwd)}]`)
        expect(said).not.toContain(`[projects.${JSON.stringify(home)}]`)
      }
      expect(starts()).toBe(0)
      world.list = { [cwd]: 'trusted' }
      await launch(cwd)
      world.list = { [cwd]: 'trusted', [home]: 'trusted' }
      await launch(cwd, { harnuSessionId: 'row-2' })
      expect(starts()).toBe(2)
      noneLoaded()
    }
  )

  it('a .codex of a project is not taken for it, where the session starts through a link', async () => {
    const { home, cwd } = below(true)
    world.folders.set(cwd, { project: null, hg: home, codex: true, above: [home] })
    world.list = { [cwd]: 'trusted' }
    symlinkSync(home, join(root, 'link'))
    const link = join(root, 'link/x')
    const above = [join(root, 'link')]
    world.folders.set(link, { project: null, hg: join(root, 'link'), codex: true, above })
    expect(await refusal(launch(link))).toContain(`[projects.${JSON.stringify(home)}]`)
    expect(starts()).toBe(0)
  })
})

describe('with no posture of Harnu’s, Codex’s own settings decide', () => {
  const cases: Array<[string, Record<string, unknown>, boolean]> = [
    ['workspace-write', { sandbox_mode: 'workspace-write' }, false],
    ['full access', { sandbox_mode: 'danger-full-access' }, false],
    ['a permission profile', { default_permissions: ':workspace' }, false],
    [
      'a profile beside read-only',
      { sandbox_mode: 'read-only', default_permissions: 'mine' },
      false
    ],
    ['a value not seen before', { sandbox_mode: 'new-mode' }, false],
    ['read-only', { sandbox_mode: 'read-only' }, true],
    ['the read-only profile', { default_permissions: ':read-only' }, true],
    ['nothing: Codex starts read-only where it does not trust', {}, true]
  ]
  it.each(cases)('%s, in a repository Codex does not trust', async (_, settings, start) => {
    const repo = dir('repo')
    world.folders.set(repo, { project: repo })
    world.settings = settings
    if (start) await launch(repo, { posture: undefined })
    else expect(await refusal(launch(repo, { posture: undefined }))).toMatch(RUN_CODEX)
    expect(starts()).toBe(start ? 1 : 0)
  })

  it('nothing set still writes in a folder marked untrusted, so it is not started', async () => {
    const repo = dir('repo')
    world.folders.set(repo, { project: repo })
    world.list = { [repo]: 'untrusted' }
    expect(await refusal(launch(repo, { posture: undefined }))).toMatch(/untrusted/)
  })
})

describe('what saves no trust is never stopped, and no second Codex is asked', () => {
  const unknown = (): string => {
    const repo = dir('repo')
    world.folders.set(repo, { project: repo })
    return repo
  }
  it('a read-only session', async () => {
    await launch(unknown(), { posture: 'read-only' })
    expect(starts()).toBe(1)
    expect(seconds()).toEqual([])
  })
  // BUG-55: its settings can name a permission profile that hides files. Where Codex cannot read them it
  // does not run by itself either.
  it('a read-only session where Codex cannot read its settings, which does not start', async () => {
    codex.on('config/read', (c) => c.fail('bad line'))
    await expect(launch(unknown(), { posture: 'read-only' })).rejects.toThrow(/which files/)
    expect(starts()).toBe(0)
    expect(seconds()).toEqual([])
  })
  it('a resume and a fork', async () => {
    const cwd = unknown()
    await adapter.resume!({ ...req(cwd), nativeId: 'thr-old' })
    await adapter.fork!({ ...req(cwd, { harnuSessionId: 'row-2' }), fromNativeId: 'thr-old' })
    expect(seconds()).toEqual([])
  })
})

describe('the control question', () => {
  const answers: Array<[string, (answer: Record<string, unknown>) => unknown]> = [
    ['trusted', (a) => ({ ...a, sandbox: { type: 'workspaceWrite' } })],
    ['untrusted', (a) => ({ ...a, approvalPolicy: 'untrusted' })],
    ['something else', (a) => ({ ...a, sandbox: { type: 'dangerFullAccess' } })],
    ['nothing', () => null]
  ]
  const control = (c: FakeCall): boolean => String(c.params.cwd).endsWith('/control')
  const trusted = (): string => {
    const repo = dir('repo')
    world.folders.set(repo, { project: repo })
    world.list = { [repo]: 'trusted' }
    return repo
  }

  it.each(answers)('answered with %s: no session that writes starts', async (_, twisted) => {
    const repo = trusted()
    world.twist = (c, a) =>
      c.method === 'thread/start' && control(c) && !c.params.sandbox
        ? twisted(a as Record<string, unknown>)
        : a
    const said = await refusal(launch(repo))
    expect(said).toMatch(NO_METHOD)
    expect(said).not.toMatch(RUN_CODEX)
    expect(starts()).toBe(0)
    await launch(repo, { posture: 'read-only' })
    expect(starts()).toBe(1)
  })

  it('a Codex that no longer says which project settings it left out is not believed', async () => {
    const repo = trusted()
    world.twist = (c, a) =>
      c.method === 'config/read' && control(c)
        ? {
            ...(a as object),
            layers: (a as { layers: object[] }).layers.map((l) => ({ ...l, disabledReason: null }))
          }
        : a
    expect(await refusal(launch(repo))).toMatch(NO_METHOD)
  })

  it('a Codex that no longer saves trust when it is asked this way is not believed', async () => {
    const repo = trusted()
    world.twist = (c, a) => {
      if (c.method !== 'config/read' || !control(c)) return a
      const { config, ...rest } = a as { config: { projects: object | null } }
      return { ...rest, config: { ...config, projects: null } }
    }
    expect(await refusal(launch(repo))).toMatch(NO_METHOD)
  })

  it('is asked again at each start', async () => {
    const repo = trusted()
    await launch(repo)
    await launch(repo, { harnuSessionId: 'row-2' })
    expect(world.asked.filter((a) => a.cwd.endsWith('/control') && !a.writes)).toHaveLength(2)
  })
})

describe('what lies above Harnu’s data folder changes no answer', () => {
  const HEAD = 'ref: refs/heads/main\n'
  /** A repository as it is on disk, the answers the fake's own. */
  const repository = (name: string, ...inside: string[]): string => {
    const at = dir(name, '.git', ...inside)
    writeFileSync(join(at, '.git/HEAD'), HEAD)
    return at
  }
  const layouts: Array<[string, () => void, string[]?]> = [
    ['nothing', () => {}],
    ['a repository', () => void repository('.')],
    ['a repository with settings', () => void repository('.', '.codex')],
    ['an empty .git', () => void dir('.', '.git')],
    ['a worktree’s .git', () => writeFileSync(join(root, '.git'), 'gitdir: /nowhere/x\n')],
    ['a data folder that is a repository', () => void repository('ud')],
    ['a marker', () => void dir('.', '.hg'), ['.hg']],
    ['a marker and settings', () => void dir('.', '.hg', '.codex'), ['.hg']],
    ['settings that are the marker', () => void dir('.', '.codex'), ['.codex']]
  ]
  describe.each(layouts)('%s', (_, make, markers) => {
    beforeEach(() => {
      make()
      if (markers) world.settings = { project_root_markers: markers }
    })

    it.each([[null], ['trusted'], ['untrusted']])(
      'a trusted repository starts, another one does not (the folder above: %s)',
      async (level) => {
        const [good, bad] = [repository('good'), repository('bad')]
        world.list = { ...(level ? { [root]: level } : {}), [good]: 'trusted' }
        await launch(good)
        const said = await refusal(launch(bad, { harnuSessionId: 'row-2' }))
        expect(said).toMatch(RUN_CODEX)
        expect(said).toContain(bad)
        expect(starts()).toBe(1)
        expect(world.asked.filter((a) => a.loadedProject)).toEqual([])
      }
    )
  })

  it('the second Codex runs in a repository of its own, so no settings above it count for it', async () => {
    await launch(repository('good')).catch(() => {})
    const [asked] = seconds()
    expect(asked.spec.cwd ?? asked.spec.process.cwd).toMatch(/\/control$/)
  })

  it('a trusted folder starts below a repository that has Codex’s own home in it', async () => {
    const home = repository('home', '.codex')
    world.codexHome = home
    for (const [i, cwd] of [dir('home/x'), dir('home/y', '.codex')].entries()) {
      world.list = {}
      const said = await refusal(launch(cwd, { harnuSessionId: `row-${i}` }))
      expect(said).toMatch(RUN_CODEX)
      world.list = { [cwd]: 'trusted' }
      await launch(cwd, { harnuSessionId: `row-${i}` })
      world.list = { [home]: 'trusted' }
      await launch(cwd, { harnuSessionId: `again-${i}` })
    }
    expect(world.asked.filter((a) => a.loadedProject)).toEqual([])
  })
})

describe('anything that is not clear stops the start', () => {
  let repo: string
  beforeEach(() => {
    repo = dir('repo')
    world.folders.set(repo, { project: repo })
    world.list = { [repo]: 'trusted' }
  })
  const ofRepo = (c: FakeCall): boolean => c.params.cwd === repo
  const stopped = async (): Promise<string> => {
    const said = await refusal(launch(repo))
    expect(said).toMatch(CANNOT_TELL)
    expect(said).not.toMatch(RUN_CODEX)
    expect(starts()).toBe(0)
    await allGone()
    return said
  }

  it.each([
    ['an unknown sandbox', { sandbox: { type: 'cloud' } }],
    ['an unknown approval policy', { approvalPolicy: 'on-failure' }],
    ['no sandbox', { sandbox: null }]
  ])('the answer has %s', async (_, change) => {
    world.twist = (c, a) =>
      c.method === 'thread/start' && ofRepo(c) ? { ...(a as object), ...change } : a
    await stopped()
  })

  it.each(['config/read', 'thread/start'])('%s fails in the second Codex', async (method) => {
    const was = codex.scripted(method)
    codex.on(method, (c) => (world.isSecond(c) && ofRepo(c) ? c.fail(`bad: ${repo}`) : was(c)))
    expect(await stopped()).not.toContain(repo)
    expect(logged.join('\n')).not.toContain(repo)
  })

  it.each(['config/read', 'thread/start'])('%s is not answered', async (method) => {
    const was = codex.scripted(method)
    codex.on(method, (c) => (world.isSecond(c) && ofRepo(c) ? undefined : was(c)))
    await stopped()
  })

  it.each([
    [
      'only a part of its settings counts, and Codex does not say where they are',
      [null, 'left out']
    ],
    ['its settings are left out, yet the answer is trusted', ['left out']]
  ])('%s', async (_, reasons) => {
    world.twist = (c, a) =>
      c.method === 'config/read' && ofRepo(c)
        ? {
            ...(a as object),
            layers: reasons.map((disabledReason) => ({ name: { type: 'project' }, disabledReason }))
          }
        : a
    await stopped()
    expect(world.asked.filter((asked) => asked.cwd === repo)).toHaveLength(2 - reasons.length)
  })

  it('a trusted project has settings Codex cannot read: the message names that file, not Codex’s own', async () => {
    const [top, sub] = [join(repo, '.codex/config.toml'), join(repo, 'pkg/.codex/config.toml')]
    const cwd = dir('repo/pkg/deep')
    for (const file of [top, sub]) {
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, 'x')
    }
    const was = codex.scripted('config/read')
    const says = async (message: string): Promise<string> => {
      codex.on('config/read', (c) =>
        world.isSecond(c) || String(c.params.cwd) !== cwd ? was(c) : c.fail(message)
      )
      const said = await refusal(launch(cwd))
      expect(said).toMatch(CANNOT_TELL)
      expect(said).not.toMatch(/Try again|Check its config.toml|secret/)
      return said
    }
    const one = await says(`Error parsing project config file ${sub}: "secret" at line 1`)
    expect(one).toContain(sub)
    expect(one).not.toContain(top)
    // It does not always say where.
    const both = await says('invalid configuration: "secret"')
    expect(both).toContain(sub)
    expect(both).toContain(top)
    expect(logged.join('\n')).not.toMatch(/secret|repo/)
    expect(starts()).toBe(0)
  })

  it('Codex’s own settings cannot be read: no project is named, though it has settings', async () => {
    mkdirSync(join(repo, '.codex'), { recursive: true })
    writeFileSync(join(repo, '.codex/config.toml'), 'x')
    const was = codex.scripted('config/read')
    codex.on('config/read', (c) => (world.isSecond(c) ? was(c) : c.fail('/x/config.toml:1:5')))
    const said = await refusal(launch(repo))
    expect(said).toMatch(/Check its config\.toml/)
    expect(said).not.toContain(repo)
  })

  it('Codex’s own file, which it could read, is not named as a project’s', async () => {
    const project = join(repo, '.codex/config.toml')
    const real = join(dir('dotfiles'), 'config.toml')
    mkdirSync(join(repo, '.codex'), { recursive: true })
    for (const file of [project, real]) writeFileSync(file, 'x')
    // Its home can be a link, and Codex may say either.
    symlinkSync(join(root, 'dotfiles'), join(root, '.codex'))
    const was = codex.scripted('config/read')
    for (const [i, file] of [join(root, '.codex/config.toml'), real].entries()) {
      codex.on('config/read', (c) => {
        if (world.isSecond(c)) return was(c)
        if (String(c.params.cwd) === repo) return c.fail('invalid configuration')
        const user = { name: { type: 'user', file }, config: {}, disabledReason: null }
        c.reply({ config: {}, origins: {}, layers: [user] })
      })
      const said = await refusal(launch(repo, { harnuSessionId: `row-${i}` }))
      expect(said).toContain(`Check ${project}, then`)
    }
  })

  it('the operator’s Codex does not answer in time: trying again can help', async () => {
    const was = codex.scripted('config/read')
    codex.on('config/read', (c) => (world.isSecond(c) ? was(c) : undefined))
    expect(await stopped()).toMatch(/Try again/)
  })

  it('the second Codex does not start', async () => {
    const { acquire } = codex.servers
    codex.servers.acquire = async (spec, holder) => {
      if (spec.process.env.CODEX_HOME) throw new Error('SERVER_NOT_READY')
      return acquire(spec, holder)
    }
    await stopped()
  })

  it.each([
    ['the operator’s Codex cannot read its settings', (c: FakeCall) => c.fail('bad line')],
    ['it says nothing', (c: FakeCall) => c.reply(null)],
    ['the list is not a list', (c: FakeCall) => c.reply({ config: { projects: 'x' }, layers: [] })],
    [
      'an entry is not one',
      (c: FakeCall) => c.reply({ config: { projects: { '/a': 1 } }, layers: [] })
    ],
    [
      'an entry has a level not seen before',
      (c: FakeCall) =>
        c.reply({ config: { projects: { '/a': { trust_level: 'maybe' } } }, layers: [] })
    ]
  ])('%s', async (_, answer) => {
    const was = codex.scripted('config/read')
    codex.on('config/read', (c) => (world.isSecond(c) ? was(c) : answer(c)))
    await stopped()
  })

  it('the folder is not there', async () => {
    const said = await refusal(launch(join(root, 'gone')))
    expect(said).toMatch(CANNOT_TELL)
    expect(starts()).toBe(0)
  })
})

describe('the answer is about this folder, now', () => {
  it('trust given or taken away a moment ago counts at once', async () => {
    const repo = dir('repo')
    world.folders.set(repo, { project: repo })
    expect(await refusal(launch(repo))).toMatch(RUN_CODEX)
    world.list = { [repo]: 'trusted' }
    await launch(repo)
    await adapter.release({ harnuSessionId: 'row-1' })
    world.list = {}
    expect(await refusal(launch(repo))).toMatch(RUN_CODEX)
    expect(starts()).toBe(1)
  })

  it('a link is asked about as the folder it leads to, and one moved meanwhile is not believed', async () => {
    const [good, bad, link] = [dir('good'), dir('bad'), join(root, 'link')]
    world.folders.set(good, { project: good })
    world.folders.set(bad, { project: bad })
    world.list = { [good]: 'trusted' }
    symlinkSync(good, link)
    await launch(link)
    expect(world.asked.map((a) => a.cwd)).toContain(good)
    world.twist = (c, a) => {
      if (c.method === 'thread/start' && c.params.cwd === good) {
        unlinkSync(link)
        symlinkSync(bad, link)
      }
      return a
    }
    expect(await refusal(launch(link, { harnuSessionId: 'row-2' }))).toMatch(CANNOT_TELL)
    expect(starts()).toBe(1)
  })
})

describe('the second Codex', () => {
  it('has a home of its own with the list and nothing else of the operator’s', async () => {
    const repo = dir('repo')
    const odd = '/a "b"\\c\u007f\n[x]'
    world.folders.set(repo, { project: repo })
    world.list = { [repo]: 'trusted', [odd]: 'untrusted', '/no-level': null }
    world.settings = { developer_instructions: 'MINE', mcp_servers: { mine: { command: 'x' } } }
    let config = ''
    let mode = 0
    world.twist = (c, a) => {
      const { CODEX_HOME } = c.server.spec.process.env
      if (c.params.cwd === repo && !config) {
        config = readFileSync(join(CODEX_HOME, 'config.toml'), 'utf8')
        mode = statSync(join(CODEX_HOME, 'config.toml')).mode & 0o777
      }
      return a
    }
    const token = 'tok-of-harnu'
    await launch(repo, {
      instructions: 'INSTRUCTIONS',
      mcp: {
        name: 'harnu',
        url: 'http://127.0.0.1:1/mcp',
        headers: { Authorization: `Bearer ${token}` }
      }
    } as Partial<LaunchRequest>)
    const { spec } = seconds()[0]
    expect(spec.ownEnv).toBe(true)
    expect(Object.keys(spec.process.env).sort()).toEqual(['CODEX_HOME', 'HOME'])
    for (const path of Object.values(spec.process.env)) expect(path.startsWith(ud)).toBe(true)
    const all = JSON.stringify([spec, seconds()[0].frames]) + config
    for (const secret of [token, 'INSTRUCTIONS', 'MINE', 'mcp_servers'])
      expect(all).not.toContain(secret)
    // No path of the list is in the argv or a log.
    expect(JSON.stringify([spec.process.args, spec.process.cwd])).not.toContain(repo)
    expect(logged.join('\n')).not.toContain(repo)
    expect(config).toContain(`[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"`)
    expect(config).toContain('[projects."/a \\"b\\"\\\\c\\u007f\\n[x]"]\ntrust_level = "untrusted"')
    expect(config).toContain('[projects."/no-level"]')
    // It has no model to ask, and fetches nothing.
    expect(config).toMatch(/^model_provider = "none"$/m)
    expect(config).toMatch(/^base_url = "http:\/\/127\.0\.0\.1:1"$/m)
    expect(config).toMatch(/^supports_websockets = false$/m)
    expect(config).toMatch(/^plugins = false$/m)
    expect(config).toMatch(/^shell_snapshot = false$/m)
    expect(mode).toBe(0o600)
    await vi.waitFor(() => expect(leftovers()).toEqual([]))
    expect(codex.live().filter(second)).toEqual([])
  })

  it('several at once each have their own', async () => {
    const good = dir('good')
    const bad = dir('bad')
    world.folders.set(good, { project: good })
    world.folders.set(bad, { project: bad })
    world.list = { [good]: 'trusted' }
    const all = await Promise.allSettled(
      [good, bad, good, bad].map((cwd, i) => launch(cwd, { harnuSessionId: `row-${i}` }))
    )
    expect(all.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'rejected'])
    expect(new Set(seconds().map((s) => s.spec.process.env.CODEX_HOME)).size).toBe(4)
    await vi.waitFor(() => expect(leftovers()).toEqual([]))
  })

  it('is gone after Harnu quits while it is asked, and what a crash left is cleared at the next start', async () => {
    const repo = dir('repo')
    world.folders.set(repo, { project: repo })
    const was = codex.scripted('thread/start')
    codex.on('thread/start', (c) => (world.isSecond(c) ? undefined : was(c)))
    const said = refusal(launch(repo))
    await vi.waitFor(() => expect(seconds()[0]?.methods()).toContain('thread/start'))
    expect(leftovers()).toHaveLength(1)
    await adapter.dispose()
    expect(codex.live()).toEqual([])
    expect(leftovers()).toEqual([])
    await said

    mkdirSync(join(ud, 'codex', 'trust-0a1b2c3d', 'codex'), { recursive: true })
    writeFileSync(join(ud, 'codex', 'other'), '')
    await setup()
    await vi.waitFor(() => expect(leftovers()).toEqual(['other']))
  })

  it('does not hold up a quit: a question that runs ends at once', async () => {
    await setup({ requestTimeoutMs: 60_000 })
    const repo = dir('repo')
    world.folders.set(repo, { project: repo })
    const was = codex.scripted('thread/start')
    codex.on('thread/start', (c) => (world.isSecond(c) ? undefined : was(c)))
    const said = refusal(launch(repo))
    await vi.waitFor(() => expect(seconds()[0]?.methods()).toContain('thread/start'))
    const gone = adapter.dispose().then(() => 'gone')
    expect(await Promise.race([gone, tick(2000).then(() => 'waits')])).toBe('gone')
    expect(leftovers()).toEqual([])
    await said
  })

  it('a session closed while it is asked does not start', async () => {
    const repo = dir('repo')
    world.folders.set(repo, { project: repo })
    world.list = { [repo]: 'trusted' }
    const was = codex.scripted('thread/start')
    const held: FakeCall[] = []
    codex.on('thread/start', (c) =>
      world.isSecond(c) && c.params.cwd === repo ? void held.push(c) : was(c)
    )
    const said = refusal(launch(repo))
    await vi.waitFor(() => expect(held).toHaveLength(1))
    await adapter.dispose()
    await said
    await tick()
    expect(starts()).toBe(0)
    expect(existsSync(join(ud, 'codex', 'config.toml'))).toBe(false)
  })
})

it('the row can be started again, without Harnu starting over', async () => {
  await setup({ prober: codexProber() })
  const repo = dir('repo')
  world.folders.set(repo, { project: repo })
  await refusal(launch(repo, { prompt: 'Add the search box' }))
  world.list = { [repo]: 'trusted' }
  const { spec } = await launch(repo, { prompt: 'Add the search box' })
  expect(spec.args.at(-1)).toBe('Add the search box')
  expect(codex.live()).toHaveLength(1)
})
