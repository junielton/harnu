// T545 T122: what Codex does with Harnu's guide and tools after the first request. One model of Codex's
// own catalog per run (MODEL). T: tools found and called on demand. G: where the guide is after a
// compaction, a resume, a fork, in a subagent and after /new. R: ways to read a longer text when it is
// needed (a file, an MCP resource, an MCP tool, a skill), in ask and read-only. P: the file and the resource
// under a permission profile that limits what Codex reads. R and P read every real topic of the guide too. PARTS=T,G narrows it; P needs
// OUTSIDE_DIR, a folder outside /tmp and $TMPDIR. Same setup as
// request-size.mjs; writes <RESULTS_DIR>/<date>-request-ways-<model>.json.
import fs from 'node:fs/promises'
import path from 'node:path'
import * as L from './lib.mjs'
import { checklist, finish, startHarnu, until } from './harnu.mjs'
import { MORE, bodiesOf, catalog, measure, scratch, serve, size } from './request-lib.mjs'

const slug = process.env.MODEL ?? 'gpt-6.1-sol'
const entry = catalog.find((m) => m.slug === slug)
if (!entry) throw new Error(`Codex's catalog has no ${slug}`)
const codeMode = entry.tool_mode === 'code_mode_only'
const { checks, check } = checklist()
const facts = { slug, codeMode }
const d = await L.makeHome('ways', { model: entry })
const harnu = await startHarnu(d, {}, MORE)
const h = harnu.code
const guide = `${h.GUIDE.trim()}\n\n${h.memoryLanguageLine('en')}`
const start = guide.slice(0, 80)

// A text longer than one tool answer may be (10,000 tokens), and one that is not.
const LONG = `LONG-BEGIN ${guide} LONG-END`
const TOPIC = `TOPIC-BEGIN ${guide.slice(0, 20_000)} TOPIC-END`
const skills = path.join(d.root, 'skills')
await fs.mkdir(path.join(skills, 'harnu-guide'), { recursive: true })
await fs.writeFile(
  path.join(skills, 'harnu-guide', 'SKILL.md'),
  `---\nname: harnu-guide\ndescription: How to use Harnu from inside a session.\n---\n\n${TOPIC}\n`
)
const file = path.join(d.root, 'harnu-guide.md')
await fs.writeFile(file, TOPIC)
await fs.writeFile(path.join(d.root, 'harnu-long.md'), LONG)

const topics = h.codexTopics('all')
/** The letters and digits of a text, whatever JSON it went through. */
const letters = (v) => v.replace(/\\+(?:[nrt]|u[0-9a-f]{4})/gi, '').replace(/[^A-Za-z0-9]/g, '')
/** All of a topic came back, from its first letter to its last. */
const whole = (t, says) => letters(says).includes(letters(t.text))
const readTopic = (t, tail = '') =>
  codeMode
    ? `CODE text(await tools.read_mcp_resource({server: 'harnu', uri: 'harnu://guide/${t.name}'}))${tail && ` // ${tail}`}`
    : `CALL read_mcp_resource {"server":"harnu",${tail && ' '}"uri":"harnu://guide/${t.name}"}`

const server = await serve(h, undefined, 'all', (mcp, listed) => {
  const answer = (name) => async () => {
    listed.push({ called: name })
    return { content: [{ type: 'text', text: name === 'guide_long' ? LONG : TOPIC }] }
  }
  const about = { description: 'Reads one topic of the Harnu guide.', inputSchema: {} }
  const annotations = { readOnlyHint: true }
  mcp.registerTool('guide_read', { ...about, annotations }, answer('guide_read'))
  mcp.registerTool('guide_long', { ...about, annotations }, answer('guide_long'))
  mcp.registerTool('guide_plain', about, answer('guide_plain'))
  mcp.registerResource(
    'guide',
    'harnu://guide/topic',
    { description: 'One topic' },
    async (uri) => {
      listed.push({ called: 'resource' })
      return { contents: [{ uri: uri.href, text: TOPIC }] }
    }
  )
})
const mcp = { name: 'harnu', url: server.url, headers: { Authorization: 'Bearer x' } }

