// The ai-memory adapter of the memory parity benchmark (spec
// docs/specs/2026-12-29-memory-parity-proof/spec.md, S-5). The interface it implements is the header
// of memory-bench-parity.mjs.
//
// ai-memory (github.com/akitaonrails/ai-memory) runs only in one container of this run: no network,
// no mount but its own volume, no added privilege. The image starts with its own command and no
// setting of ours. Sessions reach it through its own `ai-memory hook`, in the order Claude Code
// fires the events; pages, searches and reads go through `ai-memory call`. Image and model are
// pinned in tests/fixtures/memory-bench/ai-memory-pins.json and downloaded only by `--fetch`.

import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  cpSync,
  createReadStream,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { devNull, homedir } from 'node:os'
import * as path from 'node:path'
import { promisify } from 'node:util'
import { slugOfPath } from './memory-bench-core.mjs'
import { atDaysAgo, sessionUuid, writeClaudeHome } from './memory-bench-corpus.mjs'

const PINS = new URL('../tests/fixtures/memory-bench/ai-memory-pins.json', import.meta.url)

/** Where things are in the container. `/data` is the image's HOME and data folder. */
const APP = '/data/work/app'
const PRIVATE = '/data/work/private'

/** The limits of the container. 15 against the default 1024 is the ratio of nice 19 to nice 0. */
const MEMORY = '4g'
const PIDS = 512
const CPUS = 2
const CPU_SHARES = 15

/** What ai-memory's Claude Code plugin sets when it runs a hook. */
const HOOK_ENV = ['AI_MEMORY_HOOK_ORIGIN=claude-code-plugin', 'CLAUDE_PLUGIN_ROOT=/data/plugin']

/**
 * ai-memory's way for a project that must never be captured (docs/marker-file.md): allowlist
 * capture mode, where only a folder with a `.ai-memory.toml` is captured. The listed folder gets an
 * empty one, which sets nothing else; the excluded folder gets none.
 *
 * The install command that stores the mode also writes hooks. They go to a file no session reads:
 * in Claude's settings, ai-memory would drop the plugin's events as copies of them.
 */
const ALLOWLIST = [
  'ai-memory',
  'install-hooks',
  '--apply',
  '--capture-mode',
  'allowlist',
  '--config-file',
  '/data/hooks-no-session-reads.json'
]

/** Folder and kind of a page, as ai-memory's durable-pages skill tells an agent to write them. */
const KINDS = {
  decision: ['decisions', 'decision'],
  gotcha: ['gotchas', 'gotcha'],
  rule: ['_rules', 'rule'],
  concept: ['concepts', 'fact']
}

/** Above this a page cannot be one command-line argument (Linux stops at 128 KiB). */
const ARGUMENT_BYTES = 100_000

// ---- docker ------------------------------------------------------------------------------------

/**
 * One `docker` command. `detached` keeps a Ctrl-C at the terminal from reaching it, so a removal is
 * not cut half way.
 */
