/**
 * The handoff in your own terminal (memory chapter 6, S-4): the real route of the Hook Bridge, the
 * real handoff writer and its snapshots, the real session records, real git, over throwaway folders.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn } from 'node:child_process'
import { request } from 'node:http'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import { createServer as createTcpServer, type Server, type Socket } from 'node:net'
import { delimiter, join, resolve } from 'node:path'
import { build, type Plugin } from 'esbuild'
import { mkRealTmp } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir, isPackaged: false },
  ipcMain: { handle: (): void => {} }
}))
vi.mock('../src/main/claude-reader', async (original) => ({
  ...(await original<object>()),
  scanFolders: async () => []
}))

import { closeHookBridge, registerHookBridge, startHookServer } from '../src/main/hook-bridge'
import { buildHookConfig } from '../src/main/hook-installer'
import {
  createRecapInjection,
  createSessionStartInjection,
  injectionsSettled,
  type InjectionDeps
} from '../src/main/handoff-injection'
import { claimStart, globalStartAllowed } from '../src/main/handoff-global'
import { createHandoffWriter, readBranchSnapshot } from '../src/main/memory-handoff'
import { clearGitProbeCache } from '../src/main/git-probe'
import { branchKeyOf, NOTES_BEGIN, NOTES_END } from '../src/main/mcp/handoff-core'
import { memoryDirFor } from '../src/main/mcp/memory-core'
import {
  configureSessionRecords,
  noteSessionStarted,
  resetSessionRecordsForTest,
  sessionRecordsSettled
} from '../src/main/session-records'
import {
  setUserProjectHandoffInjection,
  setUserProjectMemoryOverride
} from '../src/main/user-projects'
import { resolveMemoryLocation } from '../src/main/mcp/memory-store'
import { writeGlobalMemoryConfig } from '../src/main/memory-location'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const SID = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'
const WRITER = '0b9e1d52-6f0a-4c43-9a1e-3f4d2c7a8b10'
const AGENT = '5a1c9f3e-2b7d-4e60-8a94-c1d2e3f40516'
const CARD = '9e8d7c6b-5a49-4838-9716-05f4e3d2c1b0'
const DISPATCHED = 'c4d5e6f7-0819-4a2b-8c3d-9e0f1a2b3c4d'
const PLANTED = 'PLANTED-BY-THE-REPOSITORY'

let tmp: string
let repo: string
let memoryDir: string
let clock: number
const closers: Array<() => Promise<void>> = []

const git = (...args: string[]): string =>
  execFileSync(
    'git',
    ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { encoding: 'utf8' }
  )

/** A file of the repository, and a commit that holds it, as a pull would leave it. */
function commit(path: string, content: string): void {
  mkdirSync(join(repo, path, '..'), { recursive: true })
  writeFileSync(join(repo, path), content)
  git('add', '-f', path)
  git('commit', '-q', '--no-gpg-sign', '-m', path)
}

/** A typed handoff page, dated after anything this machine derives. */
const committedPage = (marker: string): string =>
  `---\nkind: handoff\nschema: 1\ngenerated: 2031-01-01T00:00:00Z\nbranch: main\nlocale: en\n---\n\n` +
  `${marker} in the body\n\n## Notes\n\n${NOTES_BEGIN}\n${marker} in the notes\n${NOTES_END}\n`

/** This machine derives the page, which stores the snapshot of the branch checked out. */
async function derive(): Promise<void> {
  clock += 60_000
  await createHandoffWriter({
    now: () => clock,
    locale: () => 'en',
    prs: async () => null,
    log: () => {}
  })(repo, WRITER)
}

async function bridge(over: Partial<InjectionDeps> = {}): Promise<number> {
  const started = await startHookServer(() => undefined, 'tok', {
    sessionStart: createSessionStartInjection({ sessions: async () => [], ...over }),
    // S-5 and S-6 fill these; here they only have to say something.
    recap: createRecapInjection({
      compactRecap: async () => 'THE-RECAP',
      unendedRecap: async () => 'THE-RECAP',
      ...over
    })
  })
  closers.push(started.close)
  return started.port
}

function post(port: number, route: string, body: Record<string, unknown>): Promise<string> {
  const data = JSON.stringify({ session_id: SID, cwd: repo, source: 'startup', ...body })
  return new Promise((done, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: `/hook/tok/${route}/global`,
        method: 'POST',
        headers: { 'content-length': Buffer.byteLength(data) }
      },
      (res) => {
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () => done(text))
      }
    )
    req.on('error', reject)
    req.end(data)
  })
}

