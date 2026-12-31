import { describe, it, expect, afterAll, vi } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  promises as fsp,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { userInfo } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { create, quotesOf } from '../scripts/memory-bench-harnu.mjs'
import { makeFiller } from '../scripts/memory-bench-filler.mjs'
import { lockPath } from '../scripts/memory-bench-parity.mjs'
import { loadSet, sessionUuid } from '../scripts/memory-bench-corpus.mjs'
import { mkRealTmp } from './helpers/tmp'

/**
 * The Harnu adapter of the memory parity benchmark (spec
 * docs/specs/2026-12-29-memory-parity-proof/spec.md, S-4, AC-5 and AC-6). Everything runs on
 * invented data inside a temporary folder.
 */

const ROOT = resolve(__dirname, '..')
const SEED = join(ROOT, 'tests/fixtures/memory-bench/parity/seed')
const PUBLIC = join(ROOT, 'tests/fixtures/memory-bench/parity/public')
const TMP = mkRealTmp('parity-harnu-')
afterAll(() => rmSync(TMP, { recursive: true, force: true }))

const tmp = (): string => mkdtempSync(join(TMP, 'd-'))

/** Every file below `dir`, with its size and time; links are not followed. */
function snapshot(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => {
      const full = join(dir, e.name)
      if (e.isDirectory()) return [`${full}/`, ...snapshot(full)]
      const stat = lstatSync(full)
      return [`${full} ${stat.size} ${stat.mtimeMs}`]
    })
    .sort()
}

type Line = { id: string; daysAgo: number; end?: string; history?: boolean }
type Question = { id: string; ask: string; gold: string; text: string }
type Page = { page: string }
type Result = { ms?: unknown; metrics: Record<string, unknown>; [key: string]: unknown }
const byAge = <T extends Line>(lines: T[]): T[] => [...lines].sort((a, b) => b.daysAgo - a.daysAgo)

/** An adapter over the seed set, with something of the app replaced. */
async function overSeed(plant: object = {}) {
  const set = await loadSet(SEED)
  const adapter = await create(
    {
      workDir: tmp(),
      codeDir: ROOT,
      log: () => {},
      now: Date.now(),
      sessions: set.sessions,
      pages: set.pages
    },
    plant
  )
  return { set, adapter }
}

