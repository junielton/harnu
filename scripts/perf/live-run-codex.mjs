/**
 * The Codex half of a live stall-monitor run (T545 F11): real Codex CLI with the fake model of
 * `evals/t545-codex`, never the operator's `~/.codex`. Procedure: `scripts/perf/live-run.md`.
 *
 *   SPIKE_DIR=<scratch> MOCK_PORT=<port> node scripts/perf/live-run-codex.mjs seed --folder <FOLDER> --threads 1000
 *   SPIKE_DIR=<scratch> MOCK_PORT=<port> node scripts/perf/live-run-codex.mjs work --folder <FOLDER> \
 *     --user-data <UD> --sessions 5 --minutes 5 --out <run folder> --label on-1
 *
 * `seed` makes the Codex home and fills its store with threads that real Codex wrote, for Harnu to list.
 * `work` opens the sessions through Harnu's own `create_session`, joins each session's server as one more
 * client, as the operator's terminal is, and keeps every session in a turn until the time is up. It presses
 * nothing in Harnu and allows nothing: every command it asks for is one Codex runs without a question.
 */
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { cleanup, connect, makeHome, sleep, startServer } from '../../evals/t545-codex/lib.mjs'

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const given = arg('folder')
if (!given) {
  console.error('Give --folder <the folder the sessions run in>.')
  process.exit(2)
}
// Harnu and Codex both go by the real path: /tmp is a link on a Mac.
const folder = await realpath(given)

/** Resolves at the next end of a turn of `threadId`. */
const turnEnd = (client, threadId) =>
  new Promise((resolve) => {
    const on = (msg) => {
      if (msg.method !== 'turn/completed' || msg.params?.threadId !== threadId) return
      client.off('notification', on)
      resolve(msg.params.turn?.status)
    }
    client.on('notification', on)
  })

async function turn(client, threadId, text) {
  const ended = turnEnd(client, threadId)
  await client.request('turn/start', { threadId, input: [{ type: 'text', text }] })
  return Promise.race([ended, sleep(120_000).then(() => 'timeout')])
}

async function seed() {
  const threads = Number(arg('threads', '1000'))
  const home = await makeHome('live', {
    extraToml: `\n[projects."${folder}"]\ntrust_level = "trusted"\n`
  })
  const server = await startServer(home, 'seed.sock')
  const { client } = server
  client.dropDeltas = true
  let made = 0
  const one = async () => {
    while (made < threads) {
      const n = made++
      const { thread } = await client.request('thread/start', { cwd: folder })
      await turn(client, thread.id, `Look at slice ${n} and say what is left`)
      await client.request('thread/unsubscribe', { threadId: thread.id }).catch(() => {})
      client.log.length = 0
    }
  }
  const t0 = Date.now()
  await Promise.all(Array.from({ length: 8 }, one))
  const page = await client.request('thread/list', { limit: 1 })
  console.log(
    `[live-codex] ${threads} threads in ${Date.now() - t0} ms, newest ${page.data[0]?.id}`
  )
  console.log(`CODEX_HOME=${home.codexHome}`)
  await cleanup()
  process.exit(0) // the timers of finished turns are still set
}

/** What a session does over and over: tool calls, a long answer, a patch, a command with much output. */
const script = (k) =>
  [
    Array.from({ length: 20 }, (_, i) => `SHELL echo step ${i}; ls`).join(' >>> '),
    'STREAM 400',
    `PATCH .harnu/out/live-${k}.md`,
    'SHELL head -c 300000 /dev/urandom | base64'
  ][k % 4]

async function work() {
  const userData = arg('user-data')
  const out = arg('out')
  const label = arg('label', 'on')
  const count = Number(arg('sessions', '5'))
  const minutes = Number(arg('minutes', '5'))
  if (!userData || !out) {
    console.error('Give --user-data <dir> and --out <run folder>.')
    process.exit(2)
  }
  const { mcpServers } = JSON.parse(await readFile(join(userData, 'harnu.mcp.json'), 'utf8'))
  const { url, headers } = mcpServers.harnu
  const mcp = new Client({ name: 'live-run-codex', version: '1' })
  await mcp.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }))
  const opened = []
  for (let n = 0; n < count; n++) {
    const t0 = Date.now()
    const answer = await mcp.callTool(
      { name: 'create_session', arguments: { folder, provider: 'codex', prePrompt: `Open ${n}` } },
      undefined,
      { timeout: 110_000 }
    )
    const ack = JSON.parse(answer.content[0].text)
    if (!ack.ok) throw new Error(`create_session ${n}: ${JSON.stringify(ack)}`)
    opened.push({ id: ack.result?.qualifiedId ?? null, ms: Date.now() - t0 })
    console.log(`[live-codex] session ${n}: ${opened[n].id} in ${opened[n].ms} ms`)
  }
  await mcp.close()

  const sockets = (await readdir(join(userData, 'codex'))).filter((f) => f.endsWith('.sock'))
  if (sockets.length !== count) throw new Error(`${sockets.length} sockets for ${count} sessions`)
  const until = Date.now() + minutes * 60_000
  const sessions = await Promise.all(
    sockets.map(async (name) => {
      const client = await connect(join(userData, 'codex', name), 'live-run')
      client.dropDeltas = true
      const asked = []
      client.on('serverRequest', (m) => asked.push(m.method))
      const { data } = await client.request('thread/loaded/list', {})
      const threadId = data[0]
      await client.request('thread/resume', { threadId })
      const ends = {}
      let turns = 0
      while (Date.now() < until) {
        const status = (await turn(client, threadId, script(turns++))) ?? 'none'
        ends[status] = (ends[status] ?? 0) + 1
        client.log.length = 0
        await sleep(500)
      }
      return { threadId, turns, ends, asked: asked.length, notifications: client.counts }
    })
  )
  await mkdir(out, { recursive: true })
  await writeFile(
    join(out, `${label}.work.json`),
    JSON.stringify({ label, minutes, opened, sessions }, null, 2) + '\n'
  )
  console.log(JSON.stringify(sessions, null, 2))
  process.exit(0)
}

await (process.argv[2] === 'seed' ? seed() : work())
