// A stdio MCP server with one tool, `whoami`, that answers with the SPIKE_TOKEN its process was
// started with. S5 uses it as "an MCP call" the guard must deny; S6 starts two threads with
// different tokens and checks each thread reaches only its own.
import fs from 'node:fs'
import readline from 'node:readline'

const TOKEN = process.env.SPIKE_TOKEN || '(none)'
const LOG = process.env.SPIKE_MCP_LOG
const log = (o) =>
  LOG &&
  fs.appendFileSync(
    LOG,
    JSON.stringify({ t: Date.now(), pid: process.pid, token: TOKEN, ...o }) + '\n'
  )
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
log({ event: 'start' })
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m
  try {
    m = JSON.parse(line)
  } catch {
    return
  }
  if (m.method === 'initialize') {
    out({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        protocolVersion: m.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'spike-echo', version: '0.0.0' }
      }
    })
  } else if (m.method === 'tools/list') {
    out({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        tools: [
          {
            name: 'whoami',
            description: 'Returns the token this MCP server was started with.',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: true }
          }
        ]
      }
    })
  } else if (m.method === 'tools/call') {
    log({ event: 'call', tool: m.params?.name })
    out({
      jsonrpc: '2.0',
      id: m.id,
      result: { content: [{ type: 'text', text: 'token=' + TOKEN }] }
    })
  } else if (m.id !== undefined) {
    out({ jsonrpc: '2.0', id: m.id, result: {} })
  }
})
