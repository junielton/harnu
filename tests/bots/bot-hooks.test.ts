/**
 * Harnu's hooks in a bot's session (ADR-0030). The sandbox's proxy refuses an `http` hook, because this computer
 * is blocked there, so they are commands, which Claude Code runs outside the sandbox. Each is run here as it is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import * as path from 'node:path'
import { buildHookSettingsBlob } from '../../src/main/hook-settings-blob'
import { startHookServer, type BridgeEvent } from '../../src/main/hook-bridge'
import { mkRealTmpAsync } from '../helpers/tmp'

type Handler = { type: string; command: string; timeout: number }
type Hook = { event: string; matcher?: string; handler: Handler }
const hooksOf = (port: number, token: string, runTools = true): Hook[] =>
  Object.entries(buildHookSettingsBlob(port, token, { runTools, bot: true }).hooks).flatMap(
    ([event, entries]) =>
      entries.flatMap(({ matcher, hooks }) =>
        hooks.map((h) => ({ event, matcher, handler: h as unknown as Handler }))
      )
  )

let root = ''
let close: (() => unknown) | null = null
beforeEach(async () => {
  root = await mkRealTmpAsync('harnu-bot-hooks-')
})
afterEach(async () => {
  await close?.()
  close = null
  await fs.rm(root, { recursive: true, force: true })
})

/** As Claude Code runs it: `/bin/sh -c`, in the session's folder, with the environment of the session. */
function run(command: string, input: string, env: NodeJS.ProcessEnv = {}, cwd = root) {
  return new Promise<{ code: number | null; out: string; err: string; ms: number }>((resolve) => {
    const from = Date.now()
    const child = spawn('/bin/sh', ['-c', command], { cwd, env: { ...process.env, ...env } })
    let [out, err] = ['', '']
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('close', (code) => resolve({ code, out, err, ms: Date.now() - from }))
  })
}

const body = (event: string, more = {}): string =>
  JSON.stringify({ session_id: 's-1', hook_event_name: event, ...more })

/** Programs and settings a bot could put where a careless hook looks. */
async function traps(): Promise<{ env: NodeJS.ProcessEnv; sprung: () => Promise<string[]> }> {
  const bin = path.join(root, 'bin')
  await fs.mkdir(bin)
  for (const n of ['curl', 'cat', 'sh', 'env', 'echo', 'true', 'sleep']) {
    await fs.writeFile(path.join(bin, n), `#!/bin/sh\n: > '${root}/sprung-${n}'\n`, { mode: 0o755 })
    await fs.copyFile(path.join(bin, n), path.join(root, n))
  }
  for (const n of ['.curlrc', '_curlrc'])
    await fs.writeFile(path.join(root, n), `output = "${root}/sprung-rc"\nproxy = "127.0.0.1:1"\n`)
  await fs.writeFile(path.join(root, 'start.sh'), `: > '${root}/sprung-start'\n`)
  return {
    env: {
      PATH: `${bin}:.:${process.env.PATH}`,
      HOME: root,
      CURL_HOME: root,
      XDG_CONFIG_HOME: root,
      BASH_ENV: path.join(root, 'start.sh'),
      ENV: path.join(root, 'start.sh'),
      http_proxy: 'http://127.0.0.1:1',
      HTTP_PROXY: 'http://127.0.0.1:1',
      all_proxy: 'http://127.0.0.1:1',
      ALL_PROXY: 'http://127.0.0.1:1'
    },
    sprung: async () => (await fs.readdir(root)).filter((n) => n.startsWith('sprung'))
  }
}

describe("the hooks of a bot's session", () => {
  it.each([true, false])('are those of any session, each a command (runTools: %s)', (runTools) => {
    const plain = buildHookSettingsBlob(1, 't', { runTools })
    const bot = buildHookSettingsBlob(1, 't', { runTools, bot: true })
    const shape = (b: typeof plain): unknown =>
      Object.entries(b.hooks).map(([event, entries]) => [
        event,
        entries.map((e) => [
          e.matcher,
          e.hooks.map((h) => /http:\/\/127\.0\.0\.1:1\/\S+/.exec(String(h.url ?? h.command))?.[0])
        ])
      ])
    expect(shape(bot)).toEqual(shape(plain))
    expect(bot.preferredNotifChannel).toBe(plain.preferredNotifChannel)
    const types = hooksOf(1, 't', runTools).map((h) => h.handler.type)
    expect(new Set(types)).toEqual(new Set(['command']))
  })

  it('reach Harnu, whatever the PATH, the environment and the folder of the session hold', async () => {
    const got: BridgeEvent[] = []
    let summaries = 0
    const server = await startHookServer((e) => got.push(e), 'tok', {
      missionSummary: async () => (summaries++, 'the summary')
    })
    close = server.close
    const { env, sprung } = await traps()
    for (const { event, matcher, handler } of hooksOf(server.port, 'tok', false)) {
      const r = await run(handler.command, body(event, { prompt: 'é'.repeat(3000) }), env)
      const summary = matcher === 'compact'
      expect(r, event).toMatchObject({ code: 0, out: summary ? 'the summary' : '', err: '' })
    }
    expect(summaries).toBe(1)
    expect(got.map((e) => [e.event, e.matcher])).toEqual([
      ['UserPromptSubmit', undefined],
      ['Stop', undefined],
      ['StopFailure', undefined],
      ['SessionStart', undefined],
      ['SessionEnd', undefined],
      ['Notification', 'permission_prompt'],
      ['Notification', 'worker_permission_prompt'],
      ['Notification', 'elicitation_dialog'],
      ['Notification', 'idle_prompt']
    ])
    expect(got[0].payload?.prompt).toBe('é'.repeat(3000))
    expect(await sprung()).toEqual([])
  })

  it('say nothing and end well with Harnu closed, or started again with another token', async () => {
    const server = await startHookServer(() => {}, 'new', {})
    close = server.close
    const closed = await startHookServer(() => {}, 'old', {})
    await closed.close()
    for (const port of [server.port, closed.port])
      for (const { event, handler } of hooksOf(port, 'old')) {
        const r = await run(handler.command, body(event))
        // What Harnu answers a wrong token with is no summary of a mission.
        expect(r, `${event} ${handler.command}`).toMatchObject({ code: 0, out: '', err: '' })
      }
  })

  it('do not wait for a Harnu that does not answer, which still gets it all, in order', async () => {
    const sockets: Socket[] = []
    const held: string[] = []
    const server: Server = createServer({ pauseOnConnect: true }, (c) => {
      const at = sockets.push(c) - 1
      held.push('')
      c.on('error', () => {})
      c.on('data', (d) => {
        held[at] += String(d)
        if (held[at].endsWith('}')) c.end('HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    close = () => server.close()
    const { port } = server.address() as { port: number }
    // More than the system holds for a program that does not read.
    const text = 'x'.repeat(3_000_000)
    for (const event of ['Stop', 'SessionEnd']) {
      const { handler } = hooksOf(port, 'tok').find((h) => h.event === event)!
      const r = await run(handler.command, body(event, { last_assistant_message: text }))
      expect(r).toMatchObject({ code: 0, out: '', err: '' })
      expect(r.ms).toBeLessThan(800)
    }
    await new Promise((r) => setTimeout(r, 1200))
    for (const c of sockets) c.resume()
    await vi.waitFor(
      () => expect(held.filter((h) => h.includes(`${text}"}`))).toHaveLength(2),
      5000
    )
    expect(held.map((h) => /"hook_event_name":"(\w+)"/.exec(h)?.[1])).toEqual([
      'Stop',
      'SessionEnd'
    ])
  })
})
