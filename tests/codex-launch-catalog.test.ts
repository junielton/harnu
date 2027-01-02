/**
 * T545 F8: Codex CLI's launch options. Harnu starts the thread over the app-server and the terminal
 * attaches with `--remote`, so an option is offered only where it was seen to take effect
 * (`evals/t545-codex/settings.mjs`), and none that widens what Codex may do.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchCatalogFor } from '../src/main/adapter-registry'
import { CODEX_MANIFEST_DEFAULTS, createCodexAdapter } from '../src/main/providers/codex/adapter'
import { CODEX_LAUNCH_CATALOG, codexCatalogArgs } from '../src/main/providers/codex/launch-catalog'
import { CODEX_DECLARED_FLAGS } from '../src/main/providers/codex/contract/contract'
import { codexTerminalArgs } from '../src/main/providers/codex/server-spec'
import { catalogRows, sanitizeClientLaunchConfig } from '../src/shared/client-settings'
import type { AgentAdapter, LaunchRequest } from '../src/shared/agent-adapter'
import { trustsAll } from './helpers/codex-harness'
import { FakeCodex } from './fakes/codex-server'

vi.mock('electron', () => ({
  app: { getPath: () => '/ud', getVersion: () => '9.9.9' },
  ipcMain: { handle: () => {} }
}))

const rows = catalogRows(CODEX_LAUNCH_CATALOG)

describe('Codex CLI’s launch catalog', () => {
  it('is what the startup form and the New session dialog ask for', () => {
    expect(launchCatalogFor('codex')).toBe(CODEX_LAUNCH_CATALOG)
  })

  it('offers the model, the effort, the posture and the normal screen, and nothing else', () => {
    expect(rows.map((r) => r.key)).toEqual(['model', 'effort', 'posture', 'noAltScreen'])
  })

  it('names only declared flags', () => {
    const declared = new Set(CODEX_DECLARED_FLAGS.map((f) => f.flag))
    for (const r of rows) if (r.flag) expect(declared.has(r.flag), r.flag).toBe(true)
  })

  it('offers the postures of the manifest', () => {
    const posture = rows.find((r) => r.normalized === 'posture')!
    expect(posture.options!.map((o) => o.posture)).toEqual(CODEX_MANIFEST_DEFAULTS.launch.postures)
  })

  it('a session that is opened again keeps its own model, effort and posture', () => {
    expect(rows.filter((r) => r.newOnly).map((r) => r.key)).toEqual(['model', 'effort', 'posture'])
  })

  it('a saved Bypass is for the sessions the operator starts', () => {
    const posture = rows.find((r) => r.normalized === 'posture')!
    expect(posture.options!.filter((o) => o.operatorOnly).map((o) => o.value)).toEqual(['bypass'])
  })

  it('a saved option it does not list is dropped', () => {
    expect(
      sanitizeClientLaunchConfig(CODEX_LAUNCH_CATALOG, {
        noAltScreen: true,
        search: true,
        addDirs: ['/x'],
        config: ['sandbox_mode="danger-full-access"'],
        extraArgs: '--sandbox danger-full-access'
      })
    ).toEqual({ noAltScreen: true })
  })
})

describe('the terminal’s options', () => {
  it('are passed on while the installed Codex lists them', () => {
    expect(codexCatalogArgs({ noAltScreen: true }, [])).toEqual(['--no-alt-screen'])
    expect(codexCatalogArgs({}, [])).toEqual([])
  })

  it('one that Codex no longer lists is not, nor any when nobody could say', () => {
    expect(codexCatalogArgs({ noAltScreen: true }, ['--no-alt-screen'])).toEqual([])
    expect(codexCatalogArgs({ noAltScreen: true }, null)).toEqual([])
  })

  it.each([
    ['--remote', 'unix:///other.sock'],
    ['--remote-auth-token-env', 'TOKEN'],
    ['--no-daemon'],
    ['-C', '/elsewhere'],
    ['--cd=/elsewhere'],
    ['--sandbox', 'danger-full-access'],
    ['-sdanger-full-access'],
    ['-a', 'never'],
    ['--ask-for-approval=never'],
    ['--approve-for-me'],
    ['--dangerously-bypass-approvals-and-sandbox'],
    ['--dangerously-bypass-hook-trust'],
    ['-c', 'sandbox_mode="danger-full-access"'],
    ['--config=approval_policy="never"'],
    ['--add-dir', '/x'],
    ['--profile', 'wide'],
    ['-p', 'wide'],
    ['--help'],
    ['-V']
  ])('extra arguments never carry %s, which is Harnu’s or widens access', (...args) => {
    expect(
      codexTerminalArgs({ socketPath: '/s', nativeId: 'thr-1', extraArgs: [...args, '--keep'] })
    ).toEqual(['--remote', 'unix:///s', 'resume', 'thr-1', '--keep'])
  })
})

describe('a session with a saved option', () => {
  const page = (name: string): string =>
    readFileSync(join(__dirname, 'fixtures/codex/0.180.0', name), 'utf8')
  const PAGES: Record<string, string> = {
    '--help': page('help.txt'),
    'app-server --help': page('help-app-server.txt'),
    'exec --help': page('help-exec.txt'),
    'resume --help': page('help-resume.txt')
  }
  let adapter: AgentAdapter
  afterEach(() => adapter.dispose())

  async function argsWith(runHelp: (args: string[]) => string): Promise<string[]> {
    const codex = new FakeCodex()
    adapter = createCodexAdapter({
      prober: {
        resolveCommand: async () => '/b/codex',
        stamp: async () => '/b/codex|1|1',
        readVersion: async () => '0.180.0',
        runHelp: async (_bin, args) => runHelp(args),
        store: { read: async () => null, write: async () => {} }
      },
      openSocket: codex.openSocket,
      requestTimeoutMs: 200,
      prepareSocketDir: async () => {},
      prepareGuardScript: async () => {},
      trust: trustsAll,
      log: () => {}
    })
    const line = (): void => {}
    await adapter.start({
      emit: () => {},
      dataDir: '/ud',
      log: { info: line, warn: line, error: line },
      runFile: async () => ({ stdout: '', stderr: '' }),
      servers: codex.servers
    })
    const req: LaunchRequest = {
      harnuSessionId: 'row-1',
      cwd: '/work/example-web',
      options: { noAltScreen: true },
      prompt: 'go'
    }
    return (await adapter.launch(req)).spec.args!.slice(4)
  }

  it('has it after Harnu’s own arguments, before the prompt', async () => {
    expect(await argsWith((a) => PAGES[a.join(' ')] ?? '')).toEqual(['--no-alt-screen', '--', 'go'])
  })

  it('starts without it on a Codex that dropped it', async () => {
    const dropped = (a: string[]): string =>
      (PAGES[a.join(' ')] ?? '').replaceAll('--no-alt-screen', '--some-other-screen')
    expect(await argsWith(dropped)).toEqual(['--', 'go'])
  })
})
