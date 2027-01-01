// T545 T122: what request-size.mjs and request-ways.mjs share: Codex's own model catalog, Harnu's MCP
// server with its real tool list, and the bodies of the requests the fake model got (BODIES_DIR).
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as L from './lib.mjs'

const pexec = promisify(execFile)
const BODIES = process.env.BODIES_DIR
if (!BODIES) throw new Error('BODIES_DIR must be set, for the fake model too')
export const scratch = L.homeDirs('catalog')
await fs.mkdir(scratch.home, { recursive: true })
await fs.mkdir(scratch.codexHome, { recursive: true })
const { stdout: catalogText } = await pexec('codex', ['debug', 'models'], {
  env: L.codexEnv(scratch),
  maxBuffer: 1 << 26
})
export const catalog = JSON.parse(catalogText).models

export const text = (it) =>
  typeof it.content === 'string' ? it.content : (it.content || []).map((c) => c.text || '').join('')
export const size = (v) => (v === undefined ? 0 : JSON.stringify(v).length)

/** One request body by part: characters of the JSON as it was sent. */
export function measure(body, guideStart) {
  const input = body.input || []
  const holdsTools = input.filter((it) => Array.isArray(it.tools))
  const tools = [...(body.tools || []), ...holdsTools.flatMap((it) => it.tools)]
  const guide = input.filter((it) => guideStart && text(it).includes(guideStart))
  return {
    total: size(body),
    instructions: size(body.instructions),
    tools: size(body.tools) + holdsTools.reduce((n, it) => n + size(it), 0),
    guideTimes: guide.length,
    byTool: Object.fromEntries(tools.map((t) => [t.name || t.type, size(t)])),
    items: input
      .filter((it) => !holdsTools.includes(it))
      .map(
        (it) =>
          `${it.role || it.type} ${size(it)} ${text(it)
            .slice(0, 50)
            .replace(/<cwd>.*/s, '<cwd>…')}`
      )
  }
}

export const MORE = `
  export { MCP_TOOLS } from './mcp/tool-catalog'
  export { buildHarnuMcpInstructions } from './mcp/instructions'
  export { memoryLanguageLine } from './memory-language'
  export { autoOrganizeLine } from './auto-organize-line'
  export { CALLER_SESSION_OPS } from './mcp/session-id-args'
  export { verbsOf, scopedSpawnLine } from './mcp/scope'
  export { codexEnvironmentDoc, codexTopics } from './providers/codex/guide'
  export { z } from 'zod'
  export { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
  export { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
  export { default as GUIDE } from '../../docs/harnu-features.md'`

/**
 * Harnu's server with the tools `verbs` names (all when left out) and the topics of that `kind` of
 * session, registered as server.ts does, and what `more` adds to it. Each request gets a server of its own.
 */
export async function serve(h, verbs, kind, more = () => {}) {
  const { MCP_TOOLS, McpServer, StreamableHTTPServerTransport, CALLER_SESSION_OPS, z } = h
  const listed = []
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(405).end()
    const mcp = new McpServer(
      { name: 'harnu', version: '1' },
      { instructions: h.buildHarnuMcpInstructions(h.memoryLanguageLine('en')) }
    )
    for (const def of MCP_TOOLS) {
      if (verbs && !verbs.includes(def.op)) continue
      const own = !verbs && CALLER_SESSION_OPS.has(def.op) && def.inputSchema instanceof z.ZodObject
      mcp.registerTool(
        def.name,
        {
          description: def.description,
          inputSchema: own
            ? def.inputSchema.safeExtend({ sessionId: def.inputSchema.shape.sessionId.optional() })
            : def.inputSchema,
          ...(def.alwaysLoad ? { _meta: { 'anthropic/alwaysLoad': true } } : {})
        },
        async (args) => {
          listed.push({ called: def.op, args })
          return { content: [{ type: 'text', text: `${def.op} answered` }] }
        }
      )
    }
    for (const t of h.codexTopics(kind)) {
      const uri = `harnu://guide/${t.name}`
      const mimeType = 'text/markdown'
      mcp.registerResource(t.name, uri, { description: t.about, mimeType }, () => {
        listed.push({ called: uri })
        return { contents: [{ uri, mimeType, text: t.text }] }
      })
    }
    more(mcp, listed)
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.on('close', () => void mcp.close())
    await mcp.connect(t)
    await t.handleRequest(req, res)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    calls: listed,
    close: () => server.close()
  }
}

const LOG = path.join(L.SPIKE_DIR, 'mock-llm.log')
/** The bodies of the requests whose turn began with `prompt`. */
export async function bodiesOf(prompt) {
  const ks = (await L.readJsonl(LOG)).filter((e) => e.user === prompt).map((e) => e.k)
  return Promise.all(
    ks.map(async (k) => JSON.parse(await fs.readFile(path.join(BODIES, `${k}.json`), 'utf8')))
  )
}