describe('the Harnu adapter', () => {
  it('answers as the app does and catches up only at the next start', async () => {
    const set = await loadSet(SEED)
    const workDir = tmp()
    const now = Date.now()
    const env = { ...process.env }
    const adapter = await create({
      workDir,
      codeDir: ROOT,
      log: () => {},
      now,
      sessions: set.sessions,
      pages: set.pages
    })
    try {
      const { app, repo } = adapter
      expect(repo.startsWith(workDir)).toBe(true)
      const { memoryDir, checkout } = await app.resolveMemoryLocation(repo)

      await adapter.seedHistory(set.sessions.filter((s: Line) => s.history))
      await adapter.seedPages(byAge(set.pages as Line[]))

      // What a session is told as it starts, against the app's own answerers on the same start.
      const bootsAt = new Map<string, string>()
      for (const session of byAge(set.sessions.filter((s: Line) => !s.history) as Line[])) {
        await adapter.playSession(session)
        const asked = set.questions.some((q: Question) => q.ask === 'boot' && q.gold === session.id)
        if (!asked) continue
        const source = session.end === 'compact' ? 'compact' : 'startup'
        const told = await adapter.boot(source)
        const body = adapter.lastStart
        expect(body).toMatchObject({ source, cwd: repo })
        const handoff = await app.createSessionStartInjection()(body, {})
        const recap = await app.createRecapInjection()(body, {})
        expect(told).toBe([handoff?.context, recap].filter(Boolean).join('\n\n'))
        // A crash and a compaction are both told something the handoff alone does not hold.
        if (session.end !== 'clean') expect(recap).not.toBe('')
        bootsAt.set(session.id, told)
      }
      expect([...bootsAt.keys()].sort()).toEqual(['ajuste-tarifas', 'frost-fix', 'map-import'])

      // Before the next start, the sessions that ended have their digest and the crashed one none.
      const digestsOf = (id: string): number =>
        snapshot(join(memoryDir, 'sessions'))
          .map((line) => line.split(' ')[0])
          .filter((file) => file.endsWith('.md'))
          .filter((file) => readFileSync(file, 'utf8').includes(sessionUuid(id))).length
      expect(digestsOf('frost-fix')).toBeGreaterThan(0)
      expect(digestsOf('map-import')).toBe(0)
      expect(digestsOf('payroll-notes')).toBe(0)

      await adapter.nextStart()
      expect(digestsOf('map-import')).toBeGreaterThan(0)
      expect(digestsOf('payroll-notes')).toBe(0)

      // A search is queryMemory with the handler's options and `also`, each page read whole.
      const questions = set.questions.filter((q: Question) => q.ask === 'search')
      let units = 0
      let quotes = 0
      for (const question of questions) {
        const phrasings = set.phrasings.find(
          (p: { question: string }) => p.question === question.id
        )?.also
        for (const also of [undefined, phrasings ?? []]) {
          const got = await adapter.search(question.text, also)
          const answer = await app.queryMemory(memoryDir, question.text, {
            persist: true,
            globalRoot: app.globalRoot(),
            prompts: () =>
              app.searchPromptIndex(checkout, question.text, {
                build: true,
                denied: () => false,
                also
              }),
            ...(also ? { also } : {})
          })
          expect(got.units).toEqual(
            answer.pages.map((p: Page) => readFileSync(join(memoryDir, `${p.page}.md`), 'utf8'))
          )
          expect(got.quotes).toEqual(quotesOf(answer))
          expect(got.ms).toBeGreaterThanOrEqual(0)
          units += got.units.length
          quotes += got.quotes.length
        }
      }
      expect(units).toBeGreaterThan(0)
      expect(quotes).toBeGreaterThan(0)

      // A file a page names and the repository lost is one the app's own check finds.
      const found: string[][] = await adapter.findings()
      expect(found.flat().some((text) => text.includes('src/tariffs/rounding.ts'))).toBe(true)

      // The excluded folder left nothing stored.
      expect(await adapter.dump()).not.toContain('hawthorn58')
    } finally {
      await adapter.close()
    }
    expect(process.env.HOME).toBe(env.HOME)
  }, 300_000)

  it('files each digest under the day of its session', async () => {
    const { set, adapter } = await overSeed()
    try {
      const session = set.sessions.find((s: Line) => s.id === 'frost-fix') as Line
      expect(session.daysAgo).toBeGreaterThan(1)
      await adapter.playSession(session)
      const { memoryDir } = await adapter.app.resolveMemoryLocation(adapter.repo)
      const [page] = readdirSync(join(memoryDir, 'sessions'))
      const { startedAt, endedAt } = adapter.played
      // A digest is filed under its UTC day (`formatMemoryDate`), not the local one.
      const days = [startedAt, endedAt].map((at) => new Date(at).toISOString().slice(0, 10))
      expect(days).toContain(page.slice(0, 10))
    } finally {
      await adapter.close()
    }
  }, 120_000)

  it('counts what an agent must read to reach the text of the big page', async () => {
    const { set, adapter } = await overSeed()
    try {
      await adapter.playSession(set.sessions.find((s: Line) => s.id === 'frost-fix'))
      const small = byAge(set.pages as Line[]).filter((p) => !('supersedes' in p))
      await adapter.seedPages(small.filter((p) => !('contradicts' in p)).slice(0, 2))
      expect(await adapter.cost()).not.toHaveProperty('readPageNext')

      const big = makeFiller(set, 5).find((p: Line) => p.id === 'big')
      await adapter.seedPages([big])
      const tool = adapter.app.WIRED_TOOLS.find((t: { name: string }) => t.name === 'memory_read')
      const read = async (more: object): Promise<string> => {
        const args = { folder: adapter.repo, page: `pages/${big.kind}-big`, ...more }
        const ctx = { folder: adapter.repo, folders: [], denyFolders: [] }
        return (await tool.handler(tool.inputSchema.parse(args), ctx)).content[0].text
      }
      const first = await read({})
      // The default window stops before the body: front matter only.
      expect(first).not.toContain(big.body.slice(0, 40))
      const second = await read({ from_line: JSON.parse(first).nextLine })
      expect(second).toContain(big.body.slice(0, 40))
      const cost = await adapter.cost()
      expect(cost.readPage).toBe(first.length)
      expect(cost.readPageNext).toBe(second.length)
    } finally {
      await adapter.close()
    }
  }, 120_000)

  it('reads prompts, their replies and commands as quotes, on a checkout with and without them', () => {
    expect(quotesOf({ prompts: [{ text: 'a' }, { text: 'b' }] })).toEqual(['a', 'b'])
    expect(
      quotesOf({
        prompts: [{ text: 'a', reply: 'r' }, { text: 'b' }],
        commands: [
          { command: 'ls', output: 'x' },
          { command: 'pwd', output: '' },
          { command: 'id', output: 'y' }
        ]
      })
    ).toEqual(['a\nr', 'ls\nx', 'b', 'pwd', 'id\ny'])
    expect(quotesOf({})).toEqual([])
  })

  it('two runs are identical and stay in the sandbox', async () => {
    const box = tmp()
    const [standIn, runTmp, out, bin, xdg] = ['home', 'tmp', 'out', 'bin', 'xdg'].map((name) => {
      const dir = join(box, name)
      mkdirSync(dir)
      return dir
    })

    // A home that is not the run's: what is planted here must be neither read nor touched.
    const canary = `canary${process.pid}zz`
    for (const rel of [
      '.claude/projects/-w-app/5b6f0000-0000-4000-8000-000000000000.jsonl',
      '.claude/settings.json',
      '.harnu/memory/pages/decision-planted.md'
    ]) {
      mkdirSync(join(standIn, rel, '..'), { recursive: true })
      writeFileSync(join(standIn, rel), `{"planted":"${canary}"}\n`)
    }
    const planted = snapshot(standIn)

    // No `claude` on PATH: node, git and taskset only.
    const which = (name: string): string | undefined =>
      (process.env.PATH ?? '')
        .split(delimiter)
        .map((dir) => join(dir, name))
        .find((file) => existsSync(file))
    symlinkSync(process.execPath, join(bin, 'node'))
    symlinkSync(realpathSync(which('git') as string), join(bin, 'git'))
    const taskset = which('taskset')
    if (taskset) symlinkSync(taskset, join(bin, 'taskset'))

    // The network unreachable: a socket or a name lookup throws and is written down.
    const reached = join(box, 'network.log')
    const guard = join(box, 'guard.cjs')
    writeFileSync(
      guard,
      `const fs = require('node:fs'), net = require('node:net'), dns = require('node:dns')
const stop = (what) => { fs.appendFileSync(${JSON.stringify(reached)}, what + '\\n'); throw new Error('network: ' + what) }
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const to = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (to && typeof to === 'object' ? to.path : typeof to === 'string' && isNaN(Number(to))) return connect.apply(this, args)
  stop('connect')
}
for (const name of ['lookup', 'resolve']) dns[name] = () => stop(name)
dns.promises.lookup = async () => stop('lookup')
`
    )
    // A lock folder of the test's own: a comparison run beside it neither stops it nor is stopped.
    const lockDir = join(box, 'lock-dir')
    mkdirSync(lockDir)
    const mine = lockPath(lockDir)
    const driver = join(box, 'run.mjs')
    writeFileSync(
      driver,
      `import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { lockPath, main } from ${JSON.stringify(join(ROOT, 'scripts/memory-bench-parity.mjs'))}
// Only the lock's folder is handed in: the runner names the file and takes it as in any run.
const lockDir = ${JSON.stringify(lockDir)}
const mine = lockPath(lockDir)
const held = () => existsSync(mine) && readFileSync(mine, 'utf8') === String(process.pid)
const seen = []
const argv = process.argv.slice(2)
const deps = { lockDir, log: (message) => (seen.push(held()), console.error(message)) }
if (argv[0] === '--fail') {
  argv.shift()
  deps.load = async () => ({
    create: async () => {
      seen.push(held())
      throw new Error('planted failure')
    }
  })
}
try {
  await main(argv, deps)
} finally {
  writeFileSync(${JSON.stringify(join(box, 'lock.json'))}, JSON.stringify({ seen, left: held() }))
}
`
    )
    const lockSeen = (): { seen: boolean[]; left: boolean } =>
      JSON.parse(readFileSync(join(box, 'lock.json'), 'utf8'))

    const ran = (program: string, args: string[]): boolean =>
      spawnSync(program, args, { stdio: 'ignore' }).status === 0
    const noNet = ran('unshare', ['--map-current-user', '-n', 'true'])
    const trace = join(box, 'trace.txt')
    const traced = ran('strace', ['-f', '-qq', '-o', '/dev/null', 'true'])
    const pages = readFileSync(join(PUBLIC, 'pages.jsonl'), 'utf8').trim().split('\n').length + 20

    const run = async (name: string, strace: boolean, fail: string[] = []): Promise<Result> => {
      const file = join(out, `${name}.json`)
      let argv = [
        process.execPath,
        driver,
        ...fail,
        ...['--tool', 'harnu', '--set', 'public', '--pages', String(pages), '--out', file]
      ]
      if (strace && traced) {
        argv = ['strace', '-f', '-y', '-qq', '-s', '512', '-e', 'trace=%file', '-o', trace, ...argv]
      }
      if (noNet) argv = ['unshare', '--map-current-user', '-n', ...argv]
      // strace and unshare are found by the test's own PATH; the run itself gets `bin` alone.
      const [program, ...rest] = argv.map((arg, i) =>
        i < argv.indexOf(process.execPath) && (arg === 'strace' || arg === 'unshare')
          ? (which(arg) as string)
          : arg
      )
      const { stdout, stderr } = await promisify(execFile)(program, rest, {
        cwd: box,
        maxBuffer: 1 << 25,
        env: {
          HOME: standIn,
          PATH: bin,
          TMPDIR: runTmp,
          XDG_CONFIG_HOME: xdg,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_OPTIONAL_LOCKS: '0',
          NODE_OPTIONS: `--require ${guard}`
        }
      })
      const text = readFileSync(file, 'utf8')
      expect(`${text}${stdout}${stderr}`).not.toContain(canary)
      return JSON.parse(text)
    }

    const butForMs = (result: Result): Result => {
      const { ms, metrics, ...rest } = result
      expect(ms).toBeDefined()
      return {
        ...rest,
        metrics: Object.fromEntries(
          Object.entries(metrics).filter(([key]) => !/(^|\.)ms\./.test(key))
        )
      }
    }

    const first = await run('first', true)
    // Held while the run goes on, and gone once it ends.
    expect(lockSeen().seen).toContain(true)
    expect(lockSeen().left).toBe(false)
    const second = await run('second', false)
    // Gone too when the run fails.
    await expect(run('failed', false, ['--fail'])).rejects.toThrow(/planted failure/)
    expect(lockSeen()).toEqual({ seen: [true], left: false })
    expect(existsSync(join(out, 'failed.json'))).toBe(false)
    expect(butForMs(second)).toEqual(butForMs(first))
    expect(Object.keys(first.metrics).length).toBeGreaterThan(10)

    expect(snapshot(standIn)).toEqual(planted)
    expect(existsSync(reached) ? readFileSync(reached, 'utf8') : '').toBe('')
    // The runner removes each work folder.
    expect(readdirSync(runTmp).filter((name) => name.startsWith('memory-parity-'))).toEqual([])

    if (traced) {
      const real = userInfo().homedir
      const forbidden = [standIn, join(real, '.claude'), join(real, '.harnu')]
      const allowed = [box, '/dev', '/proc']
      const inside = (file: string, dirs: string[]): boolean =>
        dirs.some((dir) => file === dir || file.startsWith(`${dir}/`))
      const touched: string[] = []
      const written: string[] = []
      for (const line of readFileSync(trace, 'utf8').split('\n')) {
        const call = /^\d+\s+(\w+)\((.*)$/.exec(line)
        if (!call || / = -1 /.test(line)) continue
        const [, name, args] = call
        const cwd = /AT_FDCWD<([^>]*)>/.exec(args)?.[1]
        const paths = [...args.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1])
        const whole = paths.map((p) => (p.startsWith('/') || !cwd ? p : join(cwd, p)))
        const writes =
          (/^(open|openat|openat2)$/.test(name) && /O_(WRONLY|RDWR|CREAT|TRUNC)/.test(args)) ||
          /^(creat|mkdir|mkdirat|rename|renameat2?|unlink|unlinkat|rmdir|truncate|link|linkat)$/.test(
            name
          )
        if (/^(open|openat|openat2|creat)$/.test(name) || writes) {
          touched.push(...whole.filter((p) => inside(p, forbidden)))
        }
        if (writes) written.push(...whole.filter((p) => p.startsWith('/') && !inside(p, allowed)))
      }
      expect(touched).toEqual([])
      expect(written).toEqual([])
      const locked = readFileSync(trace, 'utf8')
        .split('\n')
        .filter((line) => line.includes(`"${mine}"`))
      expect(locked.some((line) => /O_CREAT\|O_EXCL/.test(line))).toBe(true)
      expect(locked.some((line) => /unlink/.test(line))).toBe(true)
      // The trace was read: the runs' own writes are in it.
      expect(readFileSync(trace, 'utf8')).toContain(runTmp)
    }

    // The guard itself: a work folder that is, holds or lies inside the account's own is refused.
    const fake = tmp()
    chmodSync(fake, 0o700)
    const context = { codeDir: ROOT, log: () => {}, now: Date.now(), sessions: [] }
    for (const workDir of [fake, join(fake, '.claude', 'w'), join(fake, '.harnu', 'w')]) {
      mkdirSync(workDir, { recursive: true })
      await expect(create({ ...context, workDir }, { realHome: fake })).rejects.toThrow(/real home/)
    }
    await expect(
      create({ ...context, workDir: fake }, { realHome: join(fake, 'me') })
    ).rejects.toThrow(/real home/)
  }, 900_000)
})

