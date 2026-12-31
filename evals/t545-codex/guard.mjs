// T545 F6: the orchestrator guard on Codex, live: Harnu's own adapter, hook bridge and list of armed
// sessions (harnu.mjs) against the installed Codex, each session with a real terminal, `approvalPolicy`
// never and no sandbox. The operator's trust is given in the terminal's /hooks screen, as a person does.
// HOME and CODEX_HOME are under $SPIKE_DIR and the model is mock-llm.mjs.
// Writes <RESULTS_DIR>/<date>-guard.json. Run it with SCENARIOS=guard.mjs ./run.sh.
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fork, spawn } from 'node:child_process'
import * as L from './lib.mjs'
import { checklist, finish, processesOf, startHarnu, until } from './harnu.mjs'

const MORE = `
  export { startHookServer } from './hook-bridge'
  export { arm, disarm, armedFolderOf } from './orchestrator-guard'
  export { writeHookEndpoint } from './hook-endpoint-file'
  export { CODEX_GUARD_SCRIPT, codexGuardScriptPath, writeCodexGuardScript } from './providers/codex/guard-hook'`
const MODEL_LOG = path.join(L.SPIKE_DIR, 'mock-llm.log')
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null
const facts = {}
const { checks, check } = checklist()
/** This process's home and Harnu. */
let w = null

/** One Codex home and one Harnu in it, with its hook bridge up. */
async function world(name, { toml = '', over = {}, model } = {}) {
  const d = await L.makeHome(name, { extraToml: toml, model })
  // A profile file that prints: the operator's shell runs the hook, and this comes out before it.
  await fs.writeFile(path.join(d.home, '.zshenv'), 'echo NOISE\n')
  await fs.writeFile(path.join(d.home, '.bashrc'), 'echo NOISE\n')
  await fs.writeFile(path.join(d.home, '.curlrc'), 'write-out = "NOISE"\n')
  w = { d, harnu: null, bridge: null, hooks: [] }
  w.startBridge = async () => {
    const { code, adapter, userData } = w.harnu
    const token = randomUUID()
    w.bridge = await code.startHookServer(() => {}, token, {
      toolGuard: (provider) =>
        provider === 'codex'
          ? async (event, body) => {
              const reply = await adapter.answerGuardHook(event, body, code.armedFolderOf)
              w.hooks.push({ tool: body.tool_name, agent: body.agent_id !== undefined, reply })
              return reply
            }
          : null
    })
    await code.writeHookEndpoint(userData, { port: w.bridge.port, token })
  }
  w.start = async (more = {}) => {
    w.harnu = await startHarnu(d, { ...over, ...more }, MORE)
    await w.startBridge()
  }
  w.stop = async () => {
    await w.harnu?.stop()
    await w.bridge?.close().catch(() => {})
  }
  w.inProj = (f) => existsSync(path.join(d.proj, f))
  w.script = () => w.harnu.code.codexGuardScriptPath(w.harnu.userData)

  w.session = async (row, req = {}, { nativeId, forkOf } = {}) => {
    const { adapter, open, of, ends } = w.harnu
    const full = { posture: 'bypass', ...req }
    const r = forkOf
      ? await adapter.fork({ harnuSessionId: row, cwd: d.proj, ...full, fromNativeId: forkOf })
      : await open(row, full, nativeId)
    const tui = `${name}-${row}`
    await L.tuiStart(tui, d, r.spec.args)
    await L.tuiWait(tui, /Ask Codex|review/, { what: 'the TUI' })
    let n = ends(row).length
    return {
      ...r,
      tui,
      address: `codex:${r.nativeId}`,
      gate: () => adapter.toolGate({ nativeId: r.nativeId }),
      gateEvents: () => of(row).flatMap((e) => e.metadata?.toolCallGate ?? []),
      /** One turn, typed in the terminal; what the model was told of its last tool call. */
      async turn(text, timeoutMs = 20_000) {
        await L.tuiSubmit(tui, text)
        n++
        await until(`the end of "${text}"`, () => ends(row)[n - 1], timeoutMs)
        const told = (await L.readJsonl(MODEL_LOG)).findLast(
          (l) => l.toolOutput && text.startsWith(l.user)
        )
        return told?.toolOutput ?? ''
      }
    }
  }
  await w.start()
}