/** A session with a connection of its own; `turn` gives the bodies of every request of that turn. */
async function session(row, req = {}, nativeId, { fork } = {}) {
  const full = { model: slug, instructions: guide, mcp, ...req }
  let r
  if (fork) {
    const ask = { harnuSessionId: row, cwd: d.proj, posture: 'ask', ...full, fromNativeId: fork }
    r = await harnu.adapter.fork(ask)
    r.sock = r.spec.args.find((a) => a.startsWith('unix://')).slice(7)
  } else r = await harnu.open(row, full, nativeId)
  const rpc = await L.connect(r.sock)
  const asked = []
  rpc.on('serverRequest', (m) => asked.push(m.method))
  await rpc.request('thread/resume', { threadId: r.nativeId, excludeTurns: true })
  const turn = async (prompt) => {
    const n = harnu.ends(row).length
    asked.length = 0
    const input = [{ type: 'text', text: prompt }]
    await rpc.request('turn/start', { threadId: r.nativeId, input })
    const over = () => harnu.ends(row).length > n || (asked.length > 0 && 'asked')
    await until(`the turn ${prompt.slice(0, 60)}`, over, 40_000)
    return bodiesOf(prompt.slice(0, 200))
  }
  const end = async () => {
    rpc.close()
    await harnu.adapter.release({ harnuSessionId: row, nativeId: r.nativeId }, 'park')
  }
  return { ...r, rpc, asked, turn, end }
}
/** What came back from the last tool, as the model gets it, and the size of its item. */
const answerOf = (bodies) => {
  const it = bodies.at(-1)?.input.findLast((i) => /_output$/.test(i.type || ''))
  return { chars: size(it), says: JSON.stringify(it ?? null) }
}
const step = async (name, fn) => {
  try {
    await fn()
  } catch (e) {
    check(`${name}: ran to its end`, false, e.stack)
  }
}
const quick = (t) => t.replace(/\s+/g, ' ').slice(0, 300)

// ---------------------------------------------------------------- T: tools on demand
const tools = () =>
  step('T', async () => {
    const s = await session('tools')
    facts.search = {}
    const words = [
      'get fleet sessions across folders',
      'memory read project memory',
      'create a worktree',
      'browser screenshot',
      'mission log note',
      'open a markdown file in the viewer'
    ]
    const want = [
      'get_fleet',
      'memory_read',
      'create_worktree',
      'browser_screenshot',
      'mission_log',
      'open_file'
    ]
    for (const [i, w] of words.entries()) {
      const script = codeMode
        ? `CODE text(await tools.tool_search({query: ${JSON.stringify(w)}}).catch(e => String(e))) // ${i}`
        : `SEARCH ${w}`
      const a = answerOf(await s.turn(script))
      const names = [
        ...new Set(a.says.match(/"name":"(?:mcp__harnu__)?\w+"|mcp__harnu__\w+/g) || [])
      ]
      facts.search[w] = {
        chars: a.chars,
        found: a.says.includes(want[i]),
        names: names.slice(0, 12),
        says: quick(a.says)
      }
    }
    if (codeMode) {
      const by = `ALL_TOOLS.filter(t => t.name.startsWith('mcp__harnu'))`
      const names = answerOf(await s.turn(`CODE text(${by}.map(t => t.name).join(' '))`))
      const one = answerOf(await s.turn(`CODE text(${by}.filter(t => /get_fleet$/.test(t.name)))`))
      const all = answerOf(await s.turn(`CODE text(${by})`))
      facts.allTools = {
        names: names.chars,
        one: one.chars,
        oneSays: quick(one.says),
        all: all.chars
      }
      check(
        'T: ALL_TOOLS lists every Harnu tool',
        (names.says.match(/mcp__harnu__/g) || []).length >= h.MCP_TOOLS.length
      )
    } else {
      const found = Object.values(facts.search).filter((f) => f.found).length
      check('T: tool_search finds the tool that was meant', found === words.length, facts.search)
      // The first text says that a verb is found by its name.
      const lost = []
      for (const { op } of h.MCP_TOOLS)
        if (
          !new RegExp(`"name":"(?:mcp__harnu__)?${op}"`).test(
            JSON.stringify((await s.turn(`SEARCH ${op}`)).at(-1).input.at(-1))
          )
        )
          lost.push(op)
      check('T: and every Harnu tool by its name', lost.length === 0, lost)
    }
    const reads = () => server.calls.filter((c) => c.called === 'guide_read').length
    const before = reads()
    const call = codeMode
      ? `CODE text(await tools.mcp__harnu__guide_read({}))`
      : `CALL mcp__harnu/guide_read {}`
    const last = await s.turn(call)
    facts.called = { answer: answerOf(last).chars, next: size(last.at(-1)) }
    check(
      'T: a deferred tool runs when it is called',
      reads() === before + 1,
      quick(answerOf(last).says)
    )
    await s.end()
    const t = await session('never')
    const c = codeMode
      ? `CODE text(await tools.mcp__harnu__guide_read({})) // at once`
      : `CALL mcp__harnu/guide_read {"a":1}`
    const n = reads()
    const at = answerOf(await t.turn(c))
    facts.withoutSearch = { ran: reads() > n, says: quick(at.says) }
    await t.end()
    for (const [name, more] of Object.entries({
      enabled_tools: { enabled_tools: ['get_fleet', 'memory_read'] },
      omit_deferred: { omit_tools_from: ['deferred'] },
      omit_code: { omit_tools_from: ['code_mode'] }
    })) {
      facts.limits ??= {}
      await step(`T ${name}`, async () => {
        const rpc = await L.connect(shared.sock)
        const config = { 'mcp_servers.harnu': { url: server.url, ...more } }
        const r = await rpc.request('thread/start', { cwd: d.proj, model: slug, config })
        const prompt = `limits ${name}`
        await rpc.request('turn/start', {
          threadId: r.thread.id,
          input: [{ type: 'text', text: prompt }]
        })
        const [b] = await until('the request', async () => {
          const all = await bodiesOf(prompt)
          return all.length > 0 && all
        })
        const all = JSON.stringify(b)
        facts.limits[name] = {
          total: all.length,
          direct: measure(b).byTool,
          mentions: (all.match(/mcp__harnu/g) || []).length
        }
        rpc.close()
      })
    }
  })

