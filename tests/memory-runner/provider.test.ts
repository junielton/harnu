import * as fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PROVIDER_ENV_NAMES,
  PROVIDER_SETTINGS_KEYS,
  usesAnotherProvider
} from '../../src/main/memory-runner/provider'
import { mkRealTmp } from '../helpers/tmp'

/**
 * Memory U3 S-4 — the closed call loads no settings file and no Startup option, so where a session
 * of the repository would be sent somewhere else, or would use another account, it must not run.
 */

const env = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => env.userData },
  ipcMain: { handle: () => undefined, on: () => undefined },
  BrowserWindow: { getAllWindows: () => [] }
}))

/** From the CLI's documentation (env-vars, authentication, settings-reference), 2026-12-23. */
const DOCUMENTED_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_AWS_API_KEY',
  'ANTHROPIC_AWS_BASE_URL',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_BEDROCK_MANTLE_BASE_URL',
  'ANTHROPIC_CONFIG_DIR',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
  'ANTHROPIC_FOUNDRY_BASE_URL',
  'ANTHROPIC_FOUNDRY_RESOURCE',
  'ANTHROPIC_GOOGLE_CLOUD_BASE_URL',
  'ANTHROPIC_PROFILE',
  'ANTHROPIC_VERTEX_BASE_URL',
  'AWS_BEARER_TOKEN_BEDROCK',
  'CLAUDE_CODE_CLIENT_CERT',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_VERTEX'
]
const DOCUMENTED_KEYS = [
  'apiKeyHelper',
  'awsAuthRefresh',
  'awsCredentialExport',
  'customHeadersHelper',
  'forceLoginGatewayUrl',
  'gcpAuthRefresh'
]

let root = ''
let checkout = ''
let userDir = ''
const before = { config: process.env.CLAUDE_CONFIG_DIR, home: process.env.HOME }

const write = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const user = (value: unknown): void => write(path.join(userDir, 'settings.json'), value)
const project = (value: unknown, name = 'settings.json'): void =>
  write(path.join(checkout, '.claude', name), value)
const endpoint = { id: 'local', name: 'Local', baseUrl: 'http://127.0.0.1:1234' }
const boot = (global: object, folder?: object): void =>
  write(path.join(env.userData, 'claude-boot.json'), {
    version: 2,
    global,
    folders: folder ? { [checkout]: folder } : {},
    endpoints: [endpoint]
  })
const elsewhere = (): Promise<boolean> => usesAnotherProvider(checkout, checkout)

beforeEach(() => {
  root = mkRealTmp('harnu-runner-provider-')
  env.userData = path.join(root, 'userData')
  checkout = path.join(root, 'example-web')
  userDir = path.join(root, 'claude-config')
  fs.mkdirSync(checkout, { recursive: true })
  process.env.CLAUDE_CONFIG_DIR = userDir
})

afterEach(() => {
  if (before.config === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = before.config
  process.env.HOME = before.home
  fs.rmSync(root, { recursive: true, force: true })
})

describe('the names it looks for, in one place', () => {
  it('are the documented ones', () => {
    expect([...PROVIDER_ENV_NAMES].sort()).toEqual(DOCUMENTED_ENV)
    expect([...PROVIDER_SETTINGS_KEYS].sort()).toEqual(DOCUMENTED_KEYS)
  })

  it.each(DOCUMENTED_ENV)(
    'sees %s in the env of a settings file, whatever it holds',
    async (name) => {
      user({ env: { [name]: '' } })
      expect(await elsewhere()).toBe(true)
    }
  )

  it.each(DOCUMENTED_KEYS)('sees the settings key %s', async (key) => {
    project({ [key]: '/usr/local/bin/key' })
    expect(await elsewhere()).toBe(true)
  })
})

describe('where it looks', () => {
  it('says no with nothing configured, and with what sends the call nowhere else', async () => {
    expect(await elsewhere()).toBe(false)
    user({ env: { ANTHROPIC_MODEL: 'x', HTTPS_PROXY: 'x' }, permissions: {} })
    project({})
    boot({ model: 'opus' }, { effort: 'high' })
    expect(await elsewhere()).toBe(false)
  })

  it.each(['settings.json', 'settings.local.json'])('reads the project %s', async (name) => {
    project({ env: { ANTHROPIC_BASE_URL: 'x' } }, name)
    expect(await elsewhere()).toBe(true)
  })

  it('reads the user settings under HOME when no config directory is named', async () => {
    delete process.env.CLAUDE_CONFIG_DIR
    process.env.HOME = root
    write(path.join(root, '.claude', 'settings.json'), { apiKeyHelper: 'x' })
    expect(await elsewhere()).toBe(true)
  })

  it('reads a file with a byte order mark', async () => {
    user('\uFEFF' + JSON.stringify({ env: { ANTHROPIC_API_KEY: 'x' } }))
    expect(await elsewhere()).toBe(true)
  })

  it.each([
    ['does not parse', () => project('{ not json')],
    ['is not an object', () => project('[]')],
    [
      'cannot be read',
      () => fs.mkdirSync(path.join(checkout, '.claude', 'settings.json'), { recursive: true })
    ]
  ])('says yes for a settings file that is there and %s', async (_, set) => {
    set()
    expect(await elsewhere()).toBe(true)
  })

  it('sees the endpoint of the Startup options, global or of the folder', async () => {
    boot({ provider: 'local' })
    expect(await elsewhere()).toBe(true)
    boot({}, { provider: 'local' })
    expect(await elsewhere()).toBe(true)
    boot({}, { provider: 'deleted-since' })
    expect(await elsewhere()).toBe(false)
  })

  it('reads the settings the Startup options pass to a session, as text or as a file', async () => {
    boot({ settings: JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'x' } }) })
    expect(await elsewhere()).toBe(true)

    write(path.join(checkout, 'team.json'), { apiKeyHelper: 'x' })
    boot({ extraArgs: '--settings=team.json' })
    expect(await elsewhere()).toBe(true)

    boot({ settings: 'not-there.json' })
    expect(await elsewhere()).toBe(false)
  })
})
