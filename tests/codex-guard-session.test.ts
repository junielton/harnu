/**
 * T545 F6: Harnu's guard hook in a Codex session, against a scripted app-server: it goes with every
 * thread Harnu opens, and Harnu says a session can be held to the guard only while Codex says the
 * operator trusts the hook and it is on.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { CodexAdapterDeps } from '../src/main/providers/codex/adapter'
import {
  CODEX_GUARD_SCRIPT,
  codexGuardEntry,
  codexGuardScriptPath
} from '../src/main/providers/codex/guard-hook'
import type { FakeCall } from './fakes/codex-server'
import { codexHarness, launchReq, script, type CodexHarness } from './helpers/codex-harness'
import { realTmpdir } from './helpers/tmp'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))

const CWD = '/work/example-web'
const ENTRY = codexGuardEntry('/ud')
let h: CodexHarness
afterEach(() => h.adapter.dispose())

/** What `hooks/list` says of Harnu's hook, by thread. */
let trust: Record<string, { trustStatus: string; enabled?: boolean } | undefined>
const list = (c: FakeCall): void => {
  const t = trust[String(c.params.threadId)]
  const hooks = t
    ? [{ source: 'sessionFlags', command: ENTRY[0].hooks[0].command, enabled: true, ...t }]
    : []
  c.reply({ data: [{ cwd: CWD, hooks, warnings: [], errors: [] }] })
}
async function start(
  over: CodexAdapterDeps = {},
  host: Parameters<typeof codexHarness>[2] = {}
): Promise<void> {
  trust = {}
  h = await codexHarness({ prepareGuardScript: async () => {}, ...over }, {}, host)
  h.codex.on('hooks/list', list)
}
const sent = (method: string): Array<Record<string, unknown>> =>
  h.codex.started.flatMap((s) =>
    s.frames.flatMap((f) => (f.method === method ? [f.params ?? {}] : []))
  )
const gates = (): Array<[string | undefined, string | undefined]> =>
  h
    .of('session.metadata.updated')
    .filter((e) => e.metadata.toolCallGate !== undefined)
    .map((e) => [e.ref.nativeId, e.metadata.toolCallGate])
const asked = (n: number): Promise<void> =>
  vi.waitFor(() => expect(sent('hooks/list').length).toBeGreaterThanOrEqual(n))