// ---------------------------------------------------------------- G: where the guide is
const times = (b) => (b ? measure(b, start) : null)
const brief = (m) => m && { total: m.total, guideTimes: m.guideTimes, items: m.items.length }
const lifecycle = () =>
  step('G', async () => {
    const s = await session('life')
    facts.guide = {}
    const g = facts.guide
    const [one] = await s.turn('life one')
    const [two] = await s.turn('life two')
    g.first = brief(times(one))
    g.second = brief(times(two))
    // What a cache can reuse: the second request begins with the whole first one.
    const same = one.input.findIndex((it, i) => JSON.stringify(it) !== JSON.stringify(two.input[i]))
    g.prefix = {
      sameTools: JSON.stringify(one.tools) === JSON.stringify(two.tools),
      itemsKept: same === -1 ? one.input.length : same,
      of: one.input.length,
      sameKey: one.prompt_cache_key === two.prompt_cache_key
    }
    check(
      'G: the next request begins with all of the one before',
      g.prefix.sameTools && same === -1,
      g.prefix
    )
    if (codeMode) {
      const spawn = { task_name: 'child', fork_turns: 'none', message: 'child alone' }
      await s.turn(`CALL collaboration/spawn_agent ${JSON.stringify(spawn)}`)
      const kid = await until('the child', async () => (await bodiesOf('child alone'))[0])
      g.subagentAlone = brief(times(kid))
      const all = { task_name: 'heir', fork_turns: 'all', message: 'child with all' }
      await s.turn(`CALL collaboration/spawn_agent ${JSON.stringify(all)}`)
      g.subagentAll = brief(
        times(await until('the heir', async () => (await bodiesOf('child with all'))[0]))
      )
    } else {
      await s.turn(`CALL multi_agent_v1/spawn_agent ${JSON.stringify({ message: 'child alone' })}`)
      g.subagentAlone = brief(
        times(await until('the child', async () => (await bodiesOf('child alone'))[0]))
      )
    }
    await L.sleep(1000)
    const done = new Promise((r) =>
      s.rpc.on('notification', (m) => m.method === 'turn/completed' && r())
    )
    await s.rpc.request('thread/compact/start', { threadId: s.nativeId })
    await Promise.race([done, L.sleep(20_000)])
    await L.sleep(1000)
    g.afterCompaction = brief(times((await s.turn('life three'))[0]))
    const id = s.nativeId
    await s.end()
    const again = await session('again', {}, id)
    g.resumed = brief(times((await again.turn('life four'))[0]))
    await again.end()
    const copy = await session('copy', {}, undefined, { fork: id })
    g.forked = brief(times((await copy.turn('life five'))[0]))
    await copy.end()
    // Opened again with another text: does the thread keep the one it began with?
    const other = await session('other', { instructions: 'a guide of another day' }, id)
    const [b] = await other.turn('life six')
    g.resumedWithOther = {
      ...brief(times(b)),
      other: JSON.stringify(b).includes('a guide of another day')
    }
    await other.end()
    await L.tuiStart('newer', d, shared.spec.args)
    await L.tuiWait('newer', /Ask Codex/, { what: 'the TUI' })
    await L.sleep(1500)
    await L.tuiSubmit('newer', '/new')
    await L.sleep(3000)
    await L.tuiSubmit('newer', 'after new')
    const [n] = await until('the turn after /new', async () => {
      const all = await bodiesOf('after new')
      return all.length > 0 && all
    })
    g.afterNew = { ...brief(times(n)), harnu: JSON.stringify(n).includes('mcp__harnu') }
    await L.tuiKill('newer')
    for (const k of ['afterCompaction', 'resumed', 'forked'])
      check(`G: ${k}, the guide is there once`, g[k].guideTimes === 1, g[k])
  })