export function spawnDocker(args, { input, detached, interactive } = {}) {
  return new Promise((resolve, reject) => {
    const stdio = interactive ? 'inherit' : ['pipe', 'pipe', 'pipe']
    const child = spawn('docker', args, { stdio, detached })
    const out = []
    const err = []
    child.stdout?.on('data', (chunk) => out.push(chunk))
    child.stderr?.on('data', (chunk) => err.push(chunk))
    child.on('error', (e) => reject(new Error(`docker could not be started: ${e.message}`)))
    child.on('close', (code) =>
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8')
      })
    )
    // A command that ends before it read everything says so in its exit code.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

async function must(docker, args, options) {
  const result = await docker(args, options)
  if (result.code !== 0) {
    const why = result.stderr.trim().slice(0, 500)
    throw new Error(`docker ${args[0]} failed (${result.code}): ${why}`)
  }
  return result
}

/** Why `info` (one `docker inspect`) is not the closed container of this run. Empty when it is. */
function openings(info, { volume, image }) {
  const host = info.HostConfig ?? {}
  const found = []
  const say = (when, what) => when && found.push(what)

  const networks = Object.keys(info.NetworkSettings?.Networks ?? {})
  say(host.NetworkMode !== 'none' || networks.some((n) => n !== 'none'), 'its network is not none')
  const mounts = info.Mounts ?? []
  const own = (m) => m.Type === 'volume' && m.Name === volume && m.Destination === '/data'
  say(mounts.length !== 1 || !mounts.every(own), 'it has a mount other than its own volume')
  say(host.Privileged, 'it is privileged')
  say((host.CapAdd ?? []).length > 0, 'it has added capabilities')
  say(!(host.CapDrop ?? []).some((c) => /^(CAP_)?ALL$/.test(c)), 'its capabilities are not dropped')
  say(
    !(host.SecurityOpt ?? []).some((o) => o.startsWith('no-new-privileges')),
    'new privileges are not forbidden'
  )
  say((host.Devices ?? []).length > 0, 'a host device is passed in')
  say(Object.keys(host.PortBindings ?? {}).length > 0, 'a port is published')
  const namespaces = ['PidMode', 'IpcMode', 'UTSMode', 'UsernsMode', 'CgroupnsMode']
  say(
    namespaces.some((n) => host[n] === 'host'),
    'it shares a host namespace'
  )
  say(!(host.Memory > 0), 'it has no memory limit')
  say(!(host.PidsLimit > 0), 'it has no limit of processes')
  say(host.NanoCpus !== CPUS * 1e9, `it is not limited to ${CPUS} CPUs`)
  say(host.CpuShares !== CPU_SHARES, 'it is not at the low CPU priority')
  say(info.Config?.Image !== image, 'its image is not the pinned one')
  return found
}

/** The first two CPUs this process may use, which are the two the runner pinned itself to. */
function cpuSet() {
  try {
    const status = readFileSync('/proc/self/status', 'utf8')
    const list = /^Cpus_allowed_list:\s*(\S+)/m.exec(status)[1]
    const cpus = list.split(',').flatMap((range) => {
      const [from, to = from] = range.split('-').map(Number)
      return Array.from({ length: to - from + 1 }, (_, i) => from + i)
    })
    return ['--cpuset-cpus', cpus.slice(0, CPUS).join(',')]
  } catch {
    return [] // Not Linux: the CPU count alone limits it.
  }
}

// ---- pins and downloads ------------------------------------------------------------------------

export const loadPins = (file = PINS) => JSON.parse(readFileSync(file, 'utf8'))

const cacheHome = () =>
  path.join(process.env.XDG_CACHE_HOME || path.join(homedir(), '.cache'), 'harnu-memory-parity')

const imageOf = (pins) => `${pins.image.repository}@${pins.image.digest}`

function checkPins(pins) {
  const unread = (what) =>
    new Error(
      `ai-memory-pins.json has no ${what}. Read it from its source and write it there with ` +
        'where it came from; nothing was started.'
    )
  if (!/^sha256:[0-9a-f]{64}$/.test(pins.image?.digest ?? '')) throw unread('image digest')
  for (const file of pins.model.files) {
    if (!/^[0-9a-f]{64}$/.test(file.sha256 ?? '')) throw unread(`checksum for ${file.name}`)
  }
}

/** The sha256 of a file, or undefined when there is none. */
async function sha256Of(file) {
  const hash = createHash('sha256')
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk)
  } catch (err) {
    if (err.code === 'ENOENT') return undefined
    throw err
  }
  return hash.digest('hex')
}

async function checkModel(pins, dir) {
  for (const { name, sha256 } of pins.model.files) {
    const found = await sha256Of(path.join(dir, name))
    if (found === undefined) {
      throw new Error(`${name} is not downloaded: run npm run memory:parity -- --fetch`)
    }
    if (found !== sha256) {
      throw new Error(`the checksum of ${path.join(dir, name)} differs from the pin`)
    }
  }
}

