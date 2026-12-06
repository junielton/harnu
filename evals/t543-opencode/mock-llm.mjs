// Scripted OpenAI-compatible chat model for the T543 spike.
// OpenCode runs its real tools and permission engine; only the model is fake.
// The last user message drives the script:
//   "TOOL <toolName> <json-args>"  -> one tool call, then "done" after the result
//   "SLOW <ms> ..."                -> delay the first chunk (to observe working state)
//   anything else                   -> plain text reply "ok"
import http from 'node:http'
import fs from 'node:fs'

const PORT = Number(process.env.MOCK_PORT || 47900)
const LOG = process.env.MOCK_LOG || new URL('./mock-llm.log', import.meta.url).pathname
let n = 0

function log(o) {
  fs.appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + '\n')
}

function lastUser(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'user') {
      if (typeof m.content === 'string') return m.content
      if (Array.isArray(m.content)) return m.content.map((c) => c.text || '').join('')
    }
  }
  return ''
}

function sse(res, obj) {
  res.write('data: ' + JSON.stringify(obj) + '\n\n')
}

const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', async () => {
    let j = {}
    try {
      j = JSON.parse(body || '{}')
    } catch {
      /* not JSON: treat as an empty request */
    }
    const msgs = j.messages || []
    const tools = (j.tools || []).map((t) => t.function?.name || t.name)
    const last = msgs[msgs.length - 1] || {}
    const user = lastUser(msgs)
    log({ path: req.url, stream: j.stream, tools, lastRole: last.role, user: user.slice(0, 200) })
    if (!req.url.includes('chat/completions')) {
      res.writeHead(404).end()
      return
    }
    const id = 'chatcmpl-' + ++n
    const base = {
      id,
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model: j.model
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const slow = /SLOW (\d+)/.exec(user)
    if (slow && last.role === 'user') await new Promise((r) => setTimeout(r, Number(slow[1])))
    const usage = { prompt_tokens: 120 + n, completion_tokens: 7, total_tokens: 127 + n }
    const tm = /TOOL (\S+) (\{.*\})/.exec(user)
    if (tm && last.role !== 'tool') {
      sse(res, {
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  index: 0,
                  id: 'call_' + n,
                  type: 'function',
                  function: { name: tm[1], arguments: '' }
                }
              ]
            },
            finish_reason: null
          }
        ]
      })
      sse(res, {
        ...base,
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { arguments: tm[2] } }] },
            finish_reason: null
          }
        ]
      })
      sse(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
    } else {
      const text = last.role === 'tool' ? 'done' : 'ok'
      sse(res, {
        ...base,
        choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }]
      })
      sse(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    }
    sse(res, { ...base, choices: [], usage })
    res.write('data: [DONE]\n\n')
    res.end()
  })
})
server.listen(PORT, '127.0.0.1', () => console.log('mock llm on', PORT))
