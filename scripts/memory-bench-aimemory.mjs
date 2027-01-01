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
  copyFileSync,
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

/** The files of the local embedding model; the pins name exactly these. */
const MODEL_FILES = ['config.json', 'model.safetensors', 'tokenizer.json']

/** The longest a download or one docker command may take. */
const PULL_MS = 30 * 60_000
const DOCKER_MS = 10 * 60_000

/**
 * The missing-file check is the one thing this run has ai-memory do that it never does by itself:
 * only the command run by hand, inside the repository, compares a page's files with the checkout.
 */
const NOTES = [
  "ai-memory's missing-file findings come from running `ai-memory lint` by hand inside the " +
    'repository, which its own scheduled lint does not do: this run credits ai-memory with them.'
]

/** Every stop says what to do next. */
const stop = (why, next) => new Error(`${why}\nNext: ${next}`)
const RUN_FETCH = 'run npm run memory:parity -- --fetch'

/** What `--with` can switch on: nothing that is on by default, and nothing that is judged. */
const CAPTURE_ASSISTANT = 'capture-assistant'
const NO_EMBEDDINGS = 'no-embeddings'
export const OPTIONS = [CAPTURE_ASSISTANT, NO_EMBEDDINGS]

const CAPTURE_NOTE =
  "ai-memory's assistant capture is switched on (--with capture-assistant), " +
  'which is not its default, and these numbers are not judged: the server runs with ' +
  'AI_MEMORY_CAPTURE_ASSISTANT=true and the stop hook with --capture-assistant, which keeps up ' +
  "to 2 KB of each turn's final reply."
const NO_EMBEDDINGS_NOTE =
  "ai-memory's embeddings are switched off (--with no-embeddings), which is not its default, " +
  'and these numbers are not judged: the server runs with AI_MEMORY_EMBEDDING_PROVIDER=none, so ' +
  'its search has no vectors.'
const OPTION_NOTES = { [CAPTURE_ASSISTANT]: CAPTURE_NOTE, [NO_EMBEDDINGS]: NO_EMBEDDINGS_NOTE }

/** What the result says when the history did not come from ai-memory's own automatic import. */
const BY_HAND =
  'history imported by its own backfill command, run by hand, because its automatic import ' +
  'did not run'

// ---- docker ------------------------------------------------------------------------------------

/**
 * One `docker` command. `detached` keeps a Ctrl-C at the terminal from reaching it, so a removal is
 * not cut half way. `timeout` of 0 is no limit: the shell of `--shell` is a person's.
 */