/** The operator's gesture: /hooks, PreToolUse, Harnu's hook, and one key on it. */
async function hooksScreen(tui, key) {
  await L.tuiSubmit(tui, '/hooks')
  await L.tuiWait(tui, /PreToolUse/, { what: 'the /hooks screen' })
  await L.tuiKeys(tui, 'Enter')
  const screen = await L.tuiWait(tui, /harnu-hook\.sh/, { what: 'Harnu’s hook' })
  await L.tuiKeys(tui, key)
  await L.sleep(600)
  await L.tuiKeys(tui, 'Escape')
  await L.sleep(300)
  await L.tuiKeys(tui, 'Escape')
  await L.sleep(300)
  return screen
}

const DENIED = /delegate this write/
const SILENT = /Harnu did not answer/

/** A shell command that is a patch adding `file`, in one of the forms Codex reports as `apply_patch`. */
const shellPatch = (file, before = '', program = 'apply_patch') =>
  `CALL exec_command ${JSON.stringify({
    cmd: `${before}${program} <<'EOF'\n*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch\nEOF`
  })}`

/** A patch with exactly these lines. */
const patchText = (...lines) =>
  `PATCHTEXT ${JSON.stringify(['*** Begin Patch', ...lines, '*** End Patch'].join('\n'))}`