const given = (answer: string): string =>
  (JSON.parse(answer) as { hookSpecificOutput?: { additionalContext: string } }).hookSpecificOutput
    ?.additionalContext ?? ''

/** What one bridge gives a start: its handoff and its recap. */
async function start(
  port: number,
  body: Record<string, unknown> = {}
): Promise<{ handoff: string; recap: string }> {
  const handoff = given(await post(port, 'SessionStart', body))
  return { handoff, recap: await post(port, 'Recap', body) }
}

const NOTHING = { handoff: '', recap: '' }

const claimsDir = (): string => join(process.env.HOME!, '.harnu', 'handoff-claims')

/** Make every claim look `ms` old. */
function age(ms: number): void {
  const at = (Date.now() - ms) / 1000
  for (const name of readdirSync(claimsDir())) utimesSync(join(claimsDir(), name), at, at)
}

beforeEach(async () => {
  tmp = mkRealTmp('handoff-global-')
  userData.dir = join(tmp, 'userData')
  repo = join(tmp, 'example-web')
  memoryDir = memoryDirFor(repo)
  clock = Date.parse('2026-12-23T12:00:00.000Z')
  mkdirSync(memoryDir, { recursive: true })
  rmSync(claimsDir(), { recursive: true, force: true })
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  commit('README.md', 'x\n')
  resetSessionRecordsForTest()
  await configureSessionRecords(userData.dir)
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
  await injectionsSettled()
  await sessionRecordsSettled()
  resetSessionRecordsForTest()
  rmSync(tmp, { recursive: true, force: true })
})

describe('the handoff in your own terminal', () => {
  it('one answer and only local snapshots', async () => {
    const one = await bridge()
    const two = await bridge()

    // No snapshot on this machine: a page that only the repository holds gives nothing.
    commit('.harnu/memory/hot.md', committedPage(PLANTED))
    expect(await start(one)).toEqual(NOTHING)
    git('rm', '-q', '.harnu/memory/hot.md')
    git('commit', '-q', '--no-gpg-sign', '-m', 'gone')

    await derive()
    expect(readBranchSnapshot(memoryDir, branchKeyOf('main'))).toContain('kind: handoff')

    // Two bridges, one start: one handoff and one recap.
    const [a, b] = await Promise.all([post(one, 'SessionStart', {}), post(two, 'SessionStart', {})])
    expect([a, b].map(given).filter(Boolean)).toHaveLength(1)
    expect([a, b].map(given).join('')).toContain('<harnu-handoff>')
    const recaps = await Promise.all([post(one, 'Recap', {}), post(two, 'Recap', {})])
    expect(recaps.filter(Boolean)).toEqual(['THE-RECAP'])

    // A newer committed page beside the older snapshot is never served.
    commit('.harnu/memory/hot.md', committedPage(PLANTED))
    const served = await start(one, { session_id: CARD })
    expect(served.handoff).toContain('<harnu-handoff>')
    expect(served.handoff).not.toContain(PLANTED)
    expect(served.handoff).not.toContain('2031')

    // Harnu derives after the pull and carries the page's Notes over: they still stay behind.
    await derive()
    expect(readBranchSnapshot(memoryDir, branchKeyOf('main'))).toContain(`${PLANTED} in the notes`)
    age(11_000)
    const after = await start(two, { session_id: CARD })
    expect(after.handoff).toContain('<harnu-handoff>')
    expect(after.handoff).not.toContain(PLANTED)

    // A switched-off folder gives nothing.
    await setUserProjectHandoffInjection(repo, false)
    expect(await start(one, { session_id: WRITER })).toEqual(NOTHING)
    await setUserProjectHandoffInjection(repo, true)

    // A stored agent id gives nothing, whichever kind of agent.
    await noteSessionStarted(AGENT, 'spawned')
    await noteSessionStarted(DISPATCHED, 'dispatched')
    age(11_000)
    for (const session_id of [AGENT, DISPATCHED])
      for (const source of ['startup', 'compact'])
        expect(await start(one, { session_id, source })).toEqual(NOTHING)
  })

  it('a stored agent id gives nothing when the record file cannot be read', async () => {
    await derive()
    await noteSessionStarted(AGENT, 'spawned')
    await sessionRecordsSettled()
    resetSessionRecordsForTest()
    for (const name of ['session-records.json', 'session-records.json.prev']) {
      rmSync(join(userData.dir, name), { force: true })
      mkdirSync(join(userData.dir, name))
    }
    await configureSessionRecords(userData.dir)
    expect(await globalStartAllowed({ cwd: repo, sessionId: AGENT })).toBe(false)
    const port = await bridge()
    // A conversation that already existed: unknown stays an agent's.
    expect(await start(port, { session_id: AGENT, source: 'compact' })).toEqual(NOTHING)
  })

  it('keeps the Notes of a page this machine wrote', async () => {
    writeFileSync(
      join(memoryDir, 'hot.md'),
      `---\nkind: handoff\nschema: 1\n---\n\n## Notes\n\n${NOTES_BEGIN}\nMY-OWN-NOTE\n${NOTES_END}\n`
    )
    await derive()
    expect((await start(await bridge())).handoff).toContain('MY-OWN-NOTE')
  })

  it('leaves the Notes behind when the legacy page they were copied from is committed', async () => {
    commit('.capy/memory/hot.md', committedPage(PLANTED))
    writeFileSync(join(memoryDir, 'hot.md'), committedPage(PLANTED))
    await derive()
    const { handoff } = await start(await bridge())
    expect(handoff).toContain('<harnu-handoff>')
    expect(handoff).not.toContain(PLANTED)
  })

  it('gives the newest snapshot of the repository to a branch that has none', async () => {
    await derive()
    git('checkout', '-q', '-b', 'another')
    // The branch is remembered for a minute.
    clearGitProbeCache()
    const { handoff } = await start(await bridge())
    expect(handoff).toContain('branch main')
    expect(handoff).toContain('You are on another.')
  })

  it('takes no claim for a start it has nothing to give', async () => {
    await derive()
    const empty = await bridge({
      globalAllowed: async () => true,
      localPage: async () => undefined,
      compactRecap: async () => '',
      unendedRecap: async () => ''
    })
    const full = await bridge()
    expect(await start(empty)).toEqual(NOTHING)
    const served = await start(full)
    expect(served.handoff).not.toBe('')
    expect(served.recap).toBe('THE-RECAP')
  })
})