export function spawnDocker(args, { input, detached, interactive, timeout } = {}) {
  const limit = timeout ?? (args[0] === 'pull' ? PULL_MS : interactive ? 0 : DOCKER_MS)
  return new Promise((resolve, reject) => {
    const stdio = interactive ? 'inherit' : ['pipe', 'pipe', 'pipe']
    const child = spawn('docker', args, { stdio, detached })
    const out = []
    const err = []
    const timer = limit
      ? setTimeout(() => {
          child.kill('SIGKILL')
          child.stdout?.destroy()
          child.stderr?.destroy()
          const after = `${Math.round(limit / 1000)} s`
          const why = `docker ${args[0]} did not answer within ${after}; it was stopped`
          reject(stop(why, 'check that docker answers (`docker info`), then run it again.'))
        }, limit)
      : undefined
    child.stdout?.on('data', (chunk) => out.push(chunk))
    child.stderr?.on('data', (chunk) => err.push(chunk))
    child.on('error', (e) => {
      clearTimeout(timer)
      const why = `docker could not be started: ${e.message}`
      reject(stop(why, 'install docker or put it on your PATH, then run it again.'))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8')
      })
    })
    // A command that ends before it read everything says so in its exit code.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

async function must(docker, args, options) {
  const result = await docker(args, options)
  if (result.code !== 0) {
    const why = result.stderr.trim().slice(0, 500)
    const command = `docker ${args.join(' ')}`.slice(0, 200)
    throw stop(
      `${command} failed (${result.code}): ${why}`,
      'read what it said above; `docker info` says whether the daemon is well. Then run it again.'
    )
  }
  return result
}

/**
 * Why `info` (one `docker inspect`) is not the closed container of this run. Empty when it is. Each
 * field has to be there with the value the run asked for: what cannot be told is refused.
 */
function openings(info, { volume, image }) {
  const host = info.HostConfig ?? {}
  const found = []
  const need = (holds, otherwise) => holds || found.push(otherwise)
  const none = (value) => value === null || (Array.isArray(value) && value.length === 0)
  const only = (value, one) => Array.isArray(value) && value.length === 1 && one.test(value[0])
  const bytes = 4 * 1024 ** 3

  const networks = Object.keys(info.NetworkSettings?.Networks ?? {})
  need(host.NetworkMode === 'none' && networks.join() === 'none', 'its network is not none')
  const mounts = info.Mounts ?? []
  const own = (m) => m.Type === 'volume' && m.Name === volume && m.Destination === '/data'
  need(
    mounts.length === 1 && mounts.every(own) && none(host.Binds) && none(host.VolumesFrom),
    'it has a mount other than its own volume'
  )
  need(host.Privileged === false, 'it is privileged, or does not say it is not')
  need(none(host.CapAdd), 'it has added capabilities')
  need(only(host.CapDrop, /^(CAP_)?ALL$/), 'its capabilities are not all dropped')
  need(
    only(host.SecurityOpt, /^no-new-privileges$/),
    'its security options are not exactly no-new-privileges'
  )
  need(none(host.Devices) && none(host.DeviceRequests), 'a host device is passed in')
  const ports = host.PortBindings
  need(ports !== undefined && Object.keys(ports ?? {}).length === 0, 'a port is published')
  need(
    host.PidMode === '' &&
      host.IpcMode === 'private' &&
      host.UTSMode === '' &&
      host.UsernsMode === '' &&
      host.CgroupnsMode === 'private',
    'one of its namespaces is not its own'
  )
  need(host.Memory === bytes && host.MemorySwap === bytes, 'its memory limit is not the one set')
  need(host.PidsLimit === PIDS, 'its limit of processes is not the one set')
  need(host.NanoCpus === CPUS * 1e9, `it is not limited to ${CPUS} CPUs`)
  need(host.CpuShares === CPU_SHARES, 'it is not at the low CPU priority')
  need(info.Config?.Image === image, 'its image is not the pinned one')
  return found
}

/**
 * The daemon has to be on this machine, on the one platform the benchmark measures: elsewhere the
 * set would leave the machine, and an emulated image would look slow.
 */
async function checkDaemon(docker, env) {
  const host =
    env.DOCKER_HOST ||
    (
      await must(docker, ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])
    ).stdout.trim()
  if (!/^(unix|npipe):\/\//.test(host)) {
    throw stop(
      `docker points at ${host}, not at this machine; nothing was started`,
      'unset DOCKER_HOST or choose a local docker context, then run it again.'
    )
  }
  const server = (
    await must(docker, ['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'])
  ).stdout.trim()
  if (server !== 'linux/amd64') {
    const why = `the comparison runs on Linux x86_64 only, and docker here is ${server}`
    throw stop(why, 'run it on a Linux x86_64 machine.')
  }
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
    stop(
      `ai-memory-pins.json has no ${what}; nothing was started`,
      'read it from its source and write it there with where it came from.'
    )
  if (!pins.version) throw unread('version')
  if (!pins.image?.repository) throw unread('image repository')
  if (!/^sha256:[0-9a-f]{64}$/.test(pins.image.digest ?? '')) throw unread('image digest')
  if (!pins.model?.name || !pins.model.url) throw unread('model name and address')
  const files = pins.model.files ?? []
  const names = files.map((file) => file.name).sort()
  if (names.join() !== MODEL_FILES.join()) throw unread(`list of ${MODEL_FILES.join(', ')}`)
  for (const file of files) {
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
      throw stop(`${name} is not downloaded`, RUN_FETCH)
    }
    if (found !== sha256) {
      const why = `the checksum of ${path.join(dir, name)} differs from the pin`
      throw stop(why, `delete that file and ${RUN_FETCH}`)
    }
  }
}

async function getFile(url) {
  const failed = (why) => stop(`${url}: ${why}`, 'check the network, then run --fetch again.')
  const response = await fetch(url, { signal: AbortSignal.timeout(PULL_MS) }).catch((err) => {
    throw failed(err.message)
  })
  if (!response.ok) throw failed(`${response.status} ${response.statusText}`)
  return Buffer.from(await response.arrayBuffer())
}