// What the app does when something of it breaks: it answers with less, and says so only in a field
// of the answer or in a log. A run that scored that would call a broken part a miss.
describe('the Harnu adapter: a failure is never a miss', () => {
  type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
  const state = { broken: false }
  const fail = (): never => {
    throw new Error('planted')
  }
  /** The app with one tool's handler replaced once `state.broken` is set. */
  const withTool = (name: string, instead: (answer: Any) => Any) => (app: Any) => ({
    ...app,
    WIRED_TOOLS: app.WIRED_TOOLS.map((tool: Any) =>
      tool.name !== name
        ? tool
        : {
            ...tool,
            handler: async (...args: Any[]) => {
              const answer = await tool.handler(...args)
              return state.broken ? instead(answer) : answer
            }
          }
    )
  })
  const changed = (change: object) => (answer: Any) => {
    const body = { ...JSON.parse(answer.content[0].text), ...change }
    return { ...answer, content: [{ type: 'text', text: JSON.stringify(body) }] }
  }

  /** A repository no session was played in has no prompt index to search yet. */
  async function ready(adapter: Any, set: Any): Promise<void> {
    await adapter.playSession(set.sessions.find((s: Line) => s.id === 'frost-fix'))
    await adapter.nextStart()
  }

  async function run(plant: object, work: (adapter: Any, set: Any) => Promise<void>) {
    state.broken = false
    const { set, adapter } = await overSeed(plant)
    try {
      await work(adapter, set)
    } finally {
      await adapter.close()
    }
  }

  it('stops at a search whose prompt search fails', async () => {
    const index = (deps: Any) => ({
      ...deps,
      // Asked on every search; the switch's own answer is remembered between them.
      switchStamp: () => (state.broken ? fail() : deps.switchStamp())
    })
    await run({ index }, async (adapter, set) => {
      await ready(adapter, set)
      await expect(adapter.search('tariff rounding')).resolves.toHaveProperty('units')
      state.broken = true
      await expect(adapter.search('tariff rounding')).rejects.toThrow(/promptIndex "unavailable"/)
    })
  }, 120_000)

  it('stops at a search whose link index was cut at its time limit', async () => {
    const app = withTool('memory_query', changed({ graph: 'unavailable' }))
    await run({ app }, async (a, set) => {
      await ready(a, set)
      state.broken = true
      await expect(a.search('tariff rounding')).rejects.toThrow(
        /link index was cut at its time limit.*quiet machine/
      )
    })
  }, 120_000)

  it('stops at a call that gets no answer in time', async () => {
    const never = () => new Promise(() => {})
    const plant = { app: withTool('memory_query', never), callLimitMs: 10_000 }
    await run(plant, async (adapter, set) => {
      await ready(adapter, set)
      state.broken = true
      await expect(adapter.search('tariff rounding')).rejects.toThrow(/memory_query.*no answer/)
    })
  }, 120_000)

  it('stops at the next start when a digest fails', async () => {
    const engine = (deps: Any) => ({
      ...deps,
      writeDigest: (...args: Any[]) => (state.broken ? fail() : deps.writeDigest(...args))
    })
    await run({ engine }, async (adapter, set) => {
      await adapter.playSession(set.sessions.find((s: Line) => s.id === 'map-import'))
      state.broken = true
      await expect(adapter.nextStart()).rejects.toThrow(/digest failed.*planted/)
    })
  }, 120_000)

  it('stops at a start text that took as long as the app gives itself', async () => {
    // Two readings for each start: before it and after it.
    const ticks = [0, 599, 1000, 1600]
    await run({ stopwatch: () => ticks.shift() }, async (adapter, set) => {
      await adapter.playSession(set.sessions.find((s: Line) => s.id === 'frost-fix'))
      await expect(adapter.boot('startup')).resolves.toBeTypeOf('string')
      await expect(adapter.boot('startup')).rejects.toThrow(
        /session "frost-fix" took 600 ms.*quiet machine/
      )
    })
  }, 120_000)

  it('stops when the index holds no prompts of a session that was played', async () => {
    // A transcript the index cannot read: it keeps nothing of it and says nothing.
    const index = (deps: Any) => ({
      ...deps,
      sessions: async () =>
        (await deps.sessions()).map((s: Any) => ({
          ...s,
          transcriptPath: `${s.transcriptPath}.unreadable`
        }))
    })
    await run({ index }, async (adapter, set) => {
      await adapter.playSession(set.sessions.find((s: Line) => s.id === 'frost-fix'))
      await expect(adapter.nextStart()).rejects.toThrow(
        /no prompts.*session "frost-fix".*quiet machine/
      )
    })
  }, 120_000)

  it('stops when a session that was played has no digest after the next start', async () => {
    // Said to be written, and nothing was.
    const engine = (deps: Any) => ({ ...deps, writeDigest: async () => ({ ok: true }) })
    await run({ engine }, async (adapter, set) => {
      await adapter.playSession(set.sessions.find((s: Line) => s.id === 'frost-fix'))
      await expect(adapter.nextStart()).rejects.toThrow(
        /no digest.*session "frost-fix".*quiet machine/
      )
    })
  }, 120_000)

  it('stops when the memory checks never look at the code', async () => {
    const app = (real: Any) => ({
      ...real,
      checkMemory: async () => ({ flags: [], ids: new Map(), codeChecked: false })
    })
    await run({ app, checkPauseMs: 1 }, async (adapter) => {
      await expect(adapter.findings()).rejects.toThrow(/codeChecked/)
    })
  }, 120_000)

  /** An app whose search answers in part `times` times, each way it says so, then whole. */
  const inPart = (times: { left: number }) =>
    withTool('memory_query', (answer: Any) => {
      if (times.left === 0) return answer
      times.left--
      const said = times.left % 2 ? { promptIndex: 'unavailable' } : { graph: 'unavailable' }
      return changed(said)(answer)
    })

  it('asks again for an answer in part when only counts are read', async () => {
    const times = { left: 2 }
    const whole: string[][] = []
    await run({ app: inPart(times), patient: true, askPauseMs: 1 }, async (adapter, set) => {
      await ready(adapter, set)
      const question = set.questions.find((q: Question) => q.ask === 'search')
      state.broken = true
      whole.push((await adapter.search(question.text)).units)
      expect(times.left).toBe(0)
      whole.push((await adapter.search(question.text)).units)
    })
    expect(whole[0]).toEqual(whole[1])
  }, 120_000)

  it('says which question and which answer it is still waiting for', async () => {
    const times = { left: 41 }
    const said: string[] = []
    const log = (message: string): void => void said.push(message)
    const set = await loadSet(SEED)
    const context = { workDir: tmp(), codeDir: ROOT, log, now: Date.now() }
    const adapter = await create(
      { ...context, sessions: set.sessions, pages: set.pages },
      { app: inPart(times), patient: true, askPauseMs: 1 }
    )
    state.broken = false
    try {
      await ready(adapter, set)
      const question = set.questions.find((q: Question) => q.ask === 'search')
      state.broken = true
      await adapter.search(question.text)
      expect(said.filter((m) => m.startsWith('harnu: still waiting'))).toEqual([
        expect.stringMatching(/after 40 asks: a whole answer to ".+" \(promptIndex .+graph .+\)/)
      ])
    } finally {
      await adapter.close()
    }
  }, 120_000)

  it('refuses an answer in part when its time is read', async () => {
    await run({ app: inPart({ left: 2 }) }, async (adapter, set) => {
      await ready(adapter, set)
      state.broken = true
      const question = set.questions.find((q: Question) => q.ask === 'search')
      await expect(adapter.search(question.text)).rejects.toThrow(/graph|promptIndex/)
    })
  }, 120_000)

  it('asks again for a start text cut by time when only counts are read', async () => {
    // Two readings for each try: two that are too slow, then one in time.
    const ticks = [0, 600, 1000, 1700, 2000, 2010]
    const patient = { stopwatch: () => ticks.shift(), patient: true, askPauseMs: 1 }
    await run(patient, async (adapter, set) => {
      await adapter.playSession(set.sessions.find((s: Line) => s.id === 'frost-fix'))
      expect(await adapter.boot('startup')).not.toBe('')
      expect(ticks).toEqual([])
    })
  }, 120_000)
})