describe('the entry goes with the thread', () => {
  it('on a start, a resume and a fork, beside the other settings', async () => {
    await start()
    await h.adapter.launch(launchReq('row-1', CWD, { effort: 'high' }))
    await h.adapter.resume!({ ...launchReq('row-2', CWD), nativeId: 'old-1' })
    await h.adapter.fork!({ ...launchReq('row-3', CWD), fromNativeId: 'old-2' })
    expect(sent('thread/start')[0].config).toEqual({
      model_reasoning_effort: 'high',
      'hooks.PreToolUse': ENTRY
    })
    expect(sent('thread/resume')[0].config).toEqual({ 'hooks.PreToolUse': ENTRY })
    expect(sent('thread/fork')[0].config).toEqual({ 'hooks.PreToolUse': ENTRY })
    // Never on a command line.
    for (const s of h.codex.started) expect(s.spec.process.args.join(' ')).not.toContain('hooks')
  })

  it('and the script is there before the thread', async () => {
    const dir = mkdtempSync(join(realTmpdir(), 'codex-guard-'))
    try {
      const { writeCodexGuardScript } = await import('../src/main/providers/codex/guard-hook')
      const order: string[] = []
      await start({
        prepareGuardScript: async () => {
          await writeCodexGuardScript(dir)
          order.push('script')
        }
      })
      const answer = h.codex.scripted('thread/start')
      h.codex.on('thread/start', (c) => {
        order.push('thread')
        answer(c)
      })
      await h.adapter.launch(launchReq('row-1', CWD))
      expect(order).toEqual(['script', 'thread'])
      expect(readFileSync(codexGuardScriptPath(dir), 'utf8')).toBe(CODEX_GUARD_SCRIPT)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('without the script the entry is left out: a trusted hook that is missing denies every patch', async () => {
    await start({ prepareGuardScript: () => Promise.reject(new Error('EROFS')) })
    await h.adapter.launch(launchReq('row-1', CWD))
    expect(sent('thread/start')[0].config).toBeUndefined()
    expect(h.logged.join('\n')).toContain('EROFS')
  })

  it.each([
    ['an orchestrator', async (a: string) => (a === 'codex:old-1' ? CWD : null)],
    ['one when Harnu cannot read who is one', () => Promise.reject(new Error('armed.json'))]
  ])(
    'without the script, %s that is opened again keeps the entry, so its patches are denied',
    async (_n, armedFolderOf) => {
      await start(
        { prepareGuardScript: () => Promise.reject(new Error('EROFS')) },
        { armedFolderOf }
      )
      await h.adapter.resume!({ ...launchReq('row-1', CWD), nativeId: 'old-1' })
      expect(sent('thread/resume')[0].config).toEqual({ 'hooks.PreToolUse': ENTRY })
    }
  )

  it('without the script, any other session that is opened again has no entry', async () => {
    await start(
      { prepareGuardScript: () => Promise.reject(new Error('EROFS')) },
      { armedFolderOf: async () => null }
    )
    await h.adapter.resume!({ ...launchReq('row-1', CWD), nativeId: 'old-1' })
    expect(sent('thread/resume')[0].config ?? {}).not.toHaveProperty(['hooks.PreToolUse'])
  })
})

describe('whether a session can be held to the guard', () => {
  it('is said once the operator trusts the hook, at the start and after a turn', async () => {
    await start()
    trust['thr-1'] = { trustStatus: 'untrusted' }
    await h.adapter.launch(launchReq('row-1', CWD))
    await asked(1)
    expect(gates()).toEqual([])
    trust['thr-1'] = { trustStatus: 'trusted' }
    const s = script(h.codex.started[0])
    s.startTurn('thr-1', 't1')
    await vi.waitFor(() => expect(gates()).toEqual([['thr-1', 'per-call']]))
    s.endTurn('thr-1', 't1')
    await asked(3)
    expect(gates()).toHaveLength(1)
    trust['thr-1'] = { trustStatus: 'trusted', enabled: false }
    s.startTurn('thr-1', 't2')
    await vi.waitFor(() => expect(gates().at(-1)).toEqual(['thr-1', 'none']))
  })

  it.each([
    ['untrusted', { trustStatus: 'untrusted' }, /\/hooks/],
    ['modified', { trustStatus: 'modified' }, /\/hooks/],
    ['switched off', { trustStatus: 'trusted', enabled: false }, /switched off/],
    ['absent', undefined, /Restart the session/]
  ])('is refused with what to do when the hook is %s', async (_name, t, why) => {
    await start()
    trust['thr-1'] = t
    await h.adapter.launch(launchReq('row-1', CWD))
    const reading = await h.adapter.toolGate!({ nativeId: 'thr-1' })
    expect(reading).toEqual({ on: false, why: expect.stringMatching(why) })
  })

  it('is asked again each time, and tells the row when it changed', async () => {
    await start()
    trust['thr-1'] = { trustStatus: 'untrusted' }
    await h.adapter.launch(launchReq('row-1', CWD))
    await asked(1)
    trust['thr-1'] = { trustStatus: 'trusted' }
    expect(await h.adapter.toolGate!({ nativeId: 'thr-1' })).toEqual({ on: true })
    expect(gates()).toEqual([['thr-1', 'per-call']])
  })

  it('is refused for a session that does not run, and when Codex cannot say', async () => {
    await start()
    trust['thr-1'] = { trustStatus: 'trusted' }
    await h.adapter.launch(launchReq('row-1', CWD))
    expect(await h.adapter.toolGate!({ nativeId: 'thr-9' })).toEqual({
      on: false,
      why: expect.stringContaining('Open the session')
    })
    h.codex.on('hooks/list', (c) => c.fail('no'))
    expect(await h.adapter.toolGate!({ nativeId: 'thr-1' })).toMatchObject({ on: false })
    expect(gates().at(-1)).toEqual(['thr-1', 'none'])
  })

  it('goes when the terminal opens another thread: `/new` has no hook', async () => {
    await start()
    trust['thr-1'] = { trustStatus: 'trusted' }
    await h.adapter.launch(launchReq('row-1', CWD))
    await vi.waitFor(() => expect(gates()).toHaveLength(1))
    script(h.codex.started[0]).threadStarted('new-1')
    await vi.waitFor(() =>
      expect(h.of('identity.bound').map((e) => e.nativeId)).toEqual(['thr-1', 'new-1'])
    )
    expect(gates()).toEqual([
      ['thr-1', 'per-call'],
      ['thr-1', 'none']
    ])
    expect(await h.adapter.toolGate!({ nativeId: 'new-1' })).toMatchObject({ on: false })
  })

  it('is asked for the thread the terminal opened, without waiting for a turn', async () => {
    await start()
    trust['thr-1'] = { trustStatus: 'trusted' }
    trust['fork-1'] = { trustStatus: 'trusted' }
    await h.adapter.launch(launchReq('row-1', CWD))
    await vi.waitFor(() => expect(gates()).toHaveLength(1))
    script(h.codex.started[0]).threadStarted('fork-1', { forkedFromId: 'thr-1' })
    await vi.waitFor(() => expect(gates().at(-1)).toEqual(['fork-1', 'per-call']))
  })

  it('goes when the server is lost', async () => {
    await start()
    trust['thr-1'] = { trustStatus: 'trusted' }
    await h.adapter.launch(launchReq('row-1', CWD))
    await vi.waitFor(() => expect(gates()).toHaveLength(1))
    h.codex.crash(h.codex.started[0])
    await vi.waitFor(() => expect(gates().at(-1)).toEqual(['thr-1', 'none']))
  })
})

it('the client’s own manifest claims no gate: it is a session’s, once its hook is trusted', async () => {
  await start()
  expect((await h.adapter.probe()).toolCallGate).toBe('none')
})