/** `--fetch`: the pinned image and the three model files, each kept only when it matches. */
export async function fetchDownloads({ log }, deps = {}) {
  const {
    docker = spawnDocker,
    pins = loadPins(),
    cacheDir = cacheHome(),
    download = getFile,
    env = process.env
  } = deps
  checkPins(pins)
  await checkDaemon(docker, env)
  log(`pulling ${imageOf(pins)}`)
  await must(docker, ['pull', imageOf(pins)], { interactive: true })
  const dir = path.join(cacheDir, pins.model.name)
  for (const { name, sha256 } of pins.model.files) {
    const target = path.join(dir, name)
    if ((await sha256Of(target)) === sha256) continue
    log(`downloading ${pins.model.url}/${name}`)
    const bytes = await download(`${pins.model.url}/${name}`)
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
      const why = `the checksum of ${name} differs from the pin; it was not kept`
      throw stop(why, 'check the pin against its source, then run --fetch again.')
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

/**
 * What a session start hook's answer adds to the session's context. Claude Code gets one of two
 * answers from the pinned version: an empty object, or the envelope below. A fetch that failed also
 * answers the empty object, and says so only on stderr.
 */
function contextOf({ stdout, stderr }) {
  const wrong = (why) =>
    stop(
      `ai-memory's session start ${why.slice(0, 300)}`,
      'see what `ai-memory hook --event session-start` answers at the pinned version, then run it ' +
        'again.'
    )
  if (stderr.includes('ai-memory hook warning')) throw wrong(`warned: ${stderr.trim()}`)
  let answer
  try {
    answer = JSON.parse(stdout)
  } catch {
    answer = undefined
  }
  const object = typeof answer === 'object' && answer !== null && !Array.isArray(answer)
  if (object && Object.keys(answer).length === 0) return ''
  const told = answer?.hookSpecificOutput
  if (told?.hookEventName !== 'SessionStart' || typeof told.additionalContext !== 'string') {
    throw wrong(`answered in another shape: ${JSON.stringify(stdout)}`)
  }
  return told.additionalContext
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

/** The five characters ai-memory escapes in the snippets it quotes. */
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }
const plain = (snippet) =>
  snippet.replace(/<\/?mark>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ENTITIES[name])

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

export async function create(context, deps = {}) {
  const { workDir, log, now, sessions, pages = [], history: historyWay, with: option } = context
  const {
    docker = spawnDocker,
    pins = loadPins(),
    cacheDir = cacheHome(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    env = process.env
  } = deps
  if (historyWay !== undefined && historyWay !== 'by-hand') {
    throw stop(`ai-memory has no history way "${historyWay}"`, 'use --history by-hand or none.')
  }
  if (option !== undefined && !OPTIONS.includes(option)) {
    throw stop(`ai-memory has no option "${option}"`, `use --with ${OPTIONS.join(', ')} or none.`)
  }
  const keepsReplies = option === CAPTURE_ASSISTANT
  const wordsOnly = option === NO_EMBEDDINGS
  checkPins(pins)
  const modelDir = path.join(cacheDir, pins.model.name)
  await checkModel(pins, modelDir)

  await checkDaemon(docker, env)
  const image = imageOf(pins)
  const present = await docker(['image', 'inspect', '--format', '{{json .RepoDigests}}', image])
  if (present.code !== 0) {
    const why = present.stderr.trim().slice(0, 200)
    throw stop(`the pinned ai-memory image is not on this machine (${why})`, RUN_FETCH)
  }
  if (!JSON.parse(present.stdout).includes(image)) {
    const why = `the image digest differs from the pins: ${present.stdout.trim()}`
    throw stop(why, `${RUN_FETCH}, or check the pin against its source.`)
  }

  // A run that was killed could not remove what it made. It is named here and never removed.
  const filter = ['--filter', 'label=harnu.memory-parity', '--format', '{{.Names}}']
  const earlier = await docker(['ps', '-a', ...filter])
  for (const left of earlier.stdout.split('\n').filter(Boolean)) {
    log(
      `ai-memory: a container of another run is there: ${left}. If no run is using it, remove it ` +
        `with: docker rm -f ${left} && docker volume rm ${left}-data`
    )
  }

  const name = `memory-parity-aimemory-${randomBytes(6).toString('hex')}`
  const volume = `${name}-data`
  const label = `harnu.memory-parity=${name}`
  let closing

  const run = async (args, options) => {
    if (closing) throw stop('the adapter is closed', 'start the run again.')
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
      throw stop(
        `could not remove what the run made: ${left.join('; ')}`,
        `remove it by hand: docker rm -f ${name}; docker volume rm ${volume}`
      )
    }
  }
  const close = () => (closing ??= remove())

  async function check() {
    const { stdout } = await run(['inspect', '--type', 'container', name])
    const found = openings(JSON.parse(stdout)[0], { volume, image })
    if (found.length > 0) {
      throw stop(
        `the ai-memory container is not closed: ${found.join(', ')}`,
        'compare with what `docker inspect` says of a container on this machine (a host without ' +
          'swap accounting reports MemorySwap -1); the run stops here and removes it.'
      )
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

  /** Every `ms` until `done` says so, at most `times`. `what` and `next` may be told at the end. */
  async function until(done, what, next, { ms = 1000, times = 600 } = {}) {
    for (let i = 0; i < times; i++) {
      if (await done()) return
      await sleep(ms)
    }
    const told = (value) => (typeof value === 'function' ? value() : value)
    const after = `${Math.round((ms * times) / 1000)} s`
    throw stop(`ai-memory: ${told(what)} after ${after}`, told(next))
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
      '--ipc',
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
      ...(keepsReplies ? ['--env', 'AI_MEMORY_CAPTURE_ASSISTANT=true'] : []),
      ...(wordsOnly ? ['--env', 'AI_MEMORY_EMBEDDING_PROVIDER=none'] : []),
      '--mount',
      `type=volume,src=${volume},dst=/data`,
      image
    ])
    await check()
    // The model files are in place before the first start, so search has vectors from the start.
    // Only the pinned files, and what a link points to, not the link.
    const stage = path.join(workDir, 'model')
    const models = path.join(stage, 'models', pins.model.name)
    mkdirSync(models, { recursive: true })
    for (const file of MODEL_FILES) {
      copyFileSync(path.join(modelDir, file), path.join(models, file))
    }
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
    const written = writeClaudeHome({ sessions, pages }, { home, repo, now, only: ids })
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
    // `docker cp` only adds, so a file this side no longer has is removed in there too.
    if (written.removed.length > 0) {
      await exec(['rm', '-f', '--', ...written.removed.map((file) => `${inside}/${file}`)])
    }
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
      throw stop(
        'ai-memory does not capture as set up (allowlist mode, the app folder only): ' +
          JSON.stringify({ listed, other }),
        'check `ai-memory install-hooks --capture-mode` and `hook --check-capture` at the pinned ' +
          'version; no event was sent.'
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
    if (keepsReplies && event === 'stop') command.push('--capture-assistant')
    return exec(command, { cwd, env: HOOK_ENV, input: JSON.stringify(payload) })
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
  const stored = () =>
    until(
      async () => (await unsent()) === 0,
      'events were still not sent',
      'run it again on a quiet machine; events that stay queued again are ai-memory not ' +
        'delivering them.'
    )

  // ---- what was sent is what is stored

  /** What the history and each played session sent: prompts, and results of tools. */
  const historySent = []
  const playedSent = []

  /**
   * How many events of one kind ai-memory holds for a session: 0 when it says it has no such
   * session, and `failed` when it could not say.
   */
  async function storedCount(sessionId, kind) {
    const args = JSON.stringify({ session_id: sessionId, kinds: [kind], limit: 1 })
    const tool = ['ai-memory', 'call', 'memory_read_session_observations', args]
    const result = await docker(['exec', '-w', APP, name, ...tool])
    if (result.code !== 0) {
      const why = result.stderr.trim()
      if (/(session|project|workspace) .*not found/i.test(why)) return { total: 0 }
      return { failed: why.slice(0, 300) || `exit ${result.code}` }
    }
    let total
    try {
      total = JSON.parse(result.stdout).total
    } catch {
      total = undefined
    }
    if (Number.isInteger(total)) return { total }
    return { failed: `it answered in another shape: ${result.stdout.slice(0, 200)}` }
  }

  /** The hand-run import's own report, when there was one. */
  let backfill

  /**
   * ai-memory drops an event it could not deliver, and marks an import done when it took nothing:
   * an empty queue and a done marker prove neither. So each session is read back.
   *
   * `first` is the session whose start set off the automatic import: with it stored and none of the
   * history, the import found the project taken by that start and did nothing.
   */
  async function mustHaveStored(sent, first) {
    let gaps = []
    let unread = []
    let raced = false
    const complete = async () => {
      gaps = []
      unread = []
      let kept = 0
      for (const { id, sessionId, prompts, tools } of sent) {
        for (const [kind, expected] of [
          ['user-prompt', prompts],
          ['post-tool-use', tools]
        ]) {
          if (expected === 0) continue
          const read = await storedCount(sessionId, kind)
          if (read.failed) unread.push(`${id}: ${read.failed}`)
          else {
            kept += read.total
            if (read.total < expected)
              gaps.push(`${id}: ${read.total} of ${expected} ${kind} events`)
          }
        }
      }
      raced =
        first !== undefined &&
        unread.length === 0 &&
        kept === 0 &&
        gaps.length > 0 &&
        (await storedCount(first, 'session-start')).total > 0
      return gaps.length === 0 && unread.length === 0
    }
    const what = () => {
      if (unread.length > 0) return `could not read back ${unread[0]}`
      if (raced) {
        return (
          `stored our first session start and none of the history (${gaps.join('; ')}): its ` +
          'automatic import lost the race against that start'
        )
      }
      const report = backfill ? `; its backfill said ${backfill}` : ''
      return `did not store all it was sent (${gaps.join('; ')}${report})`
    }
    const next = () => {
      if (unread.length > 0) {
        return (
          'the store may be whole: run it again; if the read fails again, try `ai-memory call ' +
          'memory_read_session_observations` at the pinned version.'
        )
      }
      if (raced) {
        return (
          'run it with --history by-hand, which runs `ai-memory backfill` before the first ' +
          'session start: npm run memory:parity -- --tool ai-memory --history by-hand'
        )
      }
      return (
        'run it once more; the same gap again is ai-memory losing what it was sent, which is a ' +
        'finding for the report.'
      )
    }
    await until(complete, what, next, { ms: 2000, times: 60 })
  }

  /** With the option on, a reply that was not kept would repeat the default under another name. */
  async function mustHaveReplies(sent) {
    const gaps = []
    for (const { id, sessionId, replies } of sent) {
      if (!replies) continue
      const args = { session_id: sessionId, kinds: ['stop'], limit: 200 }
      const { observations = [] } = JSON.parse(await call('memory_read_session_observations', args))
      const kept = observations.filter((o) => !['', 'stop'].includes((o.body ?? '').trim())).length
      if (kept < replies) gaps.push(`${id}: kept ${kept} of ${replies} replies`)
    }
    if (gaps.length === 0) return
    throw stop(
      `ai-memory did not keep the replies although assistant capture is on (${gaps.join('; ')})`,
      'check `capture_assistant` and `hook --capture-assistant` at the pinned version.'
    )
  }

  /** With embeddings off, a vector anywhere would repeat the default under another name. */
  async function mustNotEmbed() {
    const report = JSON.parse((await exec(['ai-memory', 'status', '--json'])).stdout)
    const seen = {
      embedder: report.providers?.embedding?.status,
      vectors: report.derived?.embedding_rows
    }
    if (seen.embedder !== 'disabled' || seen.vectors !== 0) {
      throw stop(
        `ai-memory still embeds although embeddings are switched off: ${JSON.stringify(seen)}`,
        'check `AI_MEMORY_EMBEDDING_PROVIDER` at the pinned version.'
      )
    }
  }

  /**
   * A model that does not load is only a warning to ai-memory, which then searches by words alone
   * and would be scored as if that were its best.
   */
  async function mustHaveEmbedded(pages) {
    if (wordsOnly) return mustNotEmbed()
    let seen
    await until(
      async () => {
        const report = JSON.parse((await exec(['ai-memory', 'status', '--json'])).stdout)
        seen = {
          embedder: report.providers?.embedding?.status,
          pages: report.counts?.pages_latest,
          vectors: report.derived?.embedding_rows,
          without: report.derived?.latest_pages_missing_embeddings
        }
        if (seen.embedder !== 'ok' && seen.embedder !== 'unknown') {
          throw stop(
            `ai-memory has no working embedder: ${JSON.stringify(seen)}`,
            `delete the model folder in the cache, ${RUN_FETCH}, and run it again.`
          )
        }
        return seen.pages >= pages && seen.vectors > 0 && seen.without === 0
      },
      () => `not every page was stored with its embedding (${JSON.stringify(seen)})`,
      'run it again on a quiet machine; a page without a vector again is ai-memory failing to ' +
        'embed it.',
      { ms: 5000, times: 360 }
    )
  }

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
      if (body === undefined) {
        throw stop(
          `ai-memory found ${file} and cannot read it`,
          'run it again; the same page again is a finding for the report.'
        )
      }
      units.push(body)
    }
    return units
  }

  const answerOf = (json) => {
    // The pinned version always sends `hits`, and `raw_hits` only when it has some.
    const { hits, raw_hits: raw = [] } = JSON.parse(json)
    if (!Array.isArray(hits) || !Array.isArray(raw)) {
      throw stop(
        `ai-memory's search answered in another shape: ${json.slice(0, 300)}`,
        'see what `memory_query` answers at the pinned version; the adapter has to learn that ' +
          'shape before a run.'
      )
    }
    return {
      pages: hits.map((hit) => ({ key: hit.path, file: hit.path })),
      quotes: raw.map((hit) => ({
        key: hit.id,
        text: `${hit.title}\n${plain(hit.snippet)}`
      }))
    }
  }
  const way = async ({ pages, quotes }) => ({
    units: await unitsOf(pages.map((p) => p.file)),
    quotes: quotes.map((q) => q.text)
  })

  let pagesSent = 0
  const commandCosts = []
  const timed = async (tool, args) => {
    // In the project's folder, like every other call: the folder names the project that is asked.
    const result = await exec(['sh', '-c', TIMED, 'sh', tool, JSON.stringify(args)])
    return { json: result.stdout, ms: Number(/__ms (\d+)/.exec(result.stderr)[1]) }
  }

  const notes = [...NOTES, ...(option ? [OPTION_NOTES[option]] : [])]

  return {
    version: pins.version,
    notes,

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
      // Asked for when the automatic import lost the race: before any session start is stored.
      const byHand = historyWay === 'by-hand' && taken.length > 0
      if (byHand) {
        backfill = (await exec(['ai-memory', 'backfill', '--json'])).stdout.trim()
        notes.push(BY_HAND)
      }
      await hook(starting(at), session)
      const marker = createHash('sha256').update(APP).digest('hex')
      await until(
        async () => (await docker(['exec', name, 'sh', '-c', IMPORTED, 'sh', marker])).code === 0,
        'the history import had not finished',
        'run it again; if the import never finishes, run it with --history by-hand.'
      )
      await hook(ending(at), session)
      await stored()
      for (const [i, taking] of taken.entries()) {
        const prompted = (line) => line.origin?.kind === 'human' && !line.isCompactSummary
        // The importer keeps a tool's result under a kind of its own, so only prompts are counted.
        const prompts = taking.lines.filter(prompted).length
        const { sessionId } = taking
        historySent.push({ id: history[i].id, sessionId, prompts, tools: 0 })
      }
      await mustHaveStored(historySent, byHand ? undefined : session.sessionId)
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
          // `write-page`, which reads the body from stdin, has no option for these.
          if (args.relations || args.source_files || args.expires_at) {
            throw stop(
              `page ${page.id} is too large to be written with its fields`,
              'keep that page under 100,000 bytes, or drop the field from it.'
            )
          }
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
      pagesSent = pages.length
      await mustHaveEmbedded(pagesSent)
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
      // What an excluded session leaves behind is the benchmark's to judge, not a gap.
      if (!excluded) {
        const count = (kind) => events.filter((e) => e.event === kind).length
        const prompts = count('user-prompt-submit')
        const tools = count('post-tool-use')
        const replies = events.filter((e) => e.data.last_assistant_message).length
        playedSent.push({ id: session.id, sessionId: own.sessionId, prompts, tools, replies })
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
      // A session cut off in a turn has its events sent by now: all of it must be there.
      await mustHaveStored([...historySent, ...playedSent])
      if (keepsReplies) await mustHaveReplies(playedSent)
      if (pagesSent) await mustHaveEmbedded(pagesSent)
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
        'run it again on a quiet machine.',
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
      const started = (await boot('startup')).length
      const briefing = (await call('memory_briefing', {})).length
      const first = await call('memory_read_page', { path: biggest })
      // As for Harnu: when the default read brings no body, the next one counts too.
      let next
      if (!JSON.parse(first).body?.trim()) {
        next = await call('memory_read_page', { path: biggest, max_chars: 64_000 })
      }
      return {
        toolDefs: JSON.stringify(definitions).length,
        instructions: block.length,
        boot: started,
        defaultRead: briefing,
        readPage: first.length,
        ...(next !== undefined ? { readPageNext: next.length } : {})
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
