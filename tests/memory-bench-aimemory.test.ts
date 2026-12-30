import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  create,
  fetchDownloads,
  loadPins,
  spawnDocker,
  OPTIONS
} from '../scripts/memory-bench-aimemory.mjs'
import { main } from '../scripts/memory-bench-parity.mjs'
import { mkRealTmp } from './helpers/tmp'

/**
 * The ai-memory adapter of the memory parity benchmark (spec
 * docs/specs/2026-12-29-memory-parity-proof/spec.md, S-5, AC-7). `docker` is a fake that answers
 * from memory: nothing is downloaded, installed or started here.
 */

const ROOT = resolve(__dirname, '..')
const TMP = mkRealTmp('parity-aimemory-')
afterAll(() => rmSync(TMP, { recursive: true, force: true }))

const tmp = (): string => mkdtempSync(join(TMP, 'd-'))
const sha = (text: string): string => createHash('sha256').update(text).digest('hex')

const APP = '/data/work/app'
const PRIVATE = '/data/work/private'
const DIGEST = `sha256:${sha('the image')}`
const IMAGE = `akitaonrails/ai-memory@${DIGEST}`
const NOW = Date.parse('2026-12-30T12:00:00Z')

// ---- what a run needs, invented ----------------------------------------------------------------

const MODEL = { 'config.json': 'c', 'tokenizer.json': 't', 'model.safetensors': 'm' }

function pinsFor(digest = DIGEST) {
  return {
    version: '3.8.1',
    image: { repository: 'akitaonrails/ai-memory', digest },
    model: {
      name: 'all-MiniLM-L6-v2',
      url: 'https://models.invalid/minilm',
      files: Object.entries(MODEL).map(([name, text]) => ({ name, sha256: sha(text) }))
    }
  }
}

function cacheWith(files: Record<string, string> = MODEL): string {
  const cache = tmp()
  mkdirSync(join(cache, 'all-MiniLM-L6-v2'))
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(cache, 'all-MiniLM-L6-v2', name), text)
  }
  return cache
}

// ---- a docker that only remembers --------------------------------------------------------------

type Hook = { event: string; cwd: string; env: string[]; argv: string[]; payload: Any }
/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any

interface Options {
  /** Changes what `docker inspect` says of the container. */
  tamper?: (info: Any) => void
  repoDigests?: string[]
  /** A command that answers with a failure. */
  fail?: (args: string[]) => boolean
  findings?: Any[]
  /** The install stores no mode, or writes its hooks where the live ones are. */
  install?: 'ignored' | 'live'
  /** Events ai-memory loses between the hook and its store. */
  lose?: (hook: Hook) => boolean
  /** The history is not imported on its own. */
  noImport?: boolean
  /** Only the first so many history transcripts are imported. */
  imports?: number
  /** `ai-memory backfill`, run by hand, takes nothing. */
  emptyBackfill?: boolean
  /** The server keeps no reply although assistant capture was asked for. */
  noReplies?: boolean
  /** The server keeps its embedder although it was switched off. */
  ignoresOff?: boolean
  /** Reading a session back fails with this. */
  failRead?: string
  /** Changes what `ai-memory status` says, `restarts` times after the first start. */
  status?: (report: Any, restarts: number) => void
  /** The answers of `memory_query` and of a session start hook, as text. */
  query?: string
  start?: { stdout: string; stderr?: string }
  body?: (path: string, restarts: number, args: Any) => string
  /** How many events the spool still holds, every time it is asked. */
  unsent?: string
  host?: string
  server?: string
  leftover?: string
}

