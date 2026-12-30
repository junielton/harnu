import { describe, it, expect, afterAll } from 'vitest'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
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
      sessions: set.sessions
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
              app.searchPromptIndex(checkout, question.text, { build: true, denied: () => false }),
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

      // The excluded folder left nothing stored.
      expect(await adapter.dump()).not.toContain('hawthorn58')
    } finally {
      await adapter.close()
    }
    expect(process.env.HOME).toBe(env.HOME)
  }, 300_000)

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
    const driver = join(box, 'run.mjs')
    writeFileSync(
      driver,
      `import { main } from ${JSON.stringify(join(ROOT, 'scripts/memory-bench-parity.mjs'))}
await main(process.argv.slice(2), { lockFile: ${JSON.stringify(join(box, 'lock'))} })
`
    )

    const ran = (program: string, args: string[]): boolean =>
      spawnSync(program, args, { stdio: 'ignore' }).status === 0
    const noNet = ran('unshare', ['--map-current-user', '-n', 'true'])
    const trace = join(box, 'trace.txt')
    const traced = ran('strace', ['-f', '-qq', '-o', '/dev/null', 'true'])
    const pages = readFileSync(join(PUBLIC, 'pages.jsonl'), 'utf8').trim().split('\n').length + 20

    const run = async (name: string, strace: boolean): Promise<Result> => {
      const file = join(out, `${name}.json`)
      let argv = [
        process.execPath,
        driver,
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
    const second = await run('second', false)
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
      const written: { pid: string; path: string }[] = []
      const runnersGit = new Set<string>()
      for (const line of readFileSync(trace, 'utf8').split('\n')) {
        const call = /^(\d+)\s+(\w+)\((.*)$/.exec(line)
        if (!call || / = -1 /.test(line)) continue
        const [, pid, name, args] = call
        if (name === 'execve' && args.includes(`["git", "-C", "${ROOT}", "status"`)) {
          runnersGit.add(pid)
        }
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
        if (!writes) continue
        for (const path of whole) {
          if (path.startsWith('/') && !inside(path, allowed)) written.push({ pid, path })
        }
      }
      expect(touched).toEqual([])
      // The runner names the commit under test with `git status`, which may refresh git's own
      // index in that checkout. That one process's write is excused, and it is not the adapter's.
      const gitDir = execFileSync('git', ['-C', ROOT, 'rev-parse', '--absolute-git-dir'])
        .toString()
        .trim()
      const index = [join(gitDir, 'index'), join(gitDir, 'index.lock')]
      expect(
        written.filter((w) => !(runnersGit.has(w.pid) && index.includes(w.path))).map((w) => w.path)
      ).toEqual([])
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