const PAGE = '.harnu/memory/hot.md'
/** Take the page off the branch checked out, as a commit would. */
function dropPage(): void {
  git('rm', '-q', '-f', PAGE)
  git('commit', '-q', '--no-gpg-sign', '-m', 'no page')
}
/** What the start of a session in `cwd` is given, on a branch read afresh. */
async function handoffIn(cwd = repo): Promise<string> {
  clearGitProbeCache()
  return (await start(await bridge(), { cwd })).handoff
}
/** Run `work` with `git log --all` taking longer than Harnu waits for it. */
async function withSlowHistory(work: () => Promise<void>): Promise<void> {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const bin = join(tmp, 'slow-bin')
  mkdirSync(bin)
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\ncase " $* " in *" --all "*) exec sleep 20 ;; esac\nexec ${real} "$@"\n`
  )
  chmodSync(join(bin, 'git'), 0o755)
  const path = process.env.PATH
  process.env.PATH = `${bin}${delimiter}${path}`
  try {
    await work()
  } finally {
    process.env.PATH = path
  }
}

describe('the Notes a terminal session is given', () => {
  const pulled: Array<[string, () => Promise<string | void>]> = [
    [
      'the start is on a branch without the committed page',
      async () => {
        commit(PAGE, committedPage(PLANTED))
        await derive()
        git('checkout', '-q', '-b', 'clean')
        dropPage()
      }
    ],
    [
      'upstream removed the page and ignored it',
      async () => {
        commit(PAGE, committedPage(PLANTED))
        await derive()
        git('rm', '-q', '-f', PAGE)
        commit('.gitignore', '.harnu/\n')
      }
    ],
    [
      'the page was once committed and is ignored now',
      async () => {
        commit(PAGE, committedPage(PLANTED))
        git('rm', '-q', '--cached', PAGE)
        commit('.gitignore', '.harnu/\n')
        await derive()
      }
    ],
    [
      'a linked worktree starts while the main checkout is on a branch without the page',
      async () => {
        commit(PAGE, committedPage(PLANTED))
        await derive()
        const worktree = join(tmp, 'side-worktree')
        git('worktree', 'add', '-q', '-b', 'side', worktree)
        git('checkout', '-q', '-b', 'nopage')
        dropPage()
        return worktree
      }
    ],
    [
      'the page is committed under another case',
      async () => {
        commit('.harnu/memory/HOT.md', committedPage(PLANTED))
        // What a disk that ignores case leaves under the name Harnu reads.
        writeFileSync(join(memoryDir, 'hot.md'), committedPage(PLANTED))
        await derive()
      }
    ],
    [
      'the page is committed on another branch only',
      async () => {
        git('checkout', '-q', '-b', 'theirs')
        commit(PAGE, committedPage(PLANTED))
        git('checkout', '-q', 'main')
        mkdirSync(memoryDir, { recursive: true })
        writeFileSync(join(memoryDir, 'hot.md'), committedPage(PLANTED))
        await derive()
      }
    ],
    [
      'the page is only staged',
      async () => {
        writeFileSync(join(memoryDir, 'hot.md'), committedPage(PLANTED))
        git('add', '-f', PAGE)
        await derive()
      }
    ],
    [
      'the record says central storage but names no folder',
      async () => {
        commit(PAGE, committedPage(PLANTED))
        await setUserProjectMemoryOverride(repo, { mode: 'central' } as never)
        await derive()
      }
    ],
    [
      'git cannot read the history',
      async () => {
        writeFileSync(join(memoryDir, 'hot.md'), committedPage(PLANTED))
        writeFileSync(join(repo, '.git', 'refs', 'heads', 'broken'), `${'1234abcd'.repeat(5)}\n`)
        await derive()
      }
    ]
  ]

  it.each(pulled)('leaves them behind when %s', async (_name, arrange) => {
    const cwd = await arrange()
    const handoff = await handoffIn(cwd || repo)
    expect(handoff).toContain('<harnu-handoff>')
    expect(handoff).not.toContain(PLANTED)
  })

  it.skipIf(process.platform === 'win32')(
    'leaves them behind when git does not answer in 2 seconds',
    async () => {
      writeFileSync(join(memoryDir, 'hot.md'), committedPage(PLANTED))
      const began = Date.now()
      await withSlowHistory(derive)
      expect(Date.now() - began).toBeLessThan(10_000)
      const handoff = await handoffIn()
      expect(handoff).toContain('<harnu-handoff>')
      expect(handoff).not.toContain(PLANTED)
    },
    30_000
  )

  it('leaves them behind in a snapshot that says nothing of where they come from', async () => {
    const own = `---\nkind: handoff\nschema: 1\n---\n\n## Notes\n\n${NOTES_BEGIN}\nMY-OWN-NOTE\n${NOTES_END}\n`
    writeFileSync(join(memoryDir, 'hot.md'), own)
    await derive()
    // A snapshot as an older Harnu left it: the page and nothing more.
    const root = join(userData.dir, 'handoff-snapshots')
    for (const memory of readdirSync(root))
      writeFileSync(
        join(root, memory, `${branchKeyOf('main')}.md`),
        readFileSync(join(memoryDir, 'hot.md'), 'utf8')
      )
    const handoff = await handoffIn()
    expect(handoff).toContain('<harnu-handoff>')
    expect(handoff).not.toContain('MY-OWN-NOTE')
  })

  /** Put the memory in a folder picked for central storage and type a page there. */
  async function centralPage(root: string, content: string): Promise<string> {
    await writeGlobalMemoryConfig({ mode: 'central', root })
    const dir = (await resolveMemoryLocation(repo)).memoryDir
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'hot.md'), content)
    return dir
  }

  it('gives your own Notes from central storage, which no clone can bring', async () => {
    await centralPage(join(tmp, 'vault'), committedPage('MY-OWN-NOTE'))
    await derive()
    expect(await handoffIn()).toContain('MY-OWN-NOTE in the notes')
  })

  it('leaves them behind when the central folder is inside the checkout', async () => {
    const dir = await centralPage(join(repo, 'vault'), committedPage(PLANTED))
    git('add', '-f', dir)
    git('commit', '-q', '--no-gpg-sign', '-m', 'a page under the central root')
    await derive()
    const handoff = await handoffIn()
    expect(handoff).toContain('<harnu-handoff>')
    expect(handoff).not.toContain(PLANTED)
  })

  it('reads the snapshot for a session inside Harnu as it was written', async () => {
    writeFileSync(
      join(memoryDir, 'hot.md'),
      `---\nkind: handoff\nschema: 1\n---\n\n## Notes\n\n${NOTES_BEGIN}\nMY-OWN-NOTE\n${NOTES_END}\n`
    )
    await derive()
    expect(readBranchSnapshot(memoryDir, branchKeyOf('main'))).toBe(
      readFileSync(join(memoryDir, 'hot.md'), 'utf8')
    )
  })

  it("gives the branch's own snapshot over a newer one, and the newest to a branch with none", async () => {
    await derive()
    git('checkout', '-q', '-b', 'newer')
    clearGitProbeCache()
    await derive()
    git('checkout', '-q', 'main')
    expect(await handoffIn()).toContain('branch main')
    age(11_000)
    git('checkout', '-q', '-b', 'third')
    expect(await handoffIn()).toContain('branch newer')
  })
})