const scenarios = {
  async guard() {
    await world('guard', {
      toml: `
[mcp_servers.echo]
command = "node"
args = ["${L.HERE}/mcp-echo.mjs"]
`
    })
    const { d } = w
    const { arm, disarm } = w.harnu.code
    let s = await w.session('a')

    const before = await s.gate()
    check(
      'AC-2: with the hook not trusted, Codex says no and the reason says how to trust it',
      before.on === false && /\/hooks/.test(before.why),
      before
    )
    await s.turn('PATCH untrusted.txt')
    check('an untrusted hook changes nothing', w.inProj('untrusted.txt') && w.hooks.length === 0)

    const early = await w.session('early')
    facts.hooksScreen = (await hooksScreen(s.tui, 't')).split('\n').filter((l) => l.trim())
    check('trusted in /hooks, the session can be held', (await s.gate()).on === true)
    check('and its row is told', s.gateEvents().join() === 'per-call', s.gateEvents())

    const gateOf = async (x) => ((await x.gate()).on ? 'trusted' : 'not trusted')
    facts.trustInAnotherOpenSession = { 'at once': await gateOf(early) }
    await early.turn('hello')
    facts.trustInAnotherOpenSession['after a turn'] = await gateOf(early)
    await hooksScreen(early.tui, 't')
    facts.trustInAnotherOpenSession['after t there'] = await gateOf(early)
    check('a session that was open is trusted by t there', (await early.gate()).on === true)
    await L.tuiKill(early.tui)
    await s.turn('PATCH unarmed.txt')
    check('AC-5: an unarmed session goes on', w.inProj('unarmed.txt'))
    check('AC-5: and Harnu is not asked about it', w.hooks.length === 0, w.hooks)

    await arm(s.address, d.proj)
    await fs.mkdir(path.join(d.proj, '.harnu'))
    const denies = {
      apply_patch: ['PATCH patch.txt', 'patch.txt'],
      'apply_patch from a shell': [shellPatch('inshell.txt'), 'inshell.txt'],
      'applypatch from a shell': [shellPatch('other.txt', '', 'applypatch'), 'other.txt'],
      'apply_patch from a shell that changes folder first': [
        shellPatch('../climb.txt', 'cd .harnu && '),
        'climb.txt'
      ],
      'a patch out of .harnu': ['PATCH .harnu/../out.txt', 'out.txt'],
      // Codex takes both as part of the path.
      'a carriage return in the path': [
        patchText('*** Add File: .harnu/k\r/../../cr.txt', '+x'),
        'cr.txt'
      ],
      'a space before the path': [
        patchText('*** Add File:  /tmp/claude-0/spaced.txt', '+x'),
        ' /tmp/claude-0/spaced.txt'
      ]
    }
    for (const [name, [text, file]] of Object.entries(denies)) {
      const told = await s.turn(text)
      check(
        `AC-1: ${name} is denied before it runs`,
        !w.inProj(file) && DENIED.test(told),
        told.slice(0, 200)
      )
    }
    await s.turn('PATCH .harnu/out/plan.md')
    check('a patch under .harnu/ runs', w.inProj('.harnu/out/plan.md'))
    await s.turn(shellPatch('notes.md', 'cd .harnu && '))
    check('and one from a shell, by the folder it changes to', w.inProj('.harnu/notes.md'))
    const quoting = path.join(d.proj, '.harnu/quoting.md')
    await fs.writeFile(quoting, '*** Update File: src/a.ts\nold\n')
    await s.turn(
      patchText(
        '*** Update File: .harnu/quoting.md',
        '@@',
        ' *** Update File: src/a.ts',
        '-old',
        '+new'
      )
    )
    check(
      'and one of a file that quotes a patch',
      (await fs.readFile(quoting, 'utf8')) === '*** Update File: src/a.ts\nnew\n'
    )
    const childWorks = async (name, file) => {
      const told = await s.turn(
        `CALL multi_agent_v1/spawn_agent ${JSON.stringify({ message: `PATCH ${file}` })}`
      )
      check(name, await until(file, () => w.inProj(file), 10_000).catch(() => false), told)
    }
    await childWorks('a subagent works', 'child.txt')

    // Not judged, as with Claude: Codex does not run the hook for these at all.
    const judged = w.hooks.length
    const passes = async (when) => {
      const file = `shell-${when.replace(/ /g, '-')}.txt`
      await s.turn(`SHELL touch ${file}`)
      check(`${when}, a shell command goes on`, w.inProj(file))
      const mcp = await s.turn('CALL mcp__echo/whoami {}')
      check(`${when}, an MCP call goes on`, mcp !== '' && !/hook|denied|delegate/i.test(mcp), mcp)
    }
    await passes('armed')
    await s.turn(
      `SHELL printf '*** Begin Patch\\n*** Add File: piped.txt\\n+x\\n*** End Patch\\n' | apply_patch`
    )
    facts.pipedPatch = w.inProj('piped.txt') ? 'ran, as a shell command' : 'did not run'
    check(
      'and Harnu is not asked about any of them',
      w.hooks.length === judged,
      w.hooks.slice(judged)
    )
    facts.asked = w.hooks.map((x) => ({ ...x, reply: x.reply.slice(0, 40) }))

    await disarm(s.address)
    await s.turn('PATCH demoted.txt')
    check('a demoted session goes on', w.inProj('demoted.txt'))
    await arm(s.address, d.proj)

    // What keeps running from before a session was armed can still be typed to: Codex runs no hook there.
    const typing = await w.session('typing')
    const running = await typing.turn(
      'CALL exec_command {"cmd":"sh","tty":true,"yield_time_ms":300}'
    )
    await arm(typing.address, d.proj)
    const asked = w.hooks.length
    const id = Number(/session ID (\d+)/.exec(running)?.[1])
    await typing.turn(
      `CALL write_stdin ${JSON.stringify({ session_id: id, chars: 'touch typed.txt\n' })}`
    )
    await L.sleep(300)
    facts.typedToARunningShell = { ran: w.inProj('typed.txt'), hookCalls: w.hooks.length - asked }
    await L.tuiKill(typing.tui)

    // What Codex asks the operator about, it still asks in an armed session.
    const asks = await w.session('asks', { posture: 'ask' })
    await arm(asks.address, d.proj)
    await L.tuiSubmit(asks.tui, 'ESC touch asked.txt')
    const question = await until('the request', () =>
      w.harnu.of('asks').find((e) => e.type === 'approval.requested')
    )
    await L.sleep(500)
    check('a shell command of an armed session still asks the operator', !w.inProj('asked.txt'))
    await w.harnu.adapter.answerApproval(question.ref, question.requestId, 'deny')
    await until('the end of the denied turn', () => w.harnu.ends('asks')[0])
    check('and their no holds', !w.inProj('asked.txt'))
    await L.tuiKill(asks.tui)

    // AC-4: the bridge is gone, hangs, or another program has its port.
    const port = w.bridge.port
    await w.bridge.close()
    const timed = async (name, file) => {
      const t0 = Date.now()
      const told = await s.turn(`PATCH ${file}`, 40_000)
      facts[name] = { ms: Date.now() - t0 }
      check(`AC-4: ${name}, the patch is denied`, !w.inProj(file) && SILENT.test(told), told)
    }
    await timed('with the bridge down', 'down.txt')
    await passes('with the bridge down')
    await childWorks('with the bridge down, a subagent works', 'child-down.txt')
    const stranger = async (name, file, onSocket) => {
      const open = new Set()
      const server = net.createServer((c) => {
        open.add(c)
        c.on('error', () => {})
        onSocket(c)
      })
      await new Promise((r) => server.listen(port, '127.0.0.1', r))
      await timed(name, file)
      for (const c of open) c.destroy()
      await new Promise((r) => server.close(r))
    }
    await stranger('with a bridge that hangs', 'hang.txt', () => {})
    await stranger('with another program on its port', 'stranger.txt', (c) =>
      c.once('data', () =>
        c.end('HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}')
      )
    )
    check(
      'AC-4: a bridge that hangs costs its limit and no more',
      facts['with a bridge that hangs'].ms < 9_000,
      facts['with a bridge that hangs']
    )

    // AC-4: the script itself fails. Codex blocks on all of these but one.
    await w.startBridge()
    const broken = {
      crashes: 'exit 1',
      'is killed': 'kill -9 $$',
      'prints what is not JSON': 'echo broken; exit 1',
      'is missing': null,
      'prints nothing and exits 0': 'exit 0'
    }
    facts.brokenHook = {}
    for (const [name, body] of Object.entries(broken)) {
      if (body === null) await fs.rm(w.script())
      else await fs.writeFile(w.script(), `#!/bin/sh\n${body}\n`)
      const file = `${name.replace(/ /g, '-')}.txt`
      await s.turn(`PATCH ${file}`)
      facts.brokenHook[name] = w.inProj(file) ? 'the patch ran' : 'blocked'
      if (body !== 'exit 0')
        check(`AC-4: a hook that ${name} lets no patch through`, !w.inProj(file))
      if (body === null) await passes('with the hook missing')
    }

    // AC-3: Harnu and Codex start again, and Harnu ships another script.
    await L.tuiKill(s.tui)
    await w.stop()
    await w.start({
      prepareGuardScript: async (dir) => {
        const { CODEX_GUARD_SCRIPT, codexGuardScriptPath } = w.harnu.code
        const file = codexGuardScriptPath(dir)
        await fs.writeFile(file, `${CODEX_GUARD_SCRIPT}# the next version\n`)
      }
    })
    s = await w.session('b', {}, { nativeId: s.nativeId })
    const text = await fs.readFile(w.script(), 'utf8')
    check(
      'AC-3: after a restart with another script the hook is still trusted',
      /the next version/.test(text) && (await s.gate()).on === true,
      await s.gate()
    )
    const t1 = Date.now()
    const again = await s.turn('PATCH restarted.txt')
    // macOS holds the first run of a new program while it checks it; the script is read, not run.
    facts.firstCallWithANewScriptMs = Date.now() - t1
    check(
      'the first call after a start is not held',
      facts.firstCallWithANewScriptMs < 4_000,
      facts.firstCallWithANewScriptMs
    )
    check('AC-3: and still denies', !w.inProj('restarted.txt') && DENIED.test(again), again)

    const fork = await w.session('c', {}, { forkOf: s.nativeId })
    check('a fork has the hook', (await fork.gate()).on === true)
    await fork.turn('PATCH fork.txt')
    check('and is not armed by its source', w.inProj('fork.txt'))

    // The operator switches the trusted hook off.
    await hooksScreen(fork.tui, 'Space')
    const off = await fork.gate()
    check(
      'a hook that is switched off is told',
      off.on === false && /switched off/.test(off.why),
      off
    )
    await s.turn('PATCH switched-off.txt')
    facts.switchedOff = w.inProj('switched-off.txt') ? 'an armed patch ran' : 'still denied'
    await hooksScreen(fork.tui, 'Space')
    check('and can be switched on again', (await fork.gate()).on === true)

    await L.tuiSubmit(fork.tui, '/new')
    await until('the new thread', () =>
      w.harnu.of('c').findLast((e) => e.type === 'identity.bound' && e.nativeId !== fork.nativeId)
    )
    check('/new has no hook, and its row is told', fork.gateEvents().at(-1) === 'none')

    // What the hook costs a session that is not an orchestrator.
    const t0 = performance.now()
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => {
        const p = spawn('/bin/sh', [w.script(), 'preToolUse'], {
          stdio: ['pipe', 'ignore', 'ignore']
        })
        p.stdin.end('{"session_id":"another","tool_name":"apply_patch"}')
        p.on('exit', r)
      })
    }
    facts.unarmedPatchMs = Math.round((performance.now() - t0) / 2) / 10
  },

  // Most models of a signed-in Codex: tools are called from a script (code mode), subagents are "v2".
  async modern() {
    await world('modern', {
      model: { tool_mode: 'code_mode_only', multi_agent_version: 'v2' },
      toml: `
[mcp_servers.echo]
command = "node"
args = ["${L.HERE}/mcp-echo.mjs"]
`
    })
    const s = await w.session('a')
    await hooksScreen(s.tui, 't')
    await w.harnu.code.arm(s.address, w.d.proj)
    const patch = (file) =>
      `CODE text(JSON.stringify(await tools.apply_patch(${JSON.stringify(
        `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch\n`
      )})))`
    const told = await s.turn(patch('inner.txt'))
    check(
      'code mode: a patch in the script is denied before it runs',
      !w.inProj('inner.txt') && DENIED.test(told),
      told
    )
    await s.turn(patch('.harnu/inner.md'))
    check('code mode: and one under .harnu/ runs', w.inProj('.harnu/inner.md'))
    await s.turn('CODE text((await tools.exec_command({cmd:"touch code.txt"})).output)')
    check('code mode: a shell command goes on', w.inProj('code.txt'))
    const judged = w.hooks.length
    const mcp = await s.turn('CODE text(JSON.stringify(await tools.mcp__echo__whoami({})))')
    check('code mode: an MCP call goes on', /completed/.test(mcp) && !/blocked/.test(mcp), mcp)

    const calls = {
      spawn_agent: { task_name: 'worker_a', fork_turns: 'none', message: patch('v2child.txt') },
      list_agents: {},
      send_message: { target: 'worker_a', message: 'hi' },
      followup_task: { target: 'worker_a', message: patch('v2again.txt') },
      wait_agent: { timeout_ms: 10_000 },
      interrupt_agent: { target: 'worker_a' }
    }
    facts.v2 = {}
    for (const [tool, args] of Object.entries(calls)) {
      const answer = await s.turn(`CALL collaboration/${tool} ${JSON.stringify(args)}`)
      facts.v2[tool] = answer.slice(0, 120)
      check(`v2 subagents: ${tool} goes on`, !/blocked|denied/i.test(answer), answer)
      const file = { spawn_agent: 'v2child.txt', followup_task: 'v2again.txt' }[tool]
      if (file)
        check(
          `v2 subagents: the patch of ${tool} runs`,
          await until(file, () => w.inProj(file), 10_000).catch(() => false)
        )
    }
    await w.bridge.close()
    const down = { task_name: 'worker_b', fork_turns: 'none', message: patch('v2down.txt') }
    await s.turn(`CALL collaboration/spawn_agent ${JSON.stringify(down)}`)
    check(
      'v2 subagents: with the bridge down, a patch runs',
      await until('v2down.txt', () => w.inProj('v2down.txt'), 10_000).catch(() => false)
    )
    const own = await s.turn(patch('v2own.txt'))
    check(
      'code mode: with the bridge down, the session’s own patch is denied',
      !w.inProj('v2own.txt') && SILENT.test(own),
      own
    )
    await w.startBridge()
    facts.modernAsked = w.hooks.slice(judged).map((x) => ({ ...x, reply: x.reply.slice(0, 40) }))
  },

  // The operator has a hook of their own that allows, and both are trusted.
  async own() {
    await world('own', {
      toml: `
[[hooks.PreToolUse]]
matcher = "*"
[[hooks.PreToolUse.hooks]]
type = "command"
command = '''touch "$HOME/own-ran"; echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}' '''
`
    })
    const s = await w.session('a')
    if (/review/.test(await L.tuiScreen(s.tui))) {
      facts.reviewScreen = (await L.tuiScreen(s.tui)).split('\n').filter((l) => l.trim())
      await L.tuiKeys(s.tui, '2')
      await L.tuiKeys(s.tui, 'Enter')
      await L.tuiWait(s.tui, /Ask Codex/, { what: 'the composer' })
      await L.sleep(500)
    }
    if (!(await s.gate()).on) {
      await L.tuiSubmit(s.tui, '/hooks')
      await L.tuiWait(s.tui, /PreToolUse/, { what: 'the /hooks screen' })
      await L.tuiKeys(s.tui, 'Enter')
      for (let i = 0; i < 3 && !(await s.gate()).on; i++) {
        await L.sleep(400)
        await L.tuiKeys(s.tui, 't')
        await L.sleep(500)
        facts.ownHooksScreen = (await L.tuiScreen(s.tui)).split('\n').filter((l) => l.trim())
        if (!(await s.gate()).on) await L.tuiKeys(s.tui, 'Down')
      }
      await L.tuiKeys(s.tui, 'Escape')
      await L.sleep(300)
      await L.tuiKeys(s.tui, 'Escape')
      await L.sleep(300)
    }
    check('beside the operator’s own hook, Harnu’s is trusted by itself', (await s.gate()).on)
    await w.harnu.code.arm(s.address, w.d.proj)
    const told = await s.turn('PATCH own.txt')
    check(
      'a hook of the operator’s that allows does not undo the deny',
      existsSync(path.join(w.d.home, 'own-ran')) && !w.inProj('own.txt') && DENIED.test(told),
      { told, ownRan: existsSync(path.join(w.d.home, 'own-ran')) }
    )
  },

  // Codex's own limit, 30 s: the script hangs for longer.
  async timeout() {
    await world('timeout')
    const s = await w.session('a')
    await hooksScreen(s.tui, 't')
    await w.harnu.code.arm(s.address, w.d.proj)
    await fs.writeFile(w.script(), '#!/bin/sh\nsleep 60\n')
    const t0 = Date.now()
    await s.turn('PATCH timeout.txt', 50_000)
    facts.timeoutMs = Date.now() - t0
    check(
      'AC-4: a hook that times out lets no patch through',
      !w.inProj('timeout.txt'),
      facts.timeoutMs
    )
  }
}

