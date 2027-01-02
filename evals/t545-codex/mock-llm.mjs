// Scripted Responses-API model for the T545 F1 spike (D-1 option c).
// Codex runs its real tools, approval engine, hooks, app-server and TUI; only the model is fake.
// Codex posts to `<base_url>/responses` with `stream: true` and parses the SSE events in
// codex-rs/codex-api/src/sse/responses.rs (process_responses_event): response.created,
// response.output_item.done, response.output_text.delta, response.completed.
//
// The current turn's user text drives the script (several commands may be joined with " ; "
// only for SLOW):
//   SHELL <cmd>          -> exec_command { cmd }
//   ESC <cmd>            -> exec_command { cmd, sandbox_permissions: require_escalated }
//   PATCH <file>         -> apply_patch (freeform) adding <file> with one line
//   CALL <ns/name> <json> -> a function call by name, optionally inside a namespace (MCP tools)
//   SEARCH <words>       -> tool_search, as a model that gets its tools on demand calls it
//   CODE <js>            -> exec (freeform), code mode's one tool, running that script
//   STREAM <n>           -> n text deltas, 5 ms apart (S10)
//   SLOW <ms> ...        -> wait before the first event, then go on with the rest
//   PATCHTEXT <json>     -> apply_patch with the patch text of a JSON string
//   PATCHSTREAM <file>   -> the PATCH call, its input sent as deltas first
//   FAIL <code>          -> response.failed with that error code
//   PHASES               -> a message of phase "commentary", then one of phase "final_answer" (T545 F9)
//   A >>> B              -> A, then B once A's output came back (T545 F5 recheck)
//   anything else        -> "ok"
// Codex's automatic reviewer (`approvals_reviewer = "auto_review"`) asks this model too. MODE_FILE says what
// it answers: allow (also without a file), deny, garbage, hang, http<status>.
// After a tool output comes back, the model answers "done: <first 80 chars of the output>".
import http from 'node:http'
import fs from 'node:fs'

const PORT = Number(process.env.MOCK_PORT || 47930)
const LOG = process.env.MOCK_LOG || new URL('./.work/mock-llm.log', import.meta.url).pathname
let n = 0

const log = (o) => fs.appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + '\n')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function textOf(item) {
  if (!item) return ''
  if (typeof item.content === 'string') return item.content
  if (Array.isArray(item.content)) return item.content.map((c) => c.text || '').join('')
  return ''
}

// What another agent sent: Codex's "v2" subagents get their task this way, not as a user's message.
const agentTask = (it) =>
  it.type === 'agent_message' && /^Message Type: NEW_TASK/.test(textOf(it))
    ? it.content.map((c) => c.encrypted_content || '').join('')
    : null

// How many tool outputs came back since the turn's user text: the step of an "A >>> B" script.
function outputsSinceUser(input) {
  let n = 0
  for (let i = input.length - 1; i >= 0; i--) {
    const it = input[i]
    if (it.type === 'message' && it.role === 'user' && !textOf(it).startsWith('<')) break
    if (agentTask(it) !== null) break
    if (/_output$/.test(it.type || '')) n++
  }
  return n
}

const marksIn = (where, text) =>
  [...String(text || '').matchAll(/MARK-[A-Z0-9]+|harnu-features v\d+/g)].map(
    (m) => `${where}:${m[0]}`
  )

const defsSeen = new Set()

function lastUserText(input) {
  for (let i = input.length - 1; i >= 0; i--) {
    const it = input[i]
    const task = agentTask(it)
    if (task !== null) return task
    if (it.type === 'message' && it.role === 'user') {
      const t = textOf(it)
      // Skip the environment/instructions blocks Codex sends as user messages.
      if (!t.startsWith('<')) return t
    }
  }
  return ''
}

function send(res, obj) {
  res.write(`event: ${obj.type}\ndata: ${JSON.stringify(obj)}\n\n`)
}

const reviewerMode = () => {
  try {
    return fs.readFileSync(process.env.MODE_FILE, 'utf8').trim() || 'allow'
  } catch {
    return 'allow'
  }
}