/** A server on a loopback port, closed after the test. */
async function listening(server: Server): Promise<number> {
  const open: Socket[] = []
  server.on('connection', (socket) => open.push(socket))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  closers.push(async () => {
    for (const socket of open) socket.destroy()
    await new Promise((r) => server.close(r))
  })
  return (server.address() as { port: number }).port
}
const answering = (handler: RequestListener): Promise<number> => listening(createServer(handler))

describe('a port that another program took', () => {
  it('loses our entries at the next start of Harnu, and a running Harnu keeps its own', async () => {
    const settings = join(process.env.HOME!, '.claude', 'settings.json')
    const foreign = [
      await answering((_req, res) => res.writeHead(501).end('<html>not supported</html>')),
      await answering((_req, res) => res.writeHead(200).end('<html>a dev server</html>')),
      await answering((_req, res) => res.end('OK')),
      await listening(createTcpServer())
    ]
    const peer = await bridge()
    const own = await answering((_req, res) => res.end('mine'))
    const theirs = { type: 'command', command: `curl -s http://127.0.0.1:${foreign[1]}/hook/a/b/c` }
    // A Harnu from before the reply, running beside this one: it has no start line to lose.
    const older = await answering((_req, res) => res.writeHead(404).end())
    const token = '5b1f6c0e-8a1d-4f0b-9a3c-2d7e9f4b6a10'
    const entries = [...foreign, peer].flatMap((port) => buildHookConfig(port, token).SessionStart)
    const olderStop = buildHookConfig(older, token).Stop
    mkdirSync(join(settings, '..'), { recursive: true })
    writeFileSync(
      settings,
      JSON.stringify({
        hooks: { SessionStart: entries, Stop: [{ hooks: [theirs] }, ...olderStop] }
      })
    )
    try {
      await registerHookBridge(() => null)
      const written = readFileSync(settings, 'utf8')
      for (const port of foreign) expect(written).not.toContain(`:${port}/hook/5b1f`)
      expect(written).toContain(`:${peer}/hook/5b1f`)
      expect(written).toContain(`:${older}/hook/5b1f`)
      // A hook of yours that only looks like ours is kept while its program runs.
      expect(written).toContain(theirs.command)
      expect(written).not.toContain(`:${own}/`)
    } finally {
      await closeHookBridge()
      rmSync(settings, { force: true })
    }
  }, 30_000)
})

