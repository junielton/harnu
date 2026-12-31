// T545 F10: a message from another session reaches a Codex session, through Harnu's own adapter (harnu.mjs)
// against the installed Codex with a real terminal. The notice as a user turn beside what the operator is
// typing, a busy session, an open approval, a connection lost while it is sent, and the question before
// `message_read`. Harnu's queue and its server are played here; their own tests are
// tests/message-session-codex.test.ts. Writes <RESULTS_DIR>/<date>-messages.json.
// Run it with SCENARIOS=messages.mjs ./run.sh.
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import * as L from './lib.mjs'
import { cables, checklist, finish, startHarnu, until } from './harnu.mjs'

const LOG = path.join(L.SPIKE_DIR, 'mock-llm.log')
const BODY = 'THE-BODY-OF-THE-MESSAGE'
const d = await L.makeHome('msg')
const facts = {}
const { checks, check } = checklist()

/** What happens to the next `turn/start` Harnu sends: it goes and its answer is lost, or it never goes. */
let accident
const line = cables()
const openSocket = (sock) => {
  const ws = line.openSocket(sock)
  let deaf = false
  const drop = () => {
    line.cut(sock)
    setTimeout(() => line.mend(sock), 500)
  }
  return {
    ...ws,
    on: (event, fn) => ws.on(event, event === 'message' ? (m) => deaf || fn(m) : fn),
    send(text) {
      const how = text.includes('"turn/start"') ? accident : undefined
      if (how === undefined) return ws.send(text)
      accident = undefined
      deaf = true
      if (how === 'answer lost') ws.send(text)
      setTimeout(drop, 300)
    }
  }
}
const harnu = await startHarnu(d, { openSocket })
const { adapter, bearers, open, states } = harnu