async function getFile(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`)
  return Buffer.from(await response.arrayBuffer())
}

/** `--fetch`: the pinned image and the three model files, each kept only when it matches. */
export async function fetchDownloads({ log }, deps = {}) {
  const {
    docker = spawnDocker,
    pins = loadPins(),
    cacheDir = cacheHome(),
    download = getFile
  } = deps
  checkPins(pins)
  log(`pulling ${imageOf(pins)}`)
  await must(docker, ['pull', imageOf(pins)], { interactive: true })
  const dir = path.join(cacheDir, pins.model.name)
  for (const { name, sha256 } of pins.model.files) {
    const target = path.join(dir, name)
    if ((await sha256Of(target)) === sha256) continue
    log(`downloading ${pins.model.url}/${name}`)
    const bytes = await download(`${pins.model.url}/${name}`)
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
      throw new Error(`the checksum of ${name} differs from the pin; it was not kept`)
    }
    mkdirSync(dir, { recursive: true })
    writeFileSync(`${target}.part`, bytes)
    renameSync(`${target}.part`, target)
  }
}

// ---- a session as Claude Code's hooks tell it --------------------------------------------------

/** What Claude Code hands a hook as the result of a tool. */
function responseOf(use, output) {
  if (use.name === 'Bash') {
    return { stdout: output, stderr: '', interrupted: false, isImage: false }
  }
  if (use.name === 'Read') {
    return { type: 'text', file: { filePath: use.input.file_path, content: output } }
  }
  return output
}

/**
 * The hook events of one transcript, in the order a real session fires them. A crash ends with no
 * session end, and with no stop when it fell in the middle of a turn. A compacted session goes on,
 * so it has no session end here either.
 */
function eventsOf(lines, end) {
  const events = []
  const uses = new Map()
  let open = false
  let said = ''
  let endsSaying = false
  let at = lines[0].timestamp
  const fire = (event, name, data) => events.push({ event, name, at, data })
  const stop = () => {
    if (!open) return
    fire('stop', 'Stop', { stop_hook_active: false, last_assistant_message: said })
    open = false
    said = ''
  }
  fire('session-start', 'SessionStart', { source: 'startup' })
  for (const line of lines) {
    if (line.subtype === 'compact_boundary') {
      stop()
      at = line.timestamp
      fire('pre-compact', 'PreCompact', { trigger: 'auto', custom_instructions: '' })
      fire('session-start', 'SessionStart', { source: 'compact' })
      continue
    }
    if (line.isCompactSummary) continue
    const { content } = line.message
    if (line.type === 'user' && line.origin?.kind === 'human') {
      stop()
      at = line.timestamp
      fire('user-prompt-submit', 'UserPromptSubmit', { prompt: content })
      open = true
      endsSaying = false
      continue
    }
    at = line.timestamp
    for (const block of content) {
      endsSaying = block.type === 'text'
      if (block.type === 'text') said = block.text
      if (block.type === 'tool_use') {
        uses.set(block.id, block)
        fire('pre-tool-use', 'PreToolUse', {
          tool_name: block.name,
          tool_input: block.input,
          tool_use_id: block.id
        })
      }
      if (block.type === 'tool_result') {
        const use = uses.get(block.tool_use_id)
        fire('post-tool-use', 'PostToolUse', {
          tool_name: use.name,
          tool_input: use.input,
          tool_response: responseOf(use, block.content),
          tool_use_id: use.id
        })
      }
    }
  }
  if (end !== 'crash' || endsSaying) stop()
  if (end === 'clean') fire('session-end', 'SessionEnd', { reason: 'prompt_input_exit' })
  return events
}

/** What a hook's answer adds to the session's context. */
function contextOf(stdout) {
  const parts = stdout.split('\n').map((line) => {
    try {
      return JSON.parse(line).hookSpecificOutput?.additionalContext ?? ''
    } catch {
      return ''
    }
  })
  return parts.join('')
}

// ---- answers -----------------------------------------------------------------------------------

/** Lists of keyed items merged by reciprocal rank: an item found high and often comes first. */
function byReciprocalRank(lists) {
  const scores = new Map()
  for (const list of lists) {
    list.forEach((item, rank) => {
      const found = scores.get(item.key) ?? { item, score: 0 }
      found.score += 1 / (60 + rank + 1)
      scores.set(item.key, found)
    })
  }
  return [...scores.values()].sort((a, b) => b.score - a.score).map((found) => found.item)
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

// ---- scripts run inside the container ----------------------------------------------------------

const TIMED = `# timed
s=$(date +%s%N)
ai-memory call "$1" "$2"
code=$?
e=$(date +%s%N)
echo "__ms $(( (e - s) / 1000000 ))" >&2
exit $code`

const IMPORTED = `# imported
test -e "/data/backfill-state/$1" && ! test -e "/data/backfill-state/$1.inflight"`

const UNSENT = `# unsent
find /data/hook-spool -maxdepth 1 -type f -name '*.json' 2>/dev/null | wc -l`

const FINGERPRINT = `# fingerprint
find /data -type f -not -path '/data/models/*' -not -path '/data/work/*' \
  -not -path '/data/.claude/*' -not -path '/data/logs/*' -printf '%s %T@ %p\\n' | sort | sha256sum`

const STORED = `# stored
find /data -type f -not -path '/data/models/*' -not -path '/data/.claude/*' \
  -not -path '/data/work/*' -exec cat {} +`

// ---- the adapter -------------------------------------------------------------------------------

export async function create({ workDir, log, now, sessions }, deps = {}) {
  const {
    docker = spawnDocker,
    pins = loadPins(),
    cacheDir = cacheHome(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  } = deps
  checkPins(pins)
  const modelDir = path.join(cacheDir, pins.model.name)
  await checkModel(pins, modelDir)

  const image = imageOf(pins)
  const present = await docker(['image', 'inspect', '--format', '{{json .RepoDigests}}', image])
  if (present.code !== 0) {
    throw new Error(
      `the pinned ai-memory image is not on this machine: run npm run memory:parity -- --fetch ` +
        `(${present.stderr.trim().slice(0, 200)})`
    )
  }
  if (!JSON.parse(present.stdout).includes(image)) {
    throw new Error(`the image digest differs from the pins: ${present.stdout.trim()}`)
  }

  const name = `memory-parity-aimemory-${randomBytes(6).toString('hex')}`
  const volume = `${name}-data`
  const label = `harnu.memory-parity=${name}`
  let closing

  const run = async (args, options) => {
    if (closing) throw new Error('the adapter is closed')
    return must(docker, args, options)
  }

  /** Removes this run's container and volume, by name and nothing else. */
  async function remove() {
    const left = []
    for (const args of [
      ['rm', '-f', name],
      ['volume', 'rm', '-f', volume]
    ]) {
      const result = await docker(args, { detached: true })
      if (result.code !== 0 && !/no such/i.test(result.stderr)) left.push(result.stderr.trim())
    }
    if (left.length > 0) {
      throw new Error(
        `could not remove what the run made (docker rm -f ${name}; docker volume rm ${volume}): ` +
          left.join('; ')
      )
    }
  }
  const close = () => (closing ??= remove())

  async function check() {
    const { stdout } = await run(['inspect', '--type', 'container', name])
    const found = openings(JSON.parse(stdout)[0], { volume, image })
    if (found.length > 0) {
      throw new Error(`the ai-memory container is not closed: ${found.join(', ')}`)
    }
  }

  // ---- in and out of the container

  const exec = (command, { cwd = APP, env = [], input } = {}) =>
    run(
      [
        'exec',
        ...(input === undefined ? [] : ['-i']),
        '-w',
        cwd,
        ...env.flatMap((e) => ['-e', e]),
        name,
        ...command
      ],
      { input }
    )
  const script = (text, ...args) => exec(['sh', '-c', text, 'sh', ...args], { cwd: '/data' })
  const call = async (tool, args, cwd) => {
    const json = args === undefined ? [] : [tool, JSON.stringify(args)]
    return (await exec(['ai-memory', 'call', ...json], { cwd })).stdout.trim()
  }

  /** Copies the content of `stage` onto `/data`, owned by the image's user, and drops it. */
  async function put(stage) {
    const tar = path.join(workDir, 'copy.tar')
    const owner =
      process.platform === 'darwin'
        ? ['--uid', '1000', '--gid', '1000']
        : ['--owner=1000', '--group=1000', '--numeric-owner']
    await promisify(execFile)('tar', [
      ...owner,
      '-C',
      stage,
      '-cf',
      tar,
      '--',
      ...readdirSync(stage)
    ])
    await run(['cp', '-a', '-', `${name}:/data`], { input: readFileSync(tar) })
    rmSync(tar, { force: true })
    rmSync(stage, { recursive: true, force: true })
  }

  /** Every `ms` until `done` says so, at most `times`. */
  async function until(done, what, { ms = 1000, times = 600 } = {}) {
    for (let i = 0; i < times; i++) {
      if (await done()) return
      await sleep(ms)
    }
    throw new Error(`ai-memory: ${what} after ${Math.round((ms * times) / 1000)} s`)
  }

  try {
    await run(['volume', 'create', '--label', label, volume])
    await run([
      'create',
      '--name',
      name,
      '--label',
      label,
      '--pull',
      'never',
      '--network',
      'none',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--cgroupns',
      'private',
      '--memory',
      MEMORY,
      '--memory-swap',
      MEMORY,
      '--pids-limit',
      String(PIDS),
      '--cpus',
      String(CPUS),
      '--cpu-shares',
      String(CPU_SHARES),
      ...cpuSet(),
      '--mount',
      `type=volume,src=${volume},dst=/data`,
      image
    ])
    await check()
    // The model files are in place before the first start, so search has vectors from the start.
    const stage = path.join(workDir, 'model')
    cpSync(modelDir, path.join(stage, 'models', pins.model.name), { recursive: true })
    await put(stage)
    await run(['start', name])
    await exec(ALLOWLIST, { cwd: '/data' })
  } catch (err) {
    await close().catch((again) => log(again.message))
    throw err
  }

  /** The container is still closed and its server answers. */
  async function ready() {
    await check()
    await call('memory_status', {}, '/data')
  }

  // ---- sessions

  const home = path.join(workDir, 'host', 'home')
  const hostRepo = (excluded) => path.join(workDir, 'host', excluded ? 'private' : 'app')

  /** Writes transcripts and commits on this side, then puts them into the container. */
  async function carry(ids, excluded) {
    const repo = hostRepo(excluded)
    const written = writeClaudeHome({ sessions }, { home, repo, now, only: ids })
    if (!excluded) startOf(written.repo)

    const inside = excluded ? PRIVATE : APP
    const stage = path.join(workDir, 'stage')
    const projects = path.join(stage, '.claude', 'projects', slugOfPath(inside))
    mkdirSync(projects, { recursive: true })
    const copied = path.join(stage, 'work', path.basename(inside))
    cpSync(written.repo, copied, { recursive: true })
    if (!excluded) writeFileSync(path.join(copied, '.ai-memory.toml'), '')
    const transcripts = written.sessions.map((session) => {
      const text = readFileSync(session.transcript, 'utf8').replaceAll(written.repo, inside)
      const file = path.join(projects, `${session.sessionId}.jsonl`)
      writeFileSync(file, text)
      utimesSync(file, session.endedAt / 1000, session.endedAt / 1000)
      return { ...session, lines: text.trim().split('\n').map(JSON.parse) }
    })
    await put(stage)
    return transcripts
  }

  const git = (repo, ...args) => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))
    )
    Object.assign(env, {
      HOME: home,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: devNull,
      GIT_AUTHOR_NAME: 'Bench',
      GIT_AUTHOR_EMAIL: 'bench@example.invalid',
      GIT_COMMITTER_NAME: 'Bench',
      GIT_COMMITTER_EMAIL: 'bench@example.invalid'
    })
    return execFileSync('git', ['-C', repo, ...args], {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  }
  /** A page that names a file records the commit it was checked against, so there has to be one. */
  function startOf(repo) {
    try {
      git(repo, 'rev-parse', '--verify', 'HEAD')
    } catch {
      git(repo, 'commit', '-q', '--allow-empty', '--no-verify', '-m', 'Start')
    }
  }

  /** What ai-memory would do with a prompt from `cwd`, asked without sending one. */
  async function wouldCapture(cwd) {
    const ask = ['--event', 'user-prompt-submit', '--agent', 'claude-code', '--check-capture']
    const input = JSON.stringify({ cwd, hook_event_name: 'UserPromptSubmit', prompt: 'check' })
    const asked = await exec(['ai-memory', 'hook', ...ask], { cwd: '/data', env: HOOK_ENV, input })
    return JSON.parse(asked.stdout)
  }

  /** A mode that did not take, or dropped hooks, would score ai-memory on the adapter's mistake. */
  async function checkAllowlist() {
    const listed = await wouldCapture(APP)
    const other = await wouldCapture(PRIVATE)
    const asSetUp = listed.admits_capture && listed.event_admits_capture && !other.admits_capture
    if (!asSetUp) {
      throw new Error(
        'ai-memory does not capture as set up (allowlist mode, the app folder only): ' +
          JSON.stringify({ listed, other })
      )
    }
  }

  const hook = async ({ event, name: eventName, at, data }, { sessionId, cwd }) => {
    const payload = {
      session_id: sessionId,
      transcript_path: `/data/.claude/projects/${slugOfPath(cwd)}/${sessionId}.jsonl`,
      cwd,
      hook_event_name: eventName,
      permission_mode: 'default',
      occurred_at: at,
      ...data
    }
    const command = ['ai-memory', 'hook', '--event', event, '--agent', 'claude-code']
    return (await exec(command, { cwd, env: HOOK_ENV, input: JSON.stringify(payload) })).stdout
  }
  const starting = (at, source = 'startup') => ({
    event: 'session-start',
    name: 'SessionStart',
    at,
    data: { source }
  })
  const ending = (at) => ({
    event: 'session-end',
    name: 'SessionEnd',
    at,
    data: { reason: 'prompt_input_exit' }
  })

  const unsent = async () => Number((await script(UNSENT)).stdout.trim())
  const stored = () => until(async () => (await unsent()) === 0, 'events were still not sent')

  /** A session that goes on past its last line (compacted, or just started) ends before the next. */
  let goingOn
  async function endPending() {
    if (!goingOn) return
    const { sessionId, cwd, at } = goingOn
    goingOn = undefined
    await hook(ending(at), { sessionId, cwd })
    await stored()
  }

  let lastEnd = now
  let toldAfterCompaction = ''
  let boots = 0

  async function boot(source) {
    if (source === 'compact') return toldAfterCompaction
    await endPending()
    const session = { sessionId: sessionUuid(`boot:${++boots}`), cwd: APP }
    const at = Math.min(lastEnd + 2000, now)
    const told = await hook(starting(new Date(at).toISOString()), session)
    goingOn = { ...session, at: new Date(at + 1000).toISOString() }
    return contextOf(told)
  }

  // ---- pages, searches and reads

  let commit
  let biggest
  const paths = new Map()
  const reads = new Map()

  const readCall = (args) =>
    docker(['exec', '-w', APP, name, 'ai-memory', 'call', 'memory_read_page', JSON.stringify(args)])

  /** The whole text of a page, as far as ai-memory's own page read gives it. */
  async function read(file) {
    if (!reads.has(file)) {
      const result = await readCall({ path: file, max_chars: 64_000 })
      if (result.code !== 0) return undefined
      reads.set(file, JSON.parse(result.stdout).body)
    }
    return reads.get(file)
  }
  async function unitsOf(files) {
    const units = []
    for (const file of files) {
      const body = await read(file)
      if (body === undefined) throw new Error(`ai-memory found ${file} and cannot read it`)
      units.push(body)
    }
    return units
  }

  const answerOf = (json) => {
    const { hits = [], raw_hits: raw = [] } = JSON.parse(json)
    return {
      pages: hits.map((hit) => ({ key: hit.path, file: hit.path })),
      quotes: raw.map((hit) => ({
        key: hit.id,
        text: `${hit.title}\n${hit.snippet.replace(/<\/?mark>/g, '')}`
      }))
    }
  }
  const way = async ({ pages, quotes }) => ({
    units: await unitsOf(pages.map((p) => p.file)),
    quotes: quotes.map((q) => q.text)
  })

  const commandCosts = []
  const timed = async (tool, args) => {
    // In the project's folder, like every other call: the folder names the project that is asked.
    const result = await exec(['sh', '-c', TIMED, 'sh', tool, JSON.stringify(args)])
    return { json: result.stdout, ms: Number(/__ms (\d+)/.exec(result.stderr)[1]) }
  }

  return {
    version: pins.version,

    /** The history is there before the first session start, which makes ai-memory import it. */
    async seedHistory(history) {
      const taken = await carry(
        history.map((s) => s.id),
        false
      )
      await ready()
      await checkAllowlist()
      const session = { sessionId: sessionUuid('first-start'), cwd: APP }
      // The install: right after the history, or before the first session when there is none.
      const played = sessions.filter((s) => !s.history)
      const oldest = Math.max(0, ...played.map((s) => s.daysAgo))
      const installed = taken.length
        ? Math.max(...taken.map((s) => s.endedAt)) + 1000
        : atDaysAgo(oldest + 1, now)
      const at = new Date(installed).toISOString()
      await hook(starting(at), session)
      const marker = createHash('sha256').update(APP).digest('hex')
      await until(
        async () => (await docker(['exec', name, 'sh', '-c', IMPORTED, 'sh', marker])).code === 0,
        'the history import had not finished'
      )
      await hook(ending(at), session)
      await stored()
    },

    async seedPages(pages) {
      commit = git(hostRepo(false), 'rev-parse', 'HEAD')
      for (const page of pages) paths.set(page.id, `${KINDS[page.kind][0]}/${page.id}.md`)
      let written = 0
      let longest = 0
      for (const page of pages) {
        const file = paths.get(page.id)
        const kind = KINDS[page.kind][1]
        const lines = [
          `Written on ${new Date(atDaysAgo(page.daysAgo, now)).toISOString().slice(0, 10)}.`
        ]
        if (page.supersedes) lines.push(`This replaces ${paths.get(page.supersedes)}.`)
        const args = {
          path: file,
          body: `# ${page.title}\n\n${page.body}\n\n${lines.join('\n')}\n`,
          kind,
          tier: 'semantic'
        }
        if (page.contradicts) args.relations = { contradicts: [paths.get(page.contradicts)] }
        if (page.files) args.source_files = page.files.map((f) => ({ path: f, commit }))
        if (page.expiresDaysAgo !== undefined) {
          args.expires_at = new Date(atDaysAgo(page.expiresDaysAgo, now)).toISOString()
        }
        if (Buffer.byteLength(JSON.stringify(args)) > ARGUMENT_BYTES) {
          const flags = ['--path', file, '--kind', kind, '--tier', 'semantic', '--body', '-']
          await exec(['ai-memory', 'write-page', ...flags], { input: args.body })
        } else {
          await call('memory_write_page', args)
        }
        if (page.body.length > longest) {
          longest = page.body.length
          biggest = file
        }
        if (++written % 500 === 0) log(`ai-memory: ${written} of ${pages.length} pages`)
      }
    },

    async playSession(session) {
      await endPending()
      const excluded = Boolean(session.excluded)
      const cwd = excluded ? PRIVATE : APP
      const [written] = await carry([session.id], excluded)
      const own = { sessionId: written.sessionId, cwd }
      const events = eventsOf(written.lines, session.end)
      for (const event of events) {
        const told = await hook(event, own)
        if (event.data.source === 'compact') toldAfterCompaction = contextOf(told)
      }
      lastEnd = written.endedAt
      if (session.end === 'compact') goingOn = { ...own, at: events.at(-1).at }
      // What a turn's end or a session's end sends is waited for; a crash mid-turn sends nothing.
      if (session.end !== 'crash' || events.at(-1).event === 'stop') await stored()
    },

    boot,

    /** A later start: the server again, and the two jobs its daily timer runs. */
    async nextStart() {
      await endPending()
      await run(['restart', name])
      await ready()
      if ((await unsent()) > 0) {
        const session = { sessionId: sessionUuid('next-start'), cwd: APP }
        const at = new Date(now).toISOString()
        await hook(starting(at), session)
        await hook(ending(at), session)
        await stored()
      }
      // Its own jobs that are due start within a minute of the server.
      await sleep(70_000)
      await exec(['ai-memory', 'forget-sweep'])
      await exec(['ai-memory', 'lint'])
      let last
      let same = 0
      await until(
        async () => {
          const next = (await script(FINGERPRINT)).stdout
          same = next === last ? same + 1 : 0
          last = next
          return same >= 2
        },
        'the store was still changing',
        { ms: 5000, times: 120 }
      )
      reads.clear()
    },

    /**
     * ai-memory's query is one string: the question and its phrasings go joined in one call (the
     * timed one) and, as the other way, one call each merged by reciprocal rank.
     */
    async search(text, also) {
      const status = await timed('memory_status', {})
      commandCosts.push(status.ms)
      const joined = await timed('memory_query', { query: [text, ...(also ?? [])].join(' ') })
      const answer = {
        ...(await way(answerOf(joined.json))),
        ms: Math.max(0, joined.ms - median(commandCosts))
      }
      if (!also) return answer
      const each = []
      for (const query of [text, ...also]) {
        each.push(answerOf(await call('memory_query', { query })))
      }
      const merged = {
        pages: byReciprocalRank(each.map((a) => a.pages)),
        quotes: byReciprocalRank(each.map((a) => a.quotes))
      }
      return { ...answer, others: [await way(merged)] }
    },

    async findings() {
      const { stdout } = await exec(['ai-memory', 'lint', '--dry-run'])
      const found = []
      for (const finding of JSON.parse(stdout).findings) {
        const texts = []
        for (const file of finding.pages ?? []) {
          // A finding may name a page that is gone: then its own words stand for it.
          texts.push((await read(file)) ?? finding.message)
        }
        found.push(texts.length > 0 ? texts : [finding.message])
      }
      return found
    },

    async cost() {
      const tools = JSON.parse((await exec(['ai-memory', 'call'])).stdout)
      const definitions = tools.map(({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema
      }))
      const block = JSON.parse(await call('memory_install_self_routing', {})).markered_block
      return {
        toolDefs: JSON.stringify(definitions).length,
        instructions: block.length,
        boot: (await boot('startup')).length,
        defaultRead: (await call('memory_briefing', {})).length,
        readPage: (await call('memory_read_page', { path: biggest })).length
      }
    },

    async dump() {
      await endPending()
      return (await script(STORED)).stdout
    },

    /** A shell in the same checked container, for the rows a person probes by hand. */
    async shell() {
      await check()
      const tty = process.stdin.isTTY ? ['-t'] : []
      await docker(['exec', '-i', ...tty, '-w', APP, name, 'sh'], { interactive: true })
    },

    close
  }
}
