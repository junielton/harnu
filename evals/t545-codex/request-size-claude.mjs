// T545 T122: the same measurement for Claude Code, without a login: `claude -p` against a fake API that
// keeps the first request. HOME and CLAUDE_CONFIG_DIR are under $SPIKE_DIR, the key is a made-up word.
// Claude Code loads MCP tools on demand for its own API; for another address it must be told to
// (ENABLE_TOOL_SEARCH). Run it like the others, with CLAUDE_BIN=<path of claude>.
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import * as L from './lib.mjs'
import { checklist, finish, startHarnu } from './harnu.mjs'
import { MORE, scratch, serve, size } from './request-lib.mjs'

const { checks, check } = checklist()
const facts = {}
const d = await L.makeHome('claude')
const harnu = await startHarnu(d, {}, MORE)
const h = harnu.code
const guide = [h.GUIDE.trim(), h.memoryLanguageLine('en'), h.autoOrganizeLine(true)].join('\n\n')
const promptFile = path.join(d.root, 'guide.md')
await fs.writeFile(promptFile, guide)
const mcp = await serve(h)
const config = {
  mcpServers: { harnu: { type: 'http', url: mcp.url, headers: { Authorization: 'Bearer x' } } }
}
const configFile = path.join(d.root, 'mcp.json')
await fs.writeFile(configFile, JSON.stringify(config))

const bodies = []
const api = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    if (!/\/v1\/messages(\?|$)/.test(req.url)) return res.writeHead(404).end('{}')
    bodies.push(JSON.parse(body))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`)
    const usage = { input_tokens: 1, output_tokens: 1 }
    const message = {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'x',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage
    }
    send({ type: 'message_start', message })
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } })
    send({ type: 'content_block_stop', index: 0 })
    send({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage })
    send({ type: 'message_stop' })
    res.end()
  })
})
await new Promise((r) => api.listen(0, '127.0.0.1', r))

async function run(name, args) {
  bodies.length = 0
  const env = {
    PATH: process.env.PATH,
    HOME: d.home,
    CLAUDE_CONFIG_DIR: path.join(d.root, 'claude'),
    ANTHROPIC_API_KEY: 'made-up',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.address().port}`,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ENABLE_TOOL_SEARCH: 'true'
  }
  const child = spawn(process.env.CLAUDE_BIN, ['-p', 'hi', '--strict-mcp-config', ...args], {
    cwd: d.proj,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let out = ''
  child.stdout.on('data', (c) => (out += c))
  child.stderr.on('data', (c) => (out += c))
  const timer = setTimeout(() => child.kill(), 50_000)
  await new Promise((r) => child.on('exit', r))
  clearTimeout(timer)
  const b = bodies.find((x) => (x.tools || []).length > 1) ?? bodies[0]
  if (!b) return check(`${name}: a request came`, false, out.slice(0, 600))
  const harnuTools = (b.tools || []).filter((t) => /mcp__harnu/.test(t.name || ''))
  const sent = harnuTools.filter((t) => !t.defer_loading)
  const all = JSON.stringify(b)
  facts[name] = {
    total: all.length,
    system: size(b.system),
    guide:
      JSON.stringify(b.system).includes('harnu-features v') || all.includes('harnu-features v'),
    tools: (b.tools || []).length,
    toolChars: size(b.tools),
    harnuTools: sent.length,
    harnuToolChars: size(sent),
    deferredWithDefinition: harnuTools.length - sent.length,
    deferredChars: size(harnuTools.filter((t) => t.defer_loading)),
    names: new Set(all.match(/mcp__harnu__\w+/g)).size,
    messages: size(b.messages),
    largest: b.messages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : [m.content]))
      .map((c) => `${size(c)} ${(c.text ?? '').slice(0, 70)}`)
  }
  await fs.writeFile(path.join(process.env.BODIES_DIR, `claude-${name}.json`), all)
  check(`${name}: a request came`, true)
}
await run('bare', [])
await run('operator', ['--mcp-config', configFile, '--append-system-prompt-file', promptFile])
console.log(JSON.stringify(facts, null, 1))
api.close()
mcp.close()
await harnu.stop()
await finish(scratch, 'request-size-claude', checks, facts, [[d.root, '$SPIKE']])
