/**
 * T545 F8: Codex's `config.toml` in the Config tab. Codex reads it (`config/read`), Harnu shows the
 * keys it knows, and nothing else of the file leaves the main process: it can hold tokens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { codexConfigDescriptor } from '../src/main/providers/codex/config-descriptor'
import { readCodexConfig, shownConfig } from '../src/main/providers/codex/config-read'
import { CodexRpcError } from '../src/main/providers/codex/rpc-client'
import { codexHarness, type CodexHarness } from './helpers/codex-harness'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))

const FILE = '/home/user/.codex/config.toml'
const layer = (type: string, config: unknown, more: object = {}) => ({
  name: { type, file: FILE, ...more },
  version: 'sha256:1',
  config
})

describe('what the tab shows of config.toml', () => {
  it('the keys Harnu knows, from the operator’s own file alone', () => {
    const answer = {
      config: { model: 'from-a-project' },
      layers: [
        layer('project', { model: 'from-a-project' }),
        layer('user', { model: 'from-a-profile' }, { profile: 'work' }),
        layer('user', { model: 'gpt-6-sol', history: { persistence: 'none', max_bytes: 4 } }),
        layer('system', { model: 'from-the-system' })
      ]
    }
    expect(shownConfig(answer)).toEqual({
      path: FILE,
      settings: { model: 'gpt-6-sol', history: { persistence: 'none' } }
    })
  })

  it('no token, header, environment or key it does not know', () => {
    const secret = 's3cret'
    const { settings } = shownConfig({
      layers: [
        layer('user', {
          model: 'm',
          mcp_servers: { x: { env: { TOKEN: secret }, http_headers: { Authorization: secret } } },
          model_providers: { y: { experimental_bearer_token: secret } },
          shell_environment_policy: { set: { KEY: secret } },
          developer_instructions: secret,
          [secret]: 1,
          tui: { notifications: true, theme: secret }
        })
      ]
    })!
    expect(settings).toEqual({ model: 'm', tui: { notifications: true } })
    expect(JSON.stringify(settings)).not.toContain(secret)
  })

  it('a value of another kind than the key’s control is told by its kind, not its content', () => {
    const { settings } = shownConfig({
      layers: [
        layer('user', {
          model: { nested: 's3cret' },
          approval_policy: { granular: { rules: true } },
          sandbox_workspace_write: { writable_roots: ['/a', '/b'], network_access: true },
          tui: { notifications: ['agent-turn-complete'] }
        })
      ]
    })!
    expect(settings).toEqual({
      approval_policy: 'granular',
      sandbox_workspace_write: { writable_roots: '/a, /b', network_access: true },
      tui: { notifications: true }
    })
  })

  it('no user layer is no answer', () => {
    expect(shownConfig({ layers: [layer('system', {})] })).toBeUndefined()
    expect(shownConfig({})).toBeUndefined()
    expect(shownConfig(null)).toBeUndefined()
  })
})

describe('reading it', () => {
  it('asks for the layers outside any project', async () => {
    const asked: unknown[] = []
    const read = await readCodexConfig(async <T>(method: string, params: unknown) => {
      asked.push([method, params])
      return { layers: [layer('user', { model: 'm' })] } as T
    })
    expect(asked).toEqual([['config/read', { cwd: '/', includeLayers: true }]])
    expect(read).toEqual({ path: FILE, settings: { model: 'm' }, corrupt: false })
  })

  it('a file Codex cannot load is said to be so, without the line it quotes', async () => {
    const read = await readCodexConfig(async () => {
      throw new CodexRpcError('RPC_ERROR', 'config.toml:3: TOKEN = "s3cret" is not valid')
    })
    expect(read).toEqual({ path: undefined, settings: {}, corrupt: true })
  })

  it('a Codex that does not answer throws a sentence of Harnu’s own', async () => {
    await expect(
      readCodexConfig(async () => {
        throw new CodexRpcError('DISCONNECTED', 'socket closed: s3cret')
      })
    ).rejects.toThrow(/^Codex CLI did not say what its settings are\./)
  })
})

describe('the descriptor', () => {
  const d = codexConfigDescriptor({ CODEX_HOME: '/scratch/codex' }, '/home/user')

  it('names the file under CODEX_HOME, and nothing in it is writable', () => {
    expect(d.files).toEqual([{ id: 'config', path: '/scratch/codex/config.toml', format: 'toml' }])
    expect(d.writable).toEqual([])
    expect(d.readOnlyKey).toBe('clientConfig.codex.readOnly')
  })

  it('shows what Codex may do beside the rest', () => {
    expect(d.known.filter((k) => k.group === 'permissions').map((k) => k.path)).toEqual([
      'approval_policy',
      'approvals_reviewer',
      'default_permissions',
      'sandbox_mode',
      'sandbox_workspace_write.network_access',
      'sandbox_workspace_write.writable_roots',
      'web_search'
    ])
  })
})

it('every choice is one Codex takes', () => {
  const values = (path: string) =>
    codexConfigDescriptor({}, '/home/user')
      .known.find((k) => k.path === path)!
      .options!.map((o) => o.value)
  // 0.180.0 loads no file with `untrusted` in it.
  expect(values('approval_policy')).toEqual(['on-request', 'never'])
  expect(values('default_permissions')).toEqual([':read-only', ':workspace', ':danger-full-access'])
})

describe('who is asked', () => {
  let h: CodexHarness
  beforeEach(async () => {
    h = await codexHarness()
    h.codex.on('config/read', (c) => c.reply({ layers: [layer('user', { model: 'm' })] }))
  })
  afterEach(() => h.adapter.dispose())

  it('with no session, a server that is gone afterwards', async () => {
    expect((await h.adapter.readConfig!()).settings).toEqual({ model: 'm' })
    expect(h.codex.started).toHaveLength(1)
    expect(h.codex.live()).toEqual([])
  })

  it('with a session, its server, and the file is asked for each time', async () => {
    await h.adapter.launch({ harnuSessionId: 'row-1', cwd: '/work/example-web' })
    const started = h.codex.started.length
    await h.adapter.readConfig!()
    h.codex.on('config/read', (c) => c.reply({ layers: [layer('user', { model: 'edited' })] }))
    expect((await h.adapter.readConfig!()).settings).toEqual({ model: 'edited' })
    expect(h.codex.started).toHaveLength(started)
  })
})