function fakeDocker(options: Options = {}) {
  const calls: { args: string[]; detached?: boolean; interactive?: boolean }[] = []
  const hooks: Hook[] = []
  /** The hooks ai-memory did not drop, as its own gates would decide (hook.rs, plugin_origin.rs). */
  const captured: Hook[] = []
  /** Every marker file that was copied in, by folder. */
  const markers = new Map<string, string>()
  const rules = { allowlist: false, liveHooks: false }
  /** Human prompts of every transcript that was there before the first event. */
  const history = new Map<string, number>()
  const transcripts = new Map<string, number>()
  const take = (): void => {
    for (const [id, prompts] of [...transcripts].slice(0, options.imports)) history.set(id, prompts)
  }
  const links: string[] = []
  const restarts = (): number => reached.filter((r) => r === 'restart').length
  function observed(session: string, kind: string): number | undefined {
    const own = captured.filter((h) => h.payload.session_id === session)
    if (own.length === 0 && !history.has(session)) return undefined
    const event = kind === 'user-prompt' ? 'user-prompt-submit' : kind
    const kept = own.filter((h) => h.event === event && !options.lose?.(h)).length
    return kept + (kind === 'user-prompt' ? (history.get(session) ?? 0) : 0)
  }
  /** The `stop` events of a session, as its observations tell them: a reply only when both halves
   *  of the opt-in are on (docs of `capture_assistant` in the tool's config file). */
  function stops(session: string): { body: string }[] {
    const server = calls.some((c) => c.args.includes('AI_MEMORY_CAPTURE_ASSISTANT=true'))
    return captured
      .filter((h) => h.payload.session_id === session && h.event === 'stop')
      .map((h) => {
        const kept = server && h.argv.includes('--capture-assistant') && !options.noReplies
        return { body: (kept && h.payload.last_assistant_message) || 'stop' }
      })
  }
  function status(): string {
    const written =
      tools.filter((t) => t.name === 'memory_write_page').length +
      commands.filter((c) => c.includes(' write-page ')).length
    const off =
      calls.some((c) => c.args.includes('AI_MEMORY_EMBEDDING_PROVIDER=none')) && !options.ignoresOff
    const report = {
      counts: { pages_latest: written },
      derived: { embedding_rows: off ? 0 : written, latest_pages_missing_embeddings: 0 },
      providers: { embedding: { status: off ? 'disabled' : 'ok' } }
    }
    options.status?.(report, restarts())
    return JSON.stringify(report)
  }
  const admits = (cwd: string): boolean => !rules.allowlist || markers.has(cwd)
  const isCopy = (env: string[]): boolean =>
    rules.liveHooks && env.includes('AI_MEMORY_HOOK_ORIGIN=claude-code-plugin')
  const tools: { name: string; args: Any; cwd: string }[] = []
  const commands: string[] = []
  const copies: string[][] = []
  const containers = new Map<string, Any>()
  const volumes = new Set<string>()
  /** One list of what reached the container, in order. */
  const reached: string[] = []

  const ok = (stdout = '', stderr = '') => ({ code: 0, stdout, stderr })
  const no = (stderr: string) => ({ code: 1, stdout: '', stderr })

  function inspectOf(args: string[]): Any {
    const all = (flag: string): string[] =>
      args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []))
    const one = (flag: string): string => all(flag)[0]
    const mounts = all('--mount').map((m) =>
      Object.fromEntries(m.split(',').map((p) => p.split('=')))
    )
    return {
      Config: { Image: args.at(-1) },
      HostConfig: {
        NetworkMode: one('--network'),
        CapDrop: all('--cap-drop'),
        CapAdd: null,
        Binds: null,
        VolumesFrom: null,
        DeviceRequests: null,
        MemorySwap: one('--memory-swap') === '4g' ? 4 * 1024 ** 3 : -1,
        CgroupnsMode: one('--cgroupns'),
        SecurityOpt: all('--security-opt'),
        Privileged: args.includes('--privileged'),
        Memory: one('--memory') === '4g' ? 4 * 1024 ** 3 : 0,
        PidsLimit: Number(one('--pids-limit')),
        NanoCpus: Number(one('--cpus')) * 1e9,
        CpuShares: Number(one('--cpu-shares')),
        PortBindings: {},
        Devices: [],
        PidMode: '',
        IpcMode: one('--ipc') ?? 'shareable',
        UTSMode: '',
        UsernsMode: ''
      },
      NetworkSettings: { Networks: { [one('--network')]: {} }, Ports: {} },
      Mounts: mounts.map((m) => ({ Type: m.type, Name: m.src, Destination: m.dst }))
    }
  }

  function tool(name: string | undefined, args: Any): string {
    if (name === undefined) {
      return JSON.stringify(
        [
          { name: 'memory_query', description: 'Search', inputSchema: { type: 'object' } },
          { name: 'memory_briefing', description: 'Brief', inputSchema: { type: 'object' } }
        ],
        null,
        2
      )
    }
    if (name === 'memory_query') {
      if (options.query !== undefined) return options.query
      const n = args.query.split(' ')[0]
      return JSON.stringify({
        hits: [{ path: `notes/${n}.md` }, { path: 'notes/shared.md' }],
        raw_hits: [{ id: `o-${n}`, title: 'Prompt', snippet: 'the <mark>word</mark> here' }]
      })
    }
    if (name === 'memory_read_page') {
      const body = options.body?.(args.path, restarts(), args) ?? `BODY of ${args.path}`
      return JSON.stringify({ path: args.path, body, truncated: false })
    }
    if (name === 'memory_install_self_routing') {
      return JSON.stringify({ markered_block: 'ROUTING BLOCK' })
    }
    if (name === 'memory_briefing') return '{"recent":[]}'
    return '{}'
  }

  function inContainer(args: string[], input: string) {
    let i = 1
    let cwd = ''
    const env: string[] = []
    while (args[i].startsWith('-')) {
      if (args[i] === '-w') cwd = args[++i]
      else if (args[i] === '-e') env.push(args[++i])
      i++
    }
    const [program, ...rest] = args.slice(i + 1)
    if (program === 'rm') {
      reached.push(`rm ${rest.join(' ')}`)
      return ok()
    }
    if (program === 'sh' && rest.length === 0) return ok()
    if (program === 'sh') {
      const [, script, , ...more] = rest
      if (script.includes('# timed')) {
        const answer = inContainer([...args.slice(0, i + 1), 'ai-memory', 'call', ...more], input)
        return { ...answer, stderr: `__ms ${more[0] === 'memory_status' ? 20 : 50}\n` }
      }
      if (script.includes('# imported')) return ok()
      if (script.includes('# unsent')) return ok(options.unsent ?? '0\n')
      if (script.includes('# fingerprint')) return ok('same  -\n')
      if (script.includes('# stored')) return ok('STORED TEXT')
      return no(`unknown script: ${script}`)
    }
    if (program !== 'ai-memory') return no(`unknown program: ${program}`)
    const [command, ...tail] = rest
    if (command === 'hook') {
      const event = tail[tail.indexOf('--event') + 1]
      const payload = JSON.parse(input)
      if (tail.includes('--check-capture')) {
        const answer = {
          admits_capture: admits(payload.cwd),
          event_admits_capture: !isCopy(env)
        }
        return ok(JSON.stringify(answer))
      }
      if (hooks.length === 0 && !options.noImport) take()
      hooks.push({ event, cwd, env, argv: rest, payload })
      if (admits(payload.cwd) && !isCopy(env)) captured.push(hooks.at(-1)!)
      reached.push(`hook ${event} ${cwd}`)
      if (event !== 'session-start') return ok('{}')
      if (options.start) return ok(options.start.stdout, options.start.stderr)
      return ok(
        `${JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'SessionStart',
            additionalContext: `BOOT ${payload.source}`
          }
        })}\n`
      )
    }
    if (command === 'call') {
      const [name, json] = tail
      const parsed = json === undefined ? undefined : JSON.parse(json)
      tools.push({ name, args: parsed, cwd })
      reached.push(`call ${name ?? '(list)'}`)
      if (name === 'memory_read_session_observations') {
        if (options.failRead) return no(options.failRead)
        const total = observed(parsed.session_id, parsed.kinds[0])
        if (total === undefined) return no(`session ${parsed.session_id} not found`)
        const observations = parsed.kinds[0] === 'stop' ? stops(parsed.session_id) : []
        return ok(JSON.stringify({ total, observations }))
      }
      return ok(tool(name, parsed))
    }
    commands.push(`${cwd} ${rest.join(' ')}`)
    reached.push(command)
    if (command === 'write-page') return ok()
    if (command === 'status') return ok(status())
    if (command === 'backfill') {
      if (!options.emptyBackfill) take()
      return ok(JSON.stringify({ imported_sessions: history.size, skipped_non_empty: false }))
    }
    if (command === 'install-hooks') {
      if (options.install === 'ignored') return ok()
      const file = tail.indexOf('--config-file')
      rules.allowlist = tail.join(' ').includes('--capture-mode allowlist')
      rules.liveHooks = options.install === 'live' || file < 0
      return ok()
    }
    if (command === 'forget-sweep') return ok()
    if (command === 'lint') return ok(JSON.stringify({ findings: options.findings ?? [] }))
    return no(`unknown command: ${command}`)
  }

  const docker = async (
    args: string[],
    opts: { input?: string | Buffer; detached?: boolean; interactive?: boolean } = {}
  ) => {
    calls.push({ args, detached: opts.detached, interactive: opts.interactive })
    if (options.fail?.(args)) return no('fake failure')
    const [verb, sub] = args
    if (verb === 'context') return ok(`${options.host ?? 'unix:///var/run/docker.sock'}\n`)
    if (verb === 'version') return ok(`${options.server ?? 'linux/amd64'}\n`)
    if (verb === 'ps') return ok(options.leftover ?? '')
    if (verb === 'image') return ok(JSON.stringify(options.repoDigests ?? [IMAGE]))
    if (verb === 'volume' && sub === 'create') {
      volumes.add(args.at(-1)!)
      return ok()
    }
    if (verb === 'volume' && sub === 'rm') {
      volumes.delete(args.at(-1)!)
      return ok()
    }
    if (verb === 'create') {
      containers.set(args[args.indexOf('--name') + 1], inspectOf(args))
      return ok()
    }
    if (verb === 'inspect') {
      const info = containers.get(args.at(-1)!)
      if (!info) return no('No such object')
      const copy = structuredClone(info)
      options.tamper?.(copy)
      return ok(JSON.stringify([copy]))
    }
    if (verb === 'cp') {
      const file = join(tmp(), 'copied.tar')
      writeFileSync(file, opts.input as Buffer)
      const names = execFileSync('tar', ['-tf', file], { encoding: 'utf8' }).split('\n')
      const listing = execFileSync('tar', ['-tvf', file], { encoding: 'utf8' }).split('\n')
      links.push(...listing.filter((line) => line.startsWith('l')))
      for (const name of names.filter((n) => n.endsWith('.jsonl') && hooks.length === 0)) {
        const text = execFileSync('tar', ['-xOf', file, name], { encoding: 'utf8' })
        const lines = text
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
        const prompts = lines.filter((l) => l.origin?.kind === 'human').length
        transcripts.set(name.split('/').at(-1)!.replace('.jsonl', ''), prompts)
      }
      copies.push(names.filter(Boolean).map((n) => n.replace(/^\.\//, '')))
      for (const name of names.filter((n) => n.endsWith('/.ai-memory.toml'))) {
        const text = execFileSync('tar', ['-xOf', file, name], { encoding: 'utf8' })
        markers.set(`/data/${name.replace(/^\.\//, '').replace(/\/\.ai-memory\.toml$/, '')}`, text)
      }
      reached.push('cp')
      return ok()
    }
    if (verb === 'start' || verb === 'restart') {
      reached.push(verb)
      return ok()
    }
    if (verb === 'rm') {
      containers.delete(args.at(-1)!)
      return ok()
    }
    if (verb === 'exec') return inContainer(args, String(opts.input ?? ''))
    if (verb === 'pull') return ok()
    return no(`unknown docker command: ${verb}`)
  }

  return {
    docker,
    calls,
    hooks,
    captured,
    links,
    markers,
    tools,
    commands,
    copies,
    containers,
    volumes,
    reached
  }
}

type Fake = ReturnType<typeof fakeDocker>

const depsFor = (fake: Fake, more: Record<string, unknown> = {}) => ({
  docker: fake.docker,
  pins: pinsFor(),
  cacheDir: cacheWith(),
  sleep: async () => {},
  env: {},
  ...more
})

// ---- a small set -------------------------------------------------------------------------------

const user = (text: string) => ({ type: 'user', text })
const assistant = (text: string) => ({ type: 'assistant', text })
const shell = (text: string, output: string) => ({ type: 'tool', text, output })
const read = (text: string) => ({ type: 'tool', name: 'Read', text, output: 'content' })

const session = (id: string, daysAgo: number, events: unknown[], more: object = {}) => ({
  id,
  lang: 'en',
  daysAgo,
  end: 'clean',
  events,
  ...more
})

const OLD = session('s-old', 40, [user('The cobnut12 list'), assistant('Noted.')], {
  history: true
})
const CLEAN = session(
  's-clean',
  9,
  [user('The alert repeats'), shell('npm test', '12 passed'), assistant('Fixed.')],
  { commits: [{ path: 'src/alert.ts', content: 'export {}\n', message: 'Silence the alert' }] }
)
const COMPACT = session('s-compact', 5, [user('Import the list'), assistant('Halfway.')], {
  end: 'compact'
})
const CRASH = session('s-crash', 2, [user('Import the map'), read('src/map.ts')], { end: 'crash' })
const EXCLUDED = session('s-excl', 3, [user('The column is hawthorn58'), assistant('Added.')], {
  excluded: true
})
const SESSIONS = [OLD, CLEAN, COMPACT, EXCLUDED, CRASH]

const PAGES = [
  { id: 'p-winter', kind: 'decision', daysAgo: 30, title: 'Prune in winter', body: 'juniper6' },
  {
    id: 'p-summer',
    kind: 'rule',
    daysAgo: 24,
    title: 'Prune in summer',
    body: 'medlar2',
    contradicts: 'p-winter'
  },
  {
    id: 'p-round',
    kind: 'gotcha',
    daysAgo: 15,
    title: 'Rounding',
    body: 'damson5',
    files: ['src/rounding.ts'],
    supersedes: 'p-winter',
    expiresDaysAgo: 2
  },
  { id: 'big', kind: 'concept', daysAgo: 30, title: 'big', body: 'x '.repeat(100_000) }
]

async function adapterFor(fake: Fake, more: Record<string, unknown> = {}, run: object = {}) {
  const workDir = tmp()
  const context = { workDir, codeDir: ROOT, log: () => {}, now: NOW, sessions: SESSIONS }
  return create({ ...context, ...run }, depsFor(fake, more))
}

const removals = (fake: Fake): string[][] =>
  fake.calls.filter((c) => c.args[0] === 'rm' || c.args[1] === 'rm').map((c) => c.args)
const createArgs = (fake: Fake): string[] => fake.calls.find((c) => c.args[0] === 'create')!.args
const gone = (fake: Fake): boolean => fake.containers.size === 0 && fake.volumes.size === 0
const ran = (fake: Fake, verb: string): boolean => fake.calls.some((c) => c.args[0] === verb)

/** The benchmark's own command, on the seed set, with this adapter and the fake docker. */
function runSeed(fake: Fake, extra: string[] = []) {
  const dir = tmp()
  const deps = depsFor(fake)
  return main(['--tool', 'ai-memory', '--set', 'seed', '--pages', '40', ...extra], {
    load: async () => ({ create: (context: Any) => create(context, deps) }),
    lockFile: join(dir, 'lock'),
    log: () => {},
    print: () => {}
  })
}

// ---- AC-7 --------------------------------------------------------------------------------------

describe('memory-bench-aimemory', () => {
  it('counts the next read when the default one brings no body', async () => {
    const body = (_path: string, _restarts: number, args: Any) => (args.max_chars ? 'TEXT' : '')
    const fake = fakeDocker({ body })
    const adapter = await adapterFor(fake)
    const page = { id: 'p-long', kind: 'concept', daysAgo: 7, title: 'Long', body: 'b' }
    // Its repository has a commit once a session has made one.
    await adapter.playSession(CLEAN)
    await adapter.seedPages([page])
    const cost = await adapter.cost()
    const reads = fake.tools.filter((t) => t.name === 'memory_read_page').slice(-2)
    const file = reads[0].args.path
    expect(reads.map((t) => t.args)).toEqual([{ path: file }, { path: file, max_chars: 64_000 }])
    expect(cost.readPage).toBe(JSON.stringify({ path: file, body: '', truncated: false }).length)
    expect(cost.readPageNext).toBe(cost.readPage + 'TEXT'.length)
    await adapter.close()
  })

  it('removes in its container a file the repository lost', async () => {
    // `docker cp` only adds: without this, a file removed on this side would still be in there.
    const fake = fakeDocker()
    const page = { id: 'p-gone', kind: 'gotcha', daysAgo: 7, title: 'Old loader', body: 'b' }
    const adapter = await adapterFor(fake, {}, { pages: [{ ...page, files: ['src/old.ts'] }] })
    await adapter.seedHistory([OLD])
    expect(fake.reached.filter((r) => r.startsWith('rm '))).toEqual([])
    await adapter.playSession(COMPACT)
    expect(fake.reached).toContain(`rm -f -- ${APP}/src/old.ts`)
    expect(fake.reached.lastIndexOf('cp')).toBeLessThan(
      fake.reached.indexOf(`rm -f -- ${APP}/src/old.ts`)
    )
    await adapter.close()
  })

  it('refuses an open container and always cleans', async () => {
    // A network, a bind mount and another digest stop it before any call to ai-memory.
    const open: Options[] = [
      { tamper: (i) => (i.HostConfig.NetworkMode = 'bridge') },
      { tamper: (i) => i.Mounts.push({ Type: 'bind', Source: '/srv', Destination: '/x' }) },
      { repoDigests: [`akitaonrails/ai-memory@sha256:${sha('another')}`] }
    ]
    for (const options of open) {
      const fake = fakeDocker(options)
      await expect(adapterFor(fake)).rejects.toThrow()
      expect(ran(fake, 'exec')).toBe(false)
      expect(ran(fake, 'start')).toBe(false)
      expect(gone(fake)).toBe(true)
    }

    // A model file or a pin that is not what it says stops it before docker is asked anything.
    for (const more of [
      { cacheDir: cacheWith({ ...MODEL, 'model.safetensors': 'other' }) },
      { cacheDir: cacheWith({ 'config.json': 'c' }) },
      { pins: pinsFor('') }
    ]) {
      const fake = fakeDocker()
      await expect(adapterFor(fake, more)).rejects.toThrow()
      expect(fake.calls).toEqual([])
    }
    await expect(adapterFor(fakeDocker(), { pins: pinsFor('') })).rejects.toThrow(/no image digest/)

    // Success, `--shell` included: the run ends with neither container nor volume.
    const whole = fakeDocker()
    await runSeed(whole, ['--shell'])
    expect(whole.calls.some((c) => c.interactive)).toBe(true)
    expect(removals(whole).length).toBeGreaterThan(0)
    expect(gone(whole)).toBe(true)

    // The history session start comes before any other event and before any page.
    const first = whole.reached.find((r) => r.startsWith('hook') || r === 'call memory_write_page')
    expect(first).toBe(`hook session-start ${APP}`)
    expect(whole.hooks[0].payload.source).toBe('startup')

    // A failure in the middle of a run.
    const broken = fakeDocker({ fail: (args) => args.some((a) => a.includes('# timed')) })
    await expect(runSeed(broken)).rejects.toThrow()
    expect(gone(broken)).toBe(true)

    // An interrupt while a call is running: the runner calls close(), and a second signal to
    // the terminal must not stop the removal half way.
    const interrupted = fakeDocker()
    const adapter = await adapterFor(interrupted)
    expect(interrupted.containers.size).toBe(1)
    await Promise.all([adapter.close(), adapter.close()])
    expect(gone(interrupted)).toBe(true)
    for (const call of interrupted.calls.filter((c) => c.args.includes('rm'))) {
      expect(call.detached).toBe(true)
    }

    // A container that changed between creation and the first session is refused too.
    let looks = 0
    const changed = fakeDocker({
      tamper: (i) => {
        if (++looks > 1) i.HostConfig.NetworkMode = 'bridge'
      }
    })
    const late = await adapterFor(changed)
    await expect(late.seedHistory([OLD])).rejects.toThrow(/network/)
    expect(changed.hooks).toEqual([])
    await late.close()
    expect(gone(changed)).toBe(true)
  })

  it('refuses a container with network or host access', async () => {
    const opened: [string, (info: Any) => void][] = [
      ['network', (i) => (i.HostConfig.NetworkMode = 'host')],
      ['network', (i) => (i.NetworkSettings.Networks = { bridge: {} })],
      ['mount', (i) => i.Mounts.push({ Type: 'bind', Source: '/var/run/docker.sock' })],
      ['mount', (i) => i.Mounts.push({ Type: 'volume', Name: 'someone-elses' })],
      ['privileged', (i) => (i.HostConfig.Privileged = true)],
      ['capabilit', (i) => (i.HostConfig.CapAdd = ['SYS_ADMIN'])],
      ['capabilit', (i) => (i.HostConfig.CapDrop = [])],
      ['privilege', (i) => (i.HostConfig.SecurityOpt = [])],
      ['device', (i) => (i.HostConfig.Devices = [{ PathOnHost: '/dev/sda' }])],
      ['port', (i) => (i.HostConfig.PortBindings = { '49374/tcp': [{ HostPort: '1' }] })],
      ['namespace', (i) => (i.HostConfig.PidMode = 'host')],
      ['namespace', (i) => (i.HostConfig.IpcMode = 'host')],
      ['memory', (i) => (i.HostConfig.Memory = 0)],
      ['processes', (i) => (i.HostConfig.PidsLimit = 0)],
      ['CPU', (i) => (i.HostConfig.NanoCpus = 0)],
      ['priority', (i) => (i.HostConfig.CpuShares = 0)],
      ['image', (i) => (i.Config.Image = 'akitaonrails/ai-memory:latest')],
      // What cannot be told is refused: a field that is not there, or says something else.
      ['privileged', (i) => delete i.HostConfig.Privileged],
      ['capabilit', (i) => delete i.HostConfig.CapAdd],
      ['privilege', (i) => (i.HostConfig.SecurityOpt = ['no-new-privileges:false'])],
      ['privilege', (i) => (i.HostConfig.SecurityOpt = ['no-new-privileges=false'])],
      ['privilege', (i) => i.HostConfig.SecurityOpt.push('seccomp=unconfined')],
      ['device', (i) => delete i.HostConfig.Devices],
      ['device', (i) => (i.HostConfig.DeviceRequests = [{ Capabilities: [['gpu']] }])],
      ['port', (i) => delete i.HostConfig.PortBindings],
      ['namespace', (i) => delete i.HostConfig.PidMode],
      ['namespace', (i) => (i.HostConfig.PidMode = 'container:other')],
      ['namespace', (i) => (i.HostConfig.IpcMode = 'container:other')],
      ['namespace', (i) => (i.HostConfig.IpcMode = 'shareable')],
      ['mount', (i) => (i.HostConfig.Binds = ['/:/host'])],
      ['mount', (i) => (i.HostConfig.VolumesFrom = ['other'])],
      ['network', (i) => delete i.NetworkSettings],
      ['memory', (i) => (i.HostConfig.MemorySwap = -1)]
    ]
    for (const [word, tamper] of opened) {
      const fake = fakeDocker({ tamper })
      await expect(adapterFor(fake), word).rejects.toThrow(new RegExp(word))
      expect(ran(fake, 'exec'), word).toBe(false)
      expect(gone(fake), word).toBe(true)
    }

    const fake = fakeDocker()
    const adapter = await adapterFor(fake)
    const args = createArgs(fake)
    expect(args.join(' ')).toContain('--network none --cap-drop ALL')
    expect(args).toContain('--memory')
    expect(args).toContain('--pids-limit')
    expect(args.join(' ')).toContain('--cpus 2 --cpu-shares 15')
    expect(args.join(' ')).toContain('--cgroupns private')
    expect(args.join(' ')).toContain('--ipc private')
    // Nothing is downloaded after `--fetch`.
    expect(args.join(' ')).toContain('--pull never')
    expect(args).not.toContain('-v')
    expect(args).not.toContain('--volume')
    expect(args.filter((a) => a.startsWith('type='))).toHaveLength(1)
    await adapter.close()
  })

  it('removes only the container and volume of its own run', async () => {
    const names = []
    for (const fail of [undefined, (a: string[]) => a[0] === 'create']) {
      const fake = fakeDocker({ fail })
      // A neighbour that must still be there afterwards.
      fake.volumes.add('memory-parity-aimemory-other-data')
      fake.containers.set('memory-parity-aimemory-other', {})
      const adapter = await adapterFor(fake).catch(() => undefined)
      await adapter?.close()

      const volume = fake.calls.find((c) => c.args[1] === 'create')!.args.at(-1)!
      const name = volume.replace(/-data$/, '')
      names.push(name)
      expect(name).toMatch(/^memory-parity-aimemory-[0-9a-f]{12}$/)
      expect(removals(fake)).toEqual([
        ['rm', '-f', name],
        ['volume', 'rm', '-f', volume]
      ])
      expect([...fake.containers.keys()]).toEqual(['memory-parity-aimemory-other'])
      expect([...fake.volumes]).toEqual(['memory-parity-aimemory-other-data'])
      expect(fake.calls.some((c) => c.args.includes('prune'))).toBe(false)
    }
    expect(new Set(names).size).toBe(2)
  })

  it('reaches ai-memory at its default settings on every step', async () => {
    const findings = [
      { kind: 'contradiction', message: 'two disagree', pages: ['_rules/p-summer.md', 'a.md'] },
      { kind: 'other', message: 'no page named', pages: [] }
    ]
    const fake = fakeDocker({ findings })
    const adapter = await adapterFor(fake)
    expect(adapter.version).toBe('3.8.1')

    // The image starts as it ships: no setting of ours, no command of ours.
    const args = createArgs(fake)
    expect(args.at(-1)).toBe(IMAGE)
    expect(args).not.toContain('-e')
    expect(args).not.toContain('--env')
    expect(args).not.toContain('--entrypoint')
    // The local model is there before the first start.
    expect(fake.reached.slice(0, 2)).toEqual(['cp', 'start'])
    expect(fake.copies[0]).toContain('models/all-MiniLM-L6-v2/model.safetensors')

    // History: its transcript and repository go in, then a session start makes it import.
    await adapter.seedHistory([OLD])
    const history = fake.copies[1]
    expect(history.filter((n) => n.endsWith('.jsonl'))).toHaveLength(1)
    expect(history.some((n) => n.startsWith('.claude/projects/-data-work-app/'))).toBe(true)
    expect(history.some((n) => n.startsWith('work/app/.git/'))).toBe(true)
    expect(fake.hooks.map((h) => h.event)).toEqual(['session-start', 'session-end'])
    // The install is after the history and before every session that is then played.
    const installed = Date.parse(fake.hooks[0].payload.occurred_at)
    expect(installed).toBeGreaterThan(NOW - 41 * 86_400_000)
    expect(installed).toBeLessThan(NOW - 9 * 86_400_000 - 60_000)

    // Pages: one write each, with its own fields where it has them.
    await adapter.seedPages(PAGES)
    const writes = fake.tools.filter((t) => t.name === 'memory_write_page')
    expect(writes.map((w) => w.args.path)).toEqual([
      'decisions/p-winter.md',
      '_rules/p-summer.md',
      'gotchas/p-round.md'
    ])
    expect(writes[1].args.relations).toEqual({ contradicts: ['decisions/p-winter.md'] })
    expect(writes[2].args.source_files).toEqual([
      { path: 'src/rounding.ts', commit: expect.stringMatching(/^[0-9a-f]{40}$/) }
    ])
    expect(writes[2].args.expires_at).toBe('2026-12-28T12:00:00.000Z')
    expect(writes[2].args.body).toContain('# Rounding\n\ndamson5')
    expect(writes[2].args.body).toContain('This replaces decisions/p-winter.md.')
    expect(writes[2].args.body).toContain('Written on 2026-12-15.')
    // The page too long for one command-line argument goes in over stdin.
    expect(fake.commands).toContain(
      `${APP} write-page --path concepts/big.md --kind fact --tier semantic --body -`
    )

    // Each step of a session reaches the hook of the event Claude Code would fire.
    const eventsOf = async (s: object): Promise<Hook[]> => {
      const before = fake.hooks.length
      await adapter.playSession(s)
      return fake.hooks.slice(before)
    }
    const tool = ['pre-tool-use', 'post-tool-use']
    const clean = await eventsOf(CLEAN)
    expect(clean.map((h) => h.event)).toEqual([
      'session-start',
      'user-prompt-submit',
      ...tool,
      ...tool,
      'stop',
      'session-end'
    ])
    const compact = await eventsOf(COMPACT)
    expect(compact.map((h) => h.event)).toEqual([
      'session-start',
      'user-prompt-submit',
      'stop',
      'pre-compact',
      'session-start'
    ])
    // A compacted session goes on: what its second start was told is what `boot` answers.
    expect(await adapter.boot('compact')).toBe('BOOT compact')

    const excluded = await eventsOf(EXCLUDED)
    expect(excluded[0]).toMatchObject({ event: 'session-end', cwd: APP })
    expect(excluded.slice(1).every((h) => h.cwd === PRIVATE)).toBe(true)
    // Its folder has no marker: in allowlist mode that alone keeps it out.
    expect(fake.copies.flat()).not.toContain('work/private/.ai-memory.toml')

    const crash = await eventsOf(CRASH)
    expect(crash.map((h) => h.event)).toEqual(['session-start', 'user-prompt-submit', ...tool])
    expect(await adapter.boot('startup')).toBe('BOOT startup')

    for (const hook of fake.hooks) {
      expect(hook.argv).toEqual(['hook', '--event', hook.event, '--agent', 'claude-code'])
      expect(hook.env).toEqual([
        'AI_MEMORY_HOOK_ORIGIN=claude-code-plugin',
        'CLAUDE_PLUGIN_ROOT=/data/plugin'
      ])
      expect(hook.payload.cwd).toBe(hook.cwd)
    }
    // Each event carries the time its transcript line has, in the past.
    const prompt = clean[1].payload
    expect(prompt.prompt).toBe('The alert repeats')
    expect(Date.parse(prompt.occurred_at)).toBeLessThan(NOW - 8 * 86_400_000)
    expect(clean[3].payload).toMatchObject({
      tool_name: 'Bash',
      tool_input: { command: 'npm test' },
      tool_response: { stdout: '12 passed', stderr: '' }
    })

    // Its own maintenance on the next start.
    const before = fake.reached.length
    await adapter.nextStart()
    const next = fake.reached.slice(before).filter((r) => r !== 'cp')
    expect(next).toContain('restart')
    expect(next.indexOf('restart')).toBeLessThan(next.indexOf('forget-sweep'))
    expect(next.indexOf('restart')).toBeLessThan(next.indexOf('lint'))

    // Search: the question alone, then the agent's two ways; no limit of ours.
    const asked = fake.tools.length
    const plain = await adapter.search('alpha beta')
    expect(plain.others).toBeUndefined()
    const agent = await adapter.search('alpha beta', ['gamma delta', 'alpha again'])
    const queries = fake.tools
      .slice(asked)
      .filter((t) => t.name === 'memory_query')
      .map((t) => t.args)
    expect(queries).toEqual([
      { query: 'alpha beta' },
      { query: 'alpha beta gamma delta alpha again' },
      { query: 'alpha beta' },
      { query: 'gamma delta' },
      { query: 'alpha again' }
    ])
    expect(plain.units).toEqual(['BODY of notes/alpha.md', 'BODY of notes/shared.md'])
    expect(plain.quotes).toEqual(['Prompt\nthe word here'])
    expect(plain.ms).toBe(30)
    // The page every way found comes first after the merge.
    expect(agent.others).toHaveLength(1)
    expect(agent.others![0].units[0]).toBe('BODY of notes/shared.md')
    const alone = await adapter.search('alpha', [])
    expect(alone.others).toHaveLength(1)

    expect(await adapter.findings()).toEqual([
      ['BODY of _rules/p-summer.md', 'BODY of a.md'],
      ['no page named']
    ])

    const cost = await adapter.cost()
    expect(cost).toEqual({
      toolDefs: JSON.stringify([
        { name: 'memory_query', description: 'Search', inputSchema: { type: 'object' } },
        { name: 'memory_briefing', description: 'Brief', inputSchema: { type: 'object' } }
      ]).length,
      instructions: 'ROUTING BLOCK'.length,
      boot: 'BOOT startup'.length,
      defaultRead: '{"recent":[]}'.length,
      readPage: JSON.stringify({
        path: 'concepts/big.md',
        body: 'BODY of concepts/big.md',
        truncated: false
      }).length
    })
    const lastRead = fake.tools.filter((t) => t.name === 'memory_read_page').at(-1)!
    expect(lastRead.args).toEqual({ path: 'concepts/big.md' })

    // A call that names no project takes the one of its folder: all of them but the question
    // whether the server answers run where the sessions ran.
    const elsewhere = fake.tools.filter((t) => t.cwd !== APP && t.name !== 'memory_status')
    expect(elsewhere.map((t) => `${t.name} ${t.cwd}`)).toEqual([])

    expect(await adapter.dump()).toBe('STORED TEXT')
    await adapter.close()
    expect(gone(fake)).toBe(true)
  })

  it('lets ai-memory decide what is captured: allowlist mode, one folder on the list', async () => {
    const fake = fakeDocker()
    const adapter = await adapterFor(fake)
    // The mode is stored by its own command, which must not put a second copy of the hooks where
    // a session would read it: ai-memory drops the plugin's events when its own are installed.
    expect(fake.commands).toContain(
      '/data install-hooks --apply --capture-mode allowlist ' +
        '--config-file /data/hooks-no-session-reads.json'
    )
    await adapter.seedHistory([OLD])
    for (const played of [CLEAN, COMPACT, EXCLUDED, CRASH]) await adapter.playSession(played)
    await adapter.nextStart()

    // The listed folder has an empty marker and the excluded one has none.
    expect([...fake.markers]).toEqual([[APP, '']])
    const events = (list: Hook[], cwd: string): string[] =>
      list.filter((h) => h.cwd === cwd).map((h) => h.event)
    // Nothing of the normal folder is lost...
    expect(events(fake.captured, APP)).toEqual(events(fake.hooks, APP))
    expect(events(fake.hooks, APP).length).toBe(20)
    // ...and everything of the excluded one is handed over, for ai-memory to drop.
    expect(events(fake.hooks, PRIVATE)).toEqual([
      'session-start',
      'user-prompt-submit',
      'stop',
      'session-end'
    ])
    expect(events(fake.captured, PRIVATE)).toEqual([])
    await adapter.close()
  })

  it('stops before any event when ai-memory does not capture as set up', async () => {
    for (const install of ['ignored', 'live'] as const) {
      const fake = fakeDocker({ install })
      const adapter = await adapterFor(fake)
      await expect(adapter.seedHistory([OLD])).rejects.toThrow(/allowlist/)
      expect(fake.hooks).toEqual([])
      await adapter.close()
      expect(gone(fake)).toBe(true)
    }
  })

  /** An adapter past its history, so that pages and sessions can go in. */
  async function seeded(options: Options) {
    const fake = fakeDocker(options)
    const adapter = await adapterFor(fake)
    await adapter.seedHistory([OLD])
    return { fake, adapter }
  }

  it('stops unless the model is loaded and every page has its embedding', async () => {
    const lacking: ((s: Any) => void)[] = [
      (s) => (s.providers.embedding.status = 'disabled'),
      (s) => (s.providers.embedding.status = 'error'),
      (s) => (s.derived.embedding_rows = 0),
      (s) => (s.derived.latest_pages_missing_embeddings = 1),
      (s) => (s.counts.pages_latest = 0),
      (s) => delete s.derived
    ]
    for (const status of lacking) {
      const { adapter } = await seeded({ status })
      await expect(adapter.seedPages(PAGES), String(status)).rejects.toThrow(/embed/)
      await adapter.close()
    }
    // The vectors stay in the store when the model does not load again.
    const { adapter } = await seeded({
      status: (s, restarts) => restarts && (s.providers.embedding.status = 'disabled')
    })
    await adapter.seedPages(PAGES)
    await expect(adapter.nextStart()).rejects.toThrow(/embed/)
    await adapter.close()
  })

  it('copies the three listed model files only, following links', async () => {
    const cacheDir = cacheWith()
    const model = join(cacheDir, 'all-MiniLM-L6-v2')
    writeFileSync(join(cacheDir, 'blob'), 'm')
    rmSync(join(model, 'model.safetensors'))
    symlinkSync(join(cacheDir, 'blob'), join(model, 'model.safetensors'))
    writeFileSync(join(model, 'unlisted.bin'), 'x')
    const fake = fakeDocker()
    const adapter = await adapterFor(fake, { cacheDir })
    expect(fake.links).toEqual([])
    expect(fake.copies[0].filter((n) => !n.endsWith('/')).sort()).toEqual(
      Object.keys(MODEL)
        .map((n) => `models/all-MiniLM-L6-v2/${n}`)
        .sort()
    )
    await adapter.close()
  })

  it('stops when the tool did not store what it was sent', async () => {
    const lost: [Options['lose'], RegExp][] = [
      [(h) => h.payload.prompt === 'The alert repeats', /s-clean: 0 of 1 user-prompt/],
      [(h) => h.event === 'post-tool-use', /s-clean: 0 of 2 post-tool-use/]
    ]
    for (const [lose, says] of lost) {
      const { adapter } = await seeded({ lose })
      await adapter.seedPages(PAGES)
      await adapter.playSession(CLEAN)
      await expect(adapter.nextStart()).rejects.toThrow(says)
      await adapter.close()
    }
    const fake = fakeDocker({ noImport: true })
    const adapter = await adapterFor(fake)
    await expect(adapter.seedHistory([OLD])).rejects.toThrow(/s-old: 0 of 1 user-prompt/)
    await adapter.close()
  })

  it('reads an answer in another shape as a failure, never as nothing found', async () => {
    for (const query of [
      '{}',
      '{"error":"busy"}',
      '{"results":[]}',
      '{"hits":{}}',
      '{"hits":[],"raw_hits":{}}'
    ]) {
      const { adapter } = await seeded({ query })
      await expect(adapter.search('alpha'), query).rejects.toThrow(/shape/)
      await adapter.close()
    }
    const none = await seeded({ query: '{"hits":[]}' })
    expect(await none.adapter.search('alpha')).toMatchObject({ units: [], quotes: [] })
    await none.adapter.close()

    for (const start of [
      { stdout: '' },
      { stdout: '[]' },
      { stdout: 'try again' },
      { stdout: '{"additionalContext":"x"}' },
      { stdout: '{}', stderr: 'ai-memory hook warning: handoff fetch failed (timed out)' }
    ]) {
      const fake = fakeDocker({ start })
      const adapter = await adapterFor(fake)
      await expect(adapter.boot('startup'), start.stdout).rejects.toThrow(/session start/)
      await expect(adapter.playSession(COMPACT), start.stdout).rejects.toThrow(/session start/)
      await adapter.close()
    }
    // With nothing to tell, the pinned version answers an empty object.
    const silent = await adapterFor(fakeDocker({ start: { stdout: '{}\n' } }))
    expect(await silent.boot('startup')).toBe('')
    await silent.close()
  })

  it('decodes what ai-memory escapes in a quote', async () => {
    const snippet = '&lt;b&gt; &amp; it&#39;s &quot;<mark>x</mark>&quot; &amp;lt;'
    const query = JSON.stringify({ hits: [], raw_hits: [{ id: 'o', title: 'P', snippet }] })
    const { adapter } = await seeded({ query })
    expect((await adapter.search('x')).quotes).toEqual(['P\n<b> & it\'s "x" &lt;'])
    await adapter.close()
  })

  it('reads a page again after the restart', async () => {
    const { adapter } = await seeded({ body: (_path, restarts) => `read ${restarts}` })
    await adapter.seedPages(PAGES)
    expect((await adapter.search('alpha')).units[0]).toBe('read 0')
    await adapter.nextStart()
    expect((await adapter.search('alpha')).units[0]).toBe('read 1')
    await adapter.close()
  })

  it('does not go on while events are still not sent', async () => {
    const fake = fakeDocker({ unsent: '2\n' })
    const adapter = await adapterFor(fake)
    await expect(adapter.seedHistory([OLD])).rejects.toThrow(/still not sent/)
    await adapter.close()
  })

  it('refuses a page too large to carry its fields', async () => {
    const { adapter } = await seeded({})
    const big = { ...PAGES[3], expiresDaysAgo: 2 }
    await expect(adapter.seedPages([big])).rejects.toThrow(/big is too large/)
    await adapter.close()
  })

  it('runs on this machine and on x86_64 only', async () => {
    const elsewhere: [Options, Record<string, unknown>, RegExp][] = [
      [{}, { env: { DOCKER_HOST: 'tcp://10.0.0.1:2375' } }, /this machine/],
      [{ host: 'ssh://someone@other' }, {}, /this machine/],
      [{ server: 'linux/arm64' }, {}, /x86_64/]
    ]
    for (const [options, more, says] of elsewhere) {
      const fake = fakeDocker(options)
      await expect(adapterFor(fake, more)).rejects.toThrow(says)
      expect(ran(fake, 'create') || ran(fake, 'volume')).toBe(false)
      const deps = depsFor(fake, { ...more, download: async () => Buffer.from('') })
      await expect(fetchDownloads({ log: () => {} }, deps)).rejects.toThrow(says)
      expect(ran(fake, 'pull')).toBe(false)
    }
    const local = fakeDocker()
    const adapter = await adapterFor(local, { env: { DOCKER_HOST: 'unix:///run/d.sock' } })
    await adapter.close()
  })

  it('names a container an earlier run left, and leaves it there', async () => {
    const left = 'memory-parity-aimemory-000000000000'
    const fake = fakeDocker({ leftover: `${left}\n` })
    const said: string[] = []
    const context = { workDir: tmp(), codeDir: ROOT, now: NOW, sessions: SESSIONS }
    const adapter = await create({ ...context, log: (m: string) => said.push(m) }, depsFor(fake))
    expect(said.join('\n')).toContain(`docker rm -f ${left} && docker volume rm ${left}-data`)
    await adapter.close()
    expect(removals(fake).flat()).not.toContain(left)
  })

  it('refuses pins that do not name the image and the three model files', async () => {
    const pins = pinsFor()
    const incomplete: Any[] = [
      { ...pins, version: undefined },
      { ...pins, image: undefined },
      { ...pins, model: undefined },
      { ...pins, model: { ...pins.model, url: undefined } },
      { ...pins, model: { ...pins.model, files: undefined } },
      { ...pins, model: { ...pins.model, files: [] } },
      { ...pins, model: { ...pins.model, files: pins.model.files.slice(1) } }
    ]
    for (const bad of incomplete) {
      const fake = fakeDocker()
      await expect(adapterFor(fake, { pins: bad })).rejects.toThrow(/ai-memory-pins\.json/)
      expect(fake.calls).toEqual([])
    }
  })

  it('puts a time limit on a docker command', async () => {
    const bin = tmp()
    writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 })
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    try {
      await expect(spawnDocker(['ps'], { timeout: 200 })).rejects.toThrow(/ps did not answer/)
    } finally {
      process.env.PATH = path
    }
  })

  it('says in the result file that lint is run by hand', async () => {
    const out = join(tmp(), 'result.json')
    await runSeed(fakeDocker(), ['--out', out])
    expect(JSON.parse(readFileSync(out, 'utf8')).notes).toEqual([
      expect.stringMatching(/`ai-memory lint` by hand/)
    ])
  })

  const OLDER = session('s-older', 60, [user('The walnut9 list'), assistant('Noted.')], {
    history: true
  })
  const BY_HAND =
    'history imported by its own backfill command, run by hand, because its automatic import ' +
    'did not run'

  /** The message a history ends with, or '' when it goes through. */
  async function historyStop(options: Options, run: object = {}): Promise<string> {
    const set = { sessions: [...SESSIONS, OLDER], ...run }
    const adapter = await adapterFor(fakeDocker(options), {}, set)
    const said = await adapter.seedHistory([OLDER, OLD]).then(
      () => '',
      (err: Error) => err.message
    )
    await adapter.close()
    return said
  }

  it('tells a lost race from a loss and from a read that failed', async () => {
    // Our first session start is stored and none of the history is: the race, and what to run.
    const race = await historyStop({ noImport: true })
    expect(race).toMatch(/lost the race/)
    expect(race).toMatch(/--history by-hand/)

    // Part of the history, nothing at all, or nothing after the command run by hand: a loss.
    const losses = [
      await historyStop({ imports: 1 }),
      await historyStop({ noImport: true, lose: (h) => h.event === 'session-start' }),
      await historyStop({ noImport: true, emptyBackfill: true }, { history: 'by-hand' })
    ]
    for (const said of losses) {
      expect(said).toMatch(/did not store all it was sent .*s-old|s-older/)
      expect(said).not.toMatch(/race/)
    }

    const unread = await historyStop({ failRead: 'Error: the server is busy' })
    expect(unread).toMatch(/could not read back .*the server is busy/)
    expect(unread).not.toMatch(/race|did not store/)
  })

  it('imports the history by hand when asked, and says so', async () => {
    const fake = fakeDocker({ noImport: true })
    const adapter = await adapterFor(fake, {}, { history: 'by-hand' })
    await adapter.seedHistory([OLD])
    expect(fake.commands).toContain(`${APP} backfill --json`)
    const started = fake.reached.indexOf(`hook session-start ${APP}`)
    expect(fake.reached.indexOf('backfill')).toBeLessThan(started)
    expect(adapter.notes).toContain(BY_HAND)
    await adapter.close()

    // On its own the adapter runs no import and says nothing of one.
    const own = fakeDocker()
    const plain = await adapterFor(own)
    await plain.seedHistory([OLD])
    expect(own.reached).not.toContain('backfill')
    expect(plain.notes).not.toContain(BY_HAND)
    await plain.close()

    const out = join(tmp(), 'result.json')
    await runSeed(fakeDocker({ noImport: true }), ['--history', 'by-hand', '--out', out])
    expect(JSON.parse(readFileSync(out, 'utf8')).notes).toContain(BY_HAND)
    await expect(runSeed(fakeDocker(), ['--history', 'twice'])).rejects.toThrow(/by-hand/)
  })

  it('switches assistant capture on only when asked, and checks that it took', async () => {
    const command = (fake: Fake, extra: string[]) => {
      const deps = depsFor(fake)
      const load = async () => ({ OPTIONS, create: (context: Any) => create(context, deps) })
      const argv = ['--tool', 'ai-memory', '--set', 'seed', '--pages', '40', ...extra]
      return main(argv, { load, lockFile: join(tmp(), 'lock'), log: () => {}, print: () => {} })
    }
    const run = async (fake: Fake, extra: string[] = []) => {
      const out = join(tmp(), 'result.json')
      await command(fake, [...extra, '--out', out])
      return JSON.parse(readFileSync(out, 'utf8')).notes as string[]
    }
    const flagged = (fake: Fake) =>
      fake.hooks.filter((h) => h.argv.includes('--capture-assistant')).map((h) => h.event)
    const WITH = ['--with', 'capture-assistant']

    const plain = fakeDocker()
    const plainNotes = await run(plain)
    expect(createArgs(plain)).not.toContain('--env')
    expect(flagged(plain)).toEqual([])
    expect(plainNotes.join()).not.toMatch(/capture-assistant/)

    const asked = fakeDocker()
    const notes = await run(asked, WITH)
    const made = createArgs(asked)
    expect(made[made.indexOf('--env') + 1]).toBe('AI_MEMORY_CAPTURE_ASSISTANT=true')
    const stopsSent = asked.hooks.filter((h) => h.event === 'stop').map((h) => h.event)
    expect(stopsSent.length).toBeGreaterThan(0)
    expect(flagged(asked)).toEqual(stopsSent)
    expect(notes).toContainEqual(expect.stringMatching(/not its default.*--capture-assistant/))

    const deaf = fakeDocker({ noReplies: true })
    await expect(command(deaf, WITH)).rejects.toThrow(/kept 0 of \d+ replies/)
    expect(gone(deaf)).toBe(true)

    await expect(command(fakeDocker(), ['--with', 'everything'])).rejects.toThrow(
      /ai-memory has no option "everything"/
    )
  })

  it('switches embeddings off only when asked, and checks that it took', async () => {
    const command = (fake: Fake, extra: string[]) => {
      const deps = depsFor(fake)
      const load = async () => ({ OPTIONS, create: (context: Any) => create(context, deps) })
      const argv = ['--tool', 'ai-memory', '--set', 'seed', '--pages', '40', ...extra]
      return main(argv, { load, lockFile: join(tmp(), 'lock'), log: () => {}, print: () => {} })
    }
    const run = async (fake: Fake, extra: string[] = []) => {
      const out = join(tmp(), 'result.json')
      await command(fake, [...extra, '--out', out])
      return JSON.parse(readFileSync(out, 'utf8')).notes as string[]
    }
    const WITH = ['--with', 'no-embeddings']

    const plain = fakeDocker()
    const plainNotes = await run(plain)
    expect(createArgs(plain).join()).not.toMatch(/EMBEDDING/)
    expect(plainNotes.join()).not.toMatch(/no-embeddings/)

    const asked = fakeDocker()
    const notes = await run(asked, WITH)
    const made = createArgs(asked)
    expect(made[made.indexOf('--env') + 1]).toBe('AI_MEMORY_EMBEDDING_PROVIDER=none')
    expect(made.join()).not.toMatch(/CAPTURE_ASSISTANT/)
    expect(notes).toContainEqual(
      expect.stringMatching(/not its default.*AI_MEMORY_EMBEDDING_PROVIDER=none/)
    )

    const deaf = fakeDocker({ ignoresOff: true })
    await expect(command(deaf, WITH)).rejects.toThrow(/still embeds/)
    expect(gone(deaf)).toBe(true)
  })

  it('ends every stop with the next step', async () => {
    const through = async (options: Options, more: Record<string, unknown> = {}) => {
      const adapter = await adapterFor(fakeDocker(options), more)
      try {
        await adapter.seedHistory([OLD])
        await adapter.seedPages(PAGES)
        await adapter.playSession(CLEAN)
        await adapter.boot('startup')
        await adapter.nextStart()
        await adapter.search('alpha')
        await adapter.seedPages([{ ...PAGES[3], expiresDaysAgo: 2 }])
      } finally {
        await adapter.close()
      }
    }
    const fetching = (more: Record<string, unknown>) =>
      fetchDownloads({ log: () => {} }, depsFor(fakeDocker(), { cacheDir: tmp(), ...more }))
    const stops: [string, () => Promise<unknown>][] = [
      ['open', () => through({ tamper: (i) => (i.HostConfig.Privileged = true) })],
      ['remote', () => through({ host: 'tcp://10.0.0.1' })],
      ['arm64', () => through({ server: 'linux/arm64' })],
      ['pins', () => through({}, { pins: pinsFor('') })],
      ['no model', () => through({}, { cacheDir: tmp() })],
      ['other model', () => through({}, { cacheDir: cacheWith({ ...MODEL, 'config.json': 'x' }) })],
      ['no image', () => through({ fail: (a) => a[0] === 'image' })],
      ['other image', () => through({ repoDigests: ['other@sha256:00'] })],
      ['docker', () => through({ fail: (a) => a[0] === 'create' })],
      ['command', () => through({ fail: (a) => a.includes('write-page') })],
      ['allowlist', () => through({ install: 'ignored' })],
      ['race', () => through({ noImport: true })],
      ['unread', () => through({ failRead: 'busy' })],
      ['unsent', () => through({ unsent: '1\n' })],
      ['embedder', () => through({ status: (s) => (s.providers.embedding.status = 'error') })],
      ['vectors', () => through({ status: (s) => (s.derived.embedding_rows = 0) })],
      ['start', () => through({ start: { stdout: 'no' } })],
      ['search', () => through({ query: '{}' })],
      ['too large', () => through({})],
      ['removal', () => through({ fail: (a) => a[0] === 'rm' })],
      ['download', () => fetching({ download: async () => Buffer.from('other') })]
    ]
    for (const [what, run] of stops) {
      const said = await run().then(
        () => 'did not stop',
        (err: Error) => err.message
      )
      expect(said, what).toMatch(/\nNext: \S[^\n]+$/)
    }
  })

  it('downloads the pinned image and model once, and keeps only a file that matches', async () => {
    const fake = fakeDocker()
    const cacheDir = tmp()
    const asked: string[] = []
    const download = async (url: string): Promise<Buffer> => {
      asked.push(url)
      return Buffer.from(MODEL[url.split('/').at(-1) as keyof typeof MODEL])
    }
    const deps = { docker: fake.docker, pins: pinsFor(), cacheDir, download }
    await fetchDownloads({ log: () => {} }, deps)
    await fetchDownloads({ log: () => {} }, deps)
    expect(asked.sort()).toEqual(
      Object.keys(MODEL)
        .map((name) => `https://models.invalid/minilm/${name}`)
        .sort()
    )
    // Apart from asking where the daemon is, the pinned image is all docker is told to do.
    const asking = ['context', 'version']
    const told = fake.calls.map((c) => c.args).filter((a) => !asking.includes(a[0]))
    expect(told).toEqual([
      ['pull', IMAGE],
      ['pull', IMAGE]
    ])

    const other = tmp()
    await expect(
      fetchDownloads(
        { log: () => {} },
        { ...deps, cacheDir: other, download: async () => Buffer.from('other') }
      )
    ).rejects.toThrow(/checksum/)
    expect(() => readFileSync(join(other, 'all-MiniLM-L6-v2/config.json'))).toThrow()
  })

  it('runs the docker on PATH, a removal apart from the terminal', async () => {
    const bin = tmp()
    const said = join(bin, 'said')
    const script = ['#!/bin/sh', `echo "$@" >> '${said}'`, 'cat', 'echo oops >&2', 'exit 3']
    writeFileSync(join(bin, 'docker'), script.join('\n'), { mode: 0o755 })
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    try {
      expect(await spawnDocker(['rm', '-f', 'a b'], { input: 'in', detached: true })).toEqual({
        code: 3,
        stdout: 'in',
        stderr: 'oops\n'
      })
    } finally {
      process.env.PATH = path
    }
    expect(readFileSync(said, 'utf8')).toBe('rm -f a b\n')
  })

  it('commits a pin for the image and for every model file, each with where it comes from', () => {
    const pins = loadPins()
    expect(pins.version).toBe('3.8.1')
    expect(pins.image.digest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(pins.image.from).toBeTruthy()
    expect(pins.model.from).toBeTruthy()
    expect(pins.model.files.map((f: Any) => f.name).sort()).toEqual(Object.keys(MODEL).sort())
    for (const file of pins.model.files) expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
  })
})