const calls = []
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const own = bearers.sessionOfBearer((req.headers.authorization ?? '').replace(/^Bearer /, ''))
    if (!own) return res.writeHead(401).end()
    if (req.method !== 'POST') return res.writeHead(405).end()
    const m = JSON.parse(body || '{}')
    if (m.id === undefined) return res.writeHead(202).end()
    if (m.method === 'tools/call') calls.push(m.params)
    const result =
      m.method === 'initialize'
        ? {
            protocolVersion: m.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'harnu', version: '0' }
          }
        : m.method === 'tools/list'
          ? {
              // As Harnu lists it: with no hint that it only reads.
              tools: [
                {
                  name: 'message_read',
                  description: 'Read the message another session sent you.',
                  inputSchema: {
                    type: 'object',
                    properties: { messageId: { type: 'string' } },
                    required: ['messageId']
                  }
                }
              ]
            }
          : { content: [{ type: 'text', text: BODY }] }
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/mcp`

let nr = 0
const send = (nativeId, id = `msg-${String(++nr).padStart(8, '0')}`) =>
  adapter
    .deliverMessage(
      { harnuSessionId: `codex:${nativeId}`, nativeId },
      { kind: 'peer', title: 'Rebase done', origin: 'example-web · 3f2a91bc', id },
      BODY
    )
    .then((r) => ({ id, ...r }))
/** How often the message's line started or joined a turn, as Codex keeps the conversation. */
async function turnsWith(id) {
  const files = (await fs.readdir(d.codexHome, { recursive: true })).filter((f) =>
    /rollout-.*\.jsonl$/.test(f)
  )
  const lines = (await Promise.all(files.map((f) => L.readJsonl(path.join(d.codexHome, f))))).flat()
  return lines.filter(
    (l) =>
      l.type === 'response_item' &&
      l.payload?.role === 'user' &&
      JSON.stringify(l.payload).includes(`Read message ${id}`)
  ).length
}
const composer = async () => (await L.tuiScreen('s')).split('\n').findLast((l) => /^\s*›/.test(l))
const idle = () => until('the session to be idle', () => states('row').at(-1) === 'idle')
/** Harnu's queue, played: the message goes at the very moment the session is told to be idle. */
function onNextIdle(go) {
  const push = harnu.events.push
  return new Promise((resolve) => {
    harnu.events.push = function (e) {
      const n = push.call(this, e)
      if (e.type === 'state.changed' && e.state === 'idle') {
        delete harnu.events.push
        resolve(go())
      }
      return n
    }
  })
}

try {
  const { bearer } = bearers.issueSessionBearer({ recipientIn: d.proj })
  const mcp = { name: 'harnu', url, headers: { Authorization: `Bearer ${bearer}` } }
  const s = await open('row', { mcp })
  const id = s.nativeId
  await L.tuiStart('s', d, s.spec.args)
  await L.tuiWait('s', /Ask Codex/, { what: 'the TUI' })
  await L.sleep(1500)

  // ------------------------------------------------------------ idle, the operator is typing
  await L.tuiType('s', 'my unfinished')
  await L.sleep(500)
  const first = await send(id)
  await L.tuiType('s', ' draft')
  await L.tuiWait('s', /\[harnu-message\]/, { what: 'the notice' })
  await L.sleep(1500)
  await idle()
  facts.first = first
  facts.screen = (await L.tuiScreen('s')).split('\n').filter((l) => l.trim())
  check('idle: the notice is delivered', first.outcome === 'delivered', first)
  check(
    'Codex’s terminal shows it as a user turn',
    facts.screen.some((l) => /^\s*› \[harnu-message\]/.test(l)),
    facts.screen
  )
  check('once', (await turnsWith(first.id)) === 1, await turnsWith(first.id))
  facts.composer = await composer()
  check(
    'what the operator typed before and during it is whole, and not sent',
    /my unfinished draft/.test(facts.composer) &&
      !(await L.readJsonl(LOG)).some((x) => /unfinished/.test(x.user ?? '')),
    facts.composer
  )
  await L.tuiKeys('s', 'C-u')
  await L.sleep(300)

  // ------------------------------------------------------------ busy
  await L.tuiSubmit('s', 'SLOW 3000 hello')
  await until('the turn', () => states('row').at(-1) === 'working')
  const early = await send(id)
  check('busy: it waits', early.outcome === 'queued', early)
  await onNextIdle(() => send(id, early.id)).then((r) => (facts.afterTurn = r))
  await L.sleep(2500)
  await idle()
  check('it goes at the next idle', facts.afterTurn.outcome === 'delivered', facts.afterTurn)
  check('and is there once', (await turnsWith(early.id)) === 1, await turnsWith(early.id))

  // ------------------------------------------------------------ an approval is open
  await L.tuiSubmit('s', 'ESC touch escaped.txt')
  await until('the approval', () => states('row').at(-1) === 'needs-input')
  await L.tuiWait('s', /Would you like/, { what: 'the approval in the terminal' })
  const asked = await send(id)
  await L.sleep(1500)
  const there = (f) =>
    fs.access(path.join(d.proj, f)).then(
      () => true,
      () => false
    )
  check('an approval is open: it waits', asked.outcome === 'queued', asked)
  check(
    'the approval stays open, and nothing ran',
    /Would you like/.test(await L.tuiScreen('s')) && !(await there('escaped.txt'))
  )
  const afterAnswer = onNextIdle(() => send(id, asked.id))
  await L.tuiKeys('s', 'Escape')
  facts.afterAnswer = await afterAnswer
  await L.sleep(2500)
  await idle()
  check(
    'once the operator answered it goes, once, and the answer is the operator’s',
    facts.afterAnswer.outcome === 'delivered' &&
      (await turnsWith(asked.id)) === 1 &&
      !(await there('escaped.txt')),
    facts.afterAnswer
  )

  // ------------------------------------------------------------ the connection is lost meanwhile
  accident = 'answer lost'
  const unheard = await send(id)
  await L.sleep(1500)
  await idle()
  check(
    'Codex got it and its answer was lost: delivered, and there once',
    unheard.outcome === 'delivered' && (await turnsWith(unheard.id)) === 1,
    { ...unheard, turns: await turnsWith(unheard.id) }
  )
  accident = 'never sent'
  const lost = await send(id)
  await L.sleep(1500)
  check(
    'Codex never got it: the sender is told, and the message can still be read',
    lost.outcome === 'refused' && lost.keepBody === true && (await turnsWith(lost.id)) === 0,
    { ...lost, turns: await turnsWith(lost.id) }
  )

  // ------------------------------------------------------------ reading it
  const inHome = async () => {
    const files = (await fs.readdir(d.codexHome, { recursive: true, withFileTypes: true })).filter(
      (f) => f.isFile() && /\.jsonl$/.test(f.name)
    )
    const texts = await Promise.all(
      files.map((f) => fs.readFile(path.join(f.parentPath, f.name), 'utf8'))
    )
    return texts.some((t) => t.includes(BODY))
  }
  check('until it is read, no conversation holds the body', !(await inHome()))
  await L.tuiSubmit('s', `CALL mcp__harnu/message_read {"messageId":"${first.id}"}`)
  await L.tuiWait('s', /Allow the harnu MCP server/, { what: 'the question' })
  await L.sleep(1500)
  facts.question = (await L.tuiScreen('s'))
    .split('\n')
    .filter((l) => l.trim())
    .slice(-12)
  check('Codex asks before message_read', calls.length === 0, calls)
  const during = await send(id)
  await L.sleep(1000)
  check(
    'a message meanwhile waits, and does not answer the question',
    during.outcome === 'queued' && calls.length === 0,
    during
  )
  await L.tuiKeys('s', 'Enter')
  await until('the call', () => calls.length === 1)
  await until('the body', inHome)
  check('the operator’s answer lets it read', calls[0].arguments?.messageId === first.id, calls)

  // ------------------------------------------------------------ what a gap hides
  const { sock } = s
  const gap = async (act) => {
    line.cut(sock)
    await L.sleep(300)
    await act()
    line.mend(sock)
    await until('the connection', () => line.connected(sock))
    await L.sleep(2000)
  }
  await idle()
  await L.tuiSubmit(
    's',
    `CALL multi_agent_v1/spawn_agent ${JSON.stringify({ message: 'ESC touch kid.txt' })}`
  )
  await until('the subagent’s request', () => states('row').at(-1) === 'needs-input')
  await L.sleep(1500)
  await gap(() => L.sleep(300))
  facts.subagent = { state: states('row').at(-1), sent: await send(id) }
  check(
    'a subagent’s request from before a gap is open: it waits, and the request is not answered',
    facts.subagent.sent.outcome === 'queued' && !(await there('kid.txt')),
    facts.subagent
  )
  await L.tuiKeys('s', 'Escape')
  await L.sleep(3000)
  const answered = await send(id, facts.subagent.sent.id)
  await L.sleep(2500)
  check(
    'once the operator answered it there, the message goes, once',
    answered.outcome === 'delivered' && (await turnsWith(answered.id)) === 1,
    {
      ...answered,
      turns: await turnsWith(answered.id),
      screen: (await L.tuiScreen('s'))
        .split('\n')
        .filter((l) => l.trim())
        .slice(-14)
    }
  )
  await idle()
  await gap(() => L.tuiSubmit('s', '/new'))
  const left = await send(id)
  await L.sleep(1500)
  check(
    '/new in a gap: nothing goes into the conversation the terminal left',
    left.outcome === 'queued' && (await turnsWith(left.id)) === 0,
    { ...left, turns: await turnsWith(left.id) }
  )

  // ------------------------------------------------------------ the end
  await L.tuiKill('s')
  await adapter.release({ harnuSessionId: 'row' }, 'stop')
  const after = await send(id)
  check('no session runs: it waits', after.outcome === 'queued', after)
} catch (e) {
  check('the run reached its end', false, `${e.message}\n${e.screen ?? ''}`)
}
await harnu.stop()
server.close()
await finish(d, 'messages', checks, facts)