// The app trusts what it kept of a page only when the file is at least two seconds older than its
// clock. With the clock behind the seeded files, every search read the whole memory again, which
// no real start does: the pages were written before the app started.
describe('the Harnu adapter: the next start finds pages written before it', () => {
  it('stands after every seeded file, so a second search reads no page again', async () => {
    const { set, adapter } = await overSeed()
    try {
      await adapter.seedHistory(set.sessions.filter((s: Line) => s.history))
      await adapter.seedPages(byAge(set.pages as Line[]))
      await adapter.playSession(set.sessions.find((s: Line) => s.id === 'frost-fix'))
      await adapter.nextStart()

      const { memoryDir } = await adapter.app.resolveMemoryLocation(adapter.repo)
      const files = [memoryDir, adapter.app.globalRoot()].flatMap((dir: string) =>
        snapshot(dir)
          .map((line) => line.split(' ')[0])
          .filter((file) => file.endsWith('.md'))
      )
      expect(files.length).toBeGreaterThan(set.pages.length)
      for (const file of files) {
        expect(adapter.now() - lstatSync(file).ctimeMs, file).toBeGreaterThan(2000)
      }

      const question = set.questions.find((q: Question) => q.ask === 'search')
      const reads = vi.spyOn(fsp, 'readFile')
      const pagesRead = (): string[] =>
        reads.mock.calls.map(([file]) => String(file)).filter((file) => files.includes(file))
      try {
        // After the search, the adapter itself reads each page it was answered with, once: those
        // reads are counted out. The first search reads the memory, so the count sees a read.
        const first = await adapter.search(question.text)
        expect(pagesRead().length).toBeGreaterThan(first.units.length + set.pages.length)
        reads.mockClear()
        const second = await adapter.search(question.text)
        expect(pagesRead()).toHaveLength(second.units.length)
      } finally {
        reads.mockRestore()
      }
    } finally {
      await adapter.close()
    }
  }, 120_000)
})