describe('who the bridge says it is', () => {
  const ask = (port: number, headers: Record<string, string>): Promise<[number, string]> =>
    new Promise((done, reject) => {
      request({ host: '127.0.0.1', port, path: '/harnu', headers }, (res) => {
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () => done([res.statusCode ?? 0, text]))
      })
        .on('error', reject)
        .end()
    })

  it('answers a fixed word, and only to a loopback caller that is no web page', async () => {
    const port = await bridge()
    expect(await ask(port, {})).toEqual([200, 'harnu-hook-bridge'])
    for (const headers of [{ host: 'evil.example' }, { origin: 'https://evil.example' }])
      expect((await ask(port, headers))[1]).not.toContain('harnu')
  })
})

describe('claimStart', () => {
  it('is one per session, source and kind, and stale after 10 seconds', async () => {
    expect(await claimStart(SID, 'startup', 'boot')).toBe(true)
    expect(await claimStart(SID, 'startup', 'boot')).toBe(false)
    expect(await claimStart(SID, 'startup', 'recap')).toBe(true)
    expect(await claimStart(SID, 'compact', 'boot')).toBe(true)
    expect(await claimStart(WRITER, 'startup', 'boot')).toBe(true)
    age(5_000)
    expect(await claimStart(SID, 'startup', 'boot')).toBe(false)
    // Left by a crash, or a second compaction of the same session.
    age(11_000)
    expect(await claimStart(SID, 'startup', 'boot')).toBe(true)
    expect(await claimStart(SID, 'startup', 'boot')).toBe(false)
  })

  it('writes nothing for an id or a source that is not a file name', async () => {
    expect(await claimStart('../../x', 'startup', 'boot')).toBe(false)
    expect(await claimStart(SID, '../x', 'boot')).toBe(false)
    expect(existsSync(claimsDir())).toBe(false)
  })

  it('takes a claim dated in the future for one left behind', async () => {
    expect(await claimStart(SID, 'startup', 'boot')).toBe(true)
    // A clock set back a little changes nothing; set back an hour, it must not refuse for an hour.
    age(-5_000)
    expect(await claimStart(SID, 'startup', 'boot')).toBe(false)
    age(-3_600_000)
    expect(await claimStart(SID, 'startup', 'boot')).toBe(true)
  })

  it('does not let the folder grow without end', async () => {
    for (const id of [SID, WRITER, AGENT]) await claimStart(id, 'startup', 'boot')
    age(2 * 60_000)
    await claimStart(CARD, 'startup', 'boot')
    expect(readdirSync(claimsDir())).toHaveLength(1)
  })
})