// ---------------------------------------------------------------- R: the rest when it is needed
const reading = (posture) =>
  step(`R ${posture}`, async () => {
    const s = await session(`read-${posture}`, { posture, instructions: 'a short guide' })
    const ways = {
      file: codeMode
        ? `CODE text((await tools.exec_command({cmd: ${JSON.stringify(`cat '${file}'`)}})).output)`
        : `SHELL cat '${file}'`,
      resource: codeMode
        ? `CODE text(await tools.read_mcp_resource({server: 'harnu', uri: 'harnu://guide/topic'}))`
        : `CALL read_mcp_resource {"server":"harnu","uri":"harnu://guide/topic"}`,
      tool: codeMode
        ? `CODE text(await tools.mcp__harnu__guide_read({}))`
        : `CALL mcp__harnu/guide_read {}`,
      longTool: codeMode
        ? `CODE text(await tools.mcp__harnu__guide_long({}))`
        : `CALL mcp__harnu/guide_long {}`,
      longFile: codeMode
        ? `CODE text((await tools.exec_command({cmd: ${JSON.stringify(`cat '${d.root}/harnu-long.md'`)}})).output)`
        : `SHELL cat '${d.root}/harnu-long.md'`,
      plainTool: codeMode
        ? `CODE text(await tools.mcp__harnu__guide_plain({}))`
        : `CALL mcp__harnu/guide_plain {}`
    }
    // First: the tool without a hint, below, leaves its turn waiting for an answer.
    const topicsRead = {}
    for (const t of topics) {
      const a = answerOf(await s.turn(readTopic(t)))
      topicsRead[t.name] = { chars: a.chars, whole: whole(t, a.says), asked: [...s.asked] }
    }
    facts[`topics ${posture}`] = topicsRead
    check(
      `R ${posture}: each topic of the guide is read whole, with no question`,
      Object.values(topicsRead).every((t) => t.whole && !t.asked.length),
      topicsRead
    )
    facts[`read ${posture}`] = {}
    for (const [name, script] of Object.entries(ways)) {
      const a = answerOf(await s.turn(script))
      facts[`read ${posture}`][name] = {
        asked: [...s.asked],
        chars: a.chars,
        begins: /(LONG|TOPIC)-BEGIN/.test(a.says),
        ends: /(LONG|TOPIC)-END/.test(a.says)
      }
    }
    const r = facts[`read ${posture}`]
    for (const k of ['file', 'resource', 'tool'])
      check(
        `R ${posture}: ${k} is read whole, with no question`,
        r[k].begins && r[k].ends && !r[k].asked.length,
        r[k]
      )
    await s.end()
    // A skill from a folder Harnu names to this session's own server.
    const k = await session(`skill-${posture}`, { posture, instructions: 'a short guide' })
    await k.rpc.request('skills/extraRoots/set', { extraRoots: [skills] })
    const [b] = await k.turn(`skill ${posture}`)
    const line = /- harnu-guide[^\\]{0,160}/.exec(JSON.stringify(b))?.[0]
    const rpc = await L.connect(k.sock)
    const t = await rpc.request('thread/start', { cwd: d.proj, model: slug })
    await rpc.request('turn/start', {
      threadId: t.thread.id,
      input: [{ type: 'text', text: `skill later ${posture}` }]
    })
    const [later] = await until('the later thread', async () => {
      const all = await bodiesOf(`skill later ${posture}`)
      return all.length > 0 && all
    })
    facts[`skill ${posture}`] = {
      inThread: line ?? null,
      inLaterThread: /- harnu-guide[^\\]{0,160}/.exec(JSON.stringify(later))?.[0] ?? null
    }
    rpc.close()
    await k.end()
  })