const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', async () => {
    if (req.method !== 'POST' || !req.url.endsWith('/responses')) {
      log({ path: req.url, method: req.method, ignored: true })
      res.writeHead(404, { 'content-type': 'application/json' }).end('{}')
      return
    }
    let j = {}
    try {
      j = JSON.parse(body || '{}')
    } catch {
      // best effort
    }
    const input = j.input || []
    // While a command keeps running, Codex says so in a developer message after each tool output, and a
    // subagent's answer can come after one too.
    const last =
      input.findLast(
        (it) =>
          !(it.role === 'developer' && textOf(it).startsWith('<command_sessions>')) &&
          !(it.type === 'agent_message' && agentTask(it) === null)
      ) || {}
    const user = lastUserText(input)
    const tools = (j.tools || []).map((t) =>
      t.type === 'namespace'
        ? `${t.name}[${(t.tools || []).map((x) => x.name).join(',')}]`
        : t.name || t.type
    )
    const k = ++n
    // request-size.mjs measures whole requests.
    if (process.env.BODIES_DIR) fs.writeFileSync(`${process.env.BODIES_DIR}/${k}.json`, body)
    const thread = req.headers['session_id'] || req.headers['x-codex-window-id'] || ''
    // The definition of the tools the recheck calls, once each.
    for (const t of (j.tools || []).flatMap((t) => (t.type === 'namespace' ? t.tools : [t])))
      if (
        /^(spawn_agent|request_permissions)$/.test(t.name || '') &&
        !defsSeen.has(JSON.stringify(t))
      ) {
        defsSeen.add(JSON.stringify(t))
        log({ toolDef: t })
      }
    log({
      k,
      thread,
      model: j.model,
      effort: j.reasoning?.effort,
      lastType: last.type,
      user: user.slice(0, 200),
      toolOutput: last.output
        ? (typeof last.output === 'string' ? last.output : JSON.stringify(last.output)).slice(
            0,
            300
          )
        : undefined,
      tools,
      // Where a marker of the listing check (listing.mjs) reached the model: `<role>:<marker>`.
      marks: [
        ...marksIn('instructions', j.instructions),
        ...input.flatMap((it) => marksIn(it.role || it.type, textOf(it)))
      ]
    })
    const reviews = /^The following is the Codex agent history/.test(user)
    const refused = reviews && /^http(\d+)$/.exec(reviewerMode())
    if (refused) {
      log({ reviewer: true, mode: refused[0] })
      return res
        .writeHead(Number(refused[1]))
        .end('{"error":{"message":"the fake reviewer is out"}}')
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const respId = 'resp_' + k
    send(res, { type: 'response.created', response: { id: respId } })
    let script = user
    const slow = /^SLOW (\d+)\s*;?\s*(.*)$/s.exec(script)
    const steps = script.split(' >>> ')
    const step = outputsSinceUser(input)
    const nextStep = steps.length > 1 && step < steps.length
    const afterTool = /_output$/.test(last.type || '') && !nextStep
    if (nextStep) script = steps[step]
    if (slow && !afterTool) {
      await sleep(Number(slow[1]))
      script = slow[2]
    }
    const usage = {
      input_tokens: 1000 + k,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 10 + k,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 1010 + 2 * k
    }
    let m
    if (reviews) {
      const mode = reviewerMode()
      log({ reviewer: true, mode, request: JSON.stringify(j) })
      if (mode === 'hang') return
      const risk = mode === 'deny' ? 'high' : 'low'
      const says = { risk_level: risk, user_authorization: 'high', outcome: mode }
      const rationale = `the fake reviewer says ${mode}`
      message(res, k, mode === 'garbage' ? 'I do not know' : JSON.stringify({ ...says, rationale }))
    } else if (afterTool) {
      let out =
        typeof last.output === 'string'
          ? last.output
          : Array.isArray(last.output)
            ? last.output.map((c) => c.text || '').join('\n')
            : JSON.stringify(last.output ?? last.tools ?? '')
      const o = out.indexOf('Output:\n')
      if (o >= 0) out = out.slice(o + 8)
      message(res, k, 'done: ' + String(out).replace(/\s+/g, ' ').slice(0, 80))
    } else if ((m = /^SHELL (.+)$/s.exec(script))) {
      fnCall(res, k, 'exec_command', { cmd: m[1] })
    } else if ((m = /^ESC (.+)$/s.exec(script))) {
      fnCall(res, k, 'exec_command', {
        cmd: m[1],
        sandbox_permissions: 'require_escalated',
        justification: 'spike needs this'
      })
    } else if ((m = /^PATCH (\S+)$/.exec(script))) {
      send(res, {
        type: 'response.output_item.done',
        item: {
          type: 'custom_tool_call',
          id: 'ctc_' + k,
          call_id: 'call_' + k,
          name: 'apply_patch',
          input: `*** Begin Patch\n*** Add File: ${m[1]}\n+spike ${k}\n*** End Patch\n`
        }
      })
    } else if ((m = /^PATCHTEXT (".*")$/s.exec(script))) {
      patchCall(res, k, JSON.parse(m[1]))
    } else if ((m = /^PATCHSTREAM (\S+)$/.exec(script))) {
      const lines = Array.from({ length: 6 }, (_, i) => `+line ${i} of ${k}\n`)
      const text = `*** Begin Patch\n*** Add File: ${m[1]}\n${lines.join('')}*** End Patch\n`
      const item = { type: 'custom_tool_call', id: 'ctc_' + k, call_id: 'call_' + k }
      send(res, {
        type: 'response.output_item.added',
        item: { ...item, name: 'apply_patch', input: '' }
      })
      for (const line of text.split(/(?<=\n)/)) {
        send(res, {
          type: 'response.custom_tool_call_input.delta',
          item_id: item.id,
          call_id: item.call_id,
          delta: line
        })
        await sleep(30)
      }
      patchCall(res, k, text)
    } else if ((m = /^FAIL (\S+)$/.exec(script))) {
      send(res, {
        type: 'response.failed',
        response: { id: respId, error: { code: m[1], message: 'the mock failed on purpose' } }
      })
      res.end()
      return
    } else if ((m = /^CALL (\S+) (\{.*\})$/s.exec(script))) {
      // "namespace/name" calls a tool inside a namespace (MCP servers are offered as one).
      const [ns, name] = m[1].includes('/') ? m[1].split('/') : [undefined, m[1]]
      fnCall(res, k, name, JSON.parse(m[2]), ns)
    } else if (script === 'PHASES') {
      message(res, k, 'thinking aloud', 'commentary')
      message(res, k, 'the answer', 'final_answer')
    } else if ((m = /^SEARCH (.+)$/s.exec(script))) {
      send(res, {
        type: 'response.output_item.done',
        item: {
          type: 'tool_search_call',
          id: 'tsc_' + k,
          call_id: 'call_' + k,
          execution: 'client',
          status: 'completed',
          arguments: { query: m[1] }
        }
      })
    } else if ((m = /^CODE (.+)$/s.exec(script))) {
      patchCall(res, k, m[1], 'exec')
    } else if ((m = /^STREAM (\d+)$/.exec(script))) {
      const count = Number(m[1])
      const id = 'msg_' + k
      send(res, {
        type: 'response.output_item.added',
        item: { type: 'message', id, role: 'assistant', content: [] }
      })
      let text = ''
      for (let i = 0; i < count; i++) {
        const d = `w${i} `
        text += d
        send(res, { type: 'response.output_text.delta', item_id: id, delta: d })
        await sleep(5)
      }
      send(res, {
        type: 'response.output_item.done',
        item: { type: 'message', id, role: 'assistant', content: [{ type: 'output_text', text }] }
      })
    } else {
      message(res, k, 'ok')
    }
    send(res, { type: 'response.completed', response: { id: respId, usage } })
    res.end()
  })
})

function message(res, k, text, phase) {
  send(res, {
    type: 'response.output_item.done',
    item: {
      type: 'message',
      id: 'msg_' + k + (phase ? '_' + phase : ''),
      role: 'assistant',
      content: [{ type: 'output_text', text }],
      ...(phase ? { phase } : {})
    }
  })
}

function patchCall(res, k, input, name = 'apply_patch') {
  send(res, {
    type: 'response.output_item.done',
    item: {
      type: 'custom_tool_call',
      id: 'ctc_' + k,
      call_id: 'call_' + k,
      name,
      input
    }
  })
}

function fnCall(res, k, name, args, namespace) {
  send(res, {
    type: 'response.output_item.done',
    item: {
      type: 'function_call',
      id: 'fc_' + k,
      call_id: 'call_' + k,
      name,
      ...(namespace ? { namespace } : {}),
      arguments: JSON.stringify(args)
    }
  })
}

server.listen(PORT, '127.0.0.1', () => console.log('mock responses model on', PORT))