/** The child is plain node: the documents Vite imports as text are empty, and there is no electron. */
const forNode: Plugin = {
  name: 'for-node',
  setup(bundle) {
    bundle.onResolve({ filter: /\?raw$|^electron$/ }, () => ({ path: 'empty', namespace: 'empty' }))
    bundle.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'module.exports = {}' }))
  }
}

describe('claimStart between two processes', () => {
  const ids = Array.from({ length: 40 }, (_, i) => `session-${i}`)
  let child: string

  beforeAll(async () => {
    child = join(mkRealTmp('claim-child-'), 'claim.cjs')
    await build({
      stdin: {
        contents: `
          import { claimStart } from './handoff-global'
          process.stdin.once('data', async () => {
            const won = await Promise.all(
              ${JSON.stringify(ids)}.map((id) => claimStart(id, 'startup', 'boot'))
            )
            process.stdout.write(JSON.stringify(won), () => process.exit(0))
          })
          process.stdout.write('ready\\n')
        `,
        resolveDir: resolve('src/main'),
        loader: 'ts'
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: child,
      external: ['node-pty', 'fsevents'],
      plugins: [forNode],
      logLevel: 'silent'
    })
  })

  /** Two processes that are both ready before either is told to go. */
  async function race(): Promise<boolean[][]> {
    const runs = [0, 1].map(() => {
      const run = spawn(process.execPath, [child], {
        env: { ...process.env, NODE_PATH: resolve('node_modules') }
      })
      let out = ''
      let ready!: () => void
      const isReady = new Promise<void>((r) => (ready = r))
      let err = ''
      run.stderr.on('data', (c) => (err += c))
      const done = new Promise<boolean[]>((r, reject) => {
        run.stdout.on('data', (c) => {
          out += c
          if (out.includes('\n')) ready()
        })
        run.on('error', reject)
        run.on('close', (code) =>
          code === 0
            ? r(JSON.parse(out.slice(out.indexOf('\n') + 1)) as boolean[])
            : reject(new Error(`claim child exited ${code}: ${err.slice(0, 2000)}`))
        )
      })
      return { run, isReady: Promise.race([isReady, done]), done }
    })
    await Promise.all(runs.map((r) => r.isReady))
    for (const { run } of runs) run.stdin.end('go\n')
    return Promise.all(runs.map((r) => r.done))
  }

  const winners = (won: boolean[][]): number[] => ids.map((_, i) => won.filter((w) => w[i]).length)

  it('two instances at the same moment give one answer', async () => {
    expect(winners(await race())).toEqual(ids.map(() => 1))
    // Again over claims that have gone stale.
    age(20_000)
    expect(winners(await race())).toEqual(ids.map(() => 1))
  }, 30_000)
})