// ---------------------------------------------------------------- P: a profile that limits what Codex reads
const limited = () =>
  step('P', async () => {
    // Codex's own minimum lets a command read /tmp, so the file is in OUTSIDE_DIR.
    const away = await fs.mkdtemp(path.join(process.env.OUTSIDE_DIR, 'harnu-guide-'))
    const hidden = path.join(away, 'topic.md')
    await fs.writeFile(hidden, TOPIC)
    const home = await L.makeHome('limited', { model: entry })
    const toml = path.join(home.codexHome, 'config.toml')
    const was = (await fs.readFile(toml, 'utf8')).replace(
      /^(approval_policy|sandbox_mode) = .*$/gm,
      ''
    )
    await fs.writeFile(
      toml,
      `default_permissions = "tight"\napproval_policy = "never"\n${was}\n[permissions.tight.filesystem]\n":minimal" = "read"\n":project_roots" = "write"\n`
    )
    const s = await L.startServer(home, 'p.sock')
    const config = { 'mcp_servers.harnu': { url: server.url } }
    const r = await s.client.request('thread/start', { cwd: home.proj, model: slug, config })
    const ask = async (script) => {
      const over = new Promise((done) =>
        s.client.on('notification', (m) => m.method === 'turn/completed' && done())
      )
      await s.client.request('turn/start', {
        threadId: r.thread.id,
        input: [{ type: 'text', text: script }]
      })
      await Promise.race([over, L.sleep(20_000)])
      return answerOf(await bodiesOf(script.slice(0, 200))).says
    }
    const cat = (f) =>
      codeMode
        ? `CODE text((await tools.exec_command({cmd: ${JSON.stringify(`cat '${f}'`)}})).output) // limited`
        : `SHELL cat '${f}' # limited`
    const own = await ask(cat(path.join(home.proj, 'notes.txt')))
    const outside = await ask(cat(hidden))
    await fs.rm(away, { recursive: true })
    const resource = await ask(
      codeMode
        ? `CODE text(await tools.read_mcp_resource({server: 'harnu', uri: 'harnu://guide/topic'})) // limited`
        : `CALL read_mcp_resource {"server":"harnu", "uri":"harnu://guide/topic"}`
    )
    const cut = []
    for (const t of topics) if (!whole(t, await ask(readTopic(t, 'limited')))) cut.push(t.name)
    check('P: and each topic of the guide whole', cut.length === 0, cut)
    facts.limited = {
      own: quick(own),
      outside: quick(outside.replaceAll(away, '$OUTSIDE')),
      resource: resource.length
    }
    check('P: a limited profile reads its project', own.includes('hello'), quick(own))
    check(
      'P: and not a file of Harnu outside it',
      !outside.includes('TOPIC-END'),
      quick(outside.replaceAll(away, '$OUTSIDE'))
    )
    check(
      'P: but it reads the same text as an MCP resource',
      resource.includes('TOPIC-END'),
      quick(resource)
    )
  })

const shared = await session('shared')
await shared.turn('shared one')
const parts = {
  T: tools,
  G: lifecycle,
  R: () => Promise.all([reading('ask'), reading('read-only')]),
  P: limited
}
const wanted = process.env.PARTS?.split(',') ?? Object.keys(parts)
await Promise.all(wanted.map((p) => parts[p]()))
console.log(JSON.stringify(facts, null, 1))
await shared.end().catch(() => {})
await harnu.stop()
server.close()
await finish(scratch, `request-ways-${slug}`, checks, facts, [[d.root, '$SPIKE']])