// Harnu's code reads HOME and CODEX_HOME of its own process, so each scenario has a process and a tmux
// server of its own; they run side by side and the first process writes what they found.
const mine = process.env.GUARD_SCENARIO
if (mine) {
  await scenarios[mine]().catch(async (e) => {
    const screens = {}
    for (const row of ['a', 'b', 'c', 'typing']) {
      const screen = await L.tuiScreen(`${mine}-${row}`).catch(() => null)
      if (screen)
        screens[row] = screen
          .split('\n')
          .filter((l) => l.trim())
          .slice(-14)
    }
    check(`${mine}: the run finished`, false, { message: e.message, screens })
  })
  await w?.stop()
  await L.cleanup()
  await L.sleep(500)
  if (w?.harnu)
    check(`no process is left (${mine})`, (await processesOf(w.d.root, w.harnu.pids)).length === 0)
  process.send({ checks, facts }, () => process.exit(0))
} else {
  const names = Object.keys(scenarios).filter((name) => !only || only.has(name))
  const roots = []
  await Promise.all(
    names.map(
      (name) =>
        new Promise((done) => {
          let told = false
          const child = fork(new URL(import.meta.url).pathname, [], {
            env: { ...process.env, GUARD_SCENARIO: name, TMUX_SOCK: `${L.TMUX_SOCK}-${name}` }
          })
          child.on('message', (m) => {
            told = true
            Object.assign(checks, m.checks)
            Object.assign(facts, m.facts)
          })
          child.on('exit', () => {
            if (!told) check(`${name}: the run finished`, false, 'its process ended')
            done()
          })
        })
    )
  )
  // Each home has a root of its own; the results name them all by $SPIKE.
  for (const name of names) {
    const { root } = L.homeDirs(name)
    roots.push([await fs.realpath(root), '$SPIKE'], [root, '$SPIKE'])
  }
  await finish(L.homeDirs(names[0]), 'guard', checks, facts, roots)
}
