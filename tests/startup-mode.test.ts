/**
 * Automations P6 S-8 — the permission mode a new session of a folder starts with, as the worker
 * dialog and the confirm of `start_worker` disclose it. It must never understate.
 */
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearRootCache } from '../src/main/data-dir'
import { settingsNameEndpoint, startupModeOf, type SettingsFiles } from '../src/main/startup-mode'
import { realTmpdir } from './helpers/tmp'

let root = ''
let folder = ''
let files: SettingsFiles

async function put(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const mode = (defaultMode: string) => ({ permissions: { defaultMode } })
const project = (name: string): string => path.join(folder, '.claude', name)

beforeEach(async () => {
  clearRootCache()
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-startup-mode-'))
  folder = path.join(root, 'portal')
  await fs.mkdir(folder)
  files = { user: path.join(root, 'user.json'), managed: path.join(root, 'managed.json') }
})
afterEach(() => fs.rm(root, { recursive: true, force: true }))

const read = (config = {}) => startupModeOf(config, folder, files)

describe('the mode a session starts with', () => {
  it('is bypass when the folder skips permissions, whatever else is set', async () => {
    await put(files.user, mode('plan'))
    expect(await read({ dangerouslySkipPermissions: true, permissionMode: 'plan' })).toEqual({
      kind: 'mode',
      mode: 'bypassPermissions'
    })
    expect(await read({ extraArgs: '--dangerously-skip-permissions' })).toEqual({
      kind: 'mode',
      mode: 'bypassPermissions'
    })
  })

  it('is the flag Harnu passes, over every settings file', async () => {
    await put(files.user, mode('bypassPermissions'))
    expect(await read({ permissionMode: 'default' })).toEqual({ kind: 'mode', mode: 'default' })
  })

  it("is the settings default when Harnu passes none: local, project, then the user's", async () => {
    await put(files.user, mode('acceptEdits'))
    expect(await read()).toEqual({ kind: 'mode', mode: 'acceptEdits' })
    await put(project('settings.json'), mode('plan'))
    expect(await read()).toEqual({ kind: 'mode', mode: 'plan' })
    await put(project('settings.local.json'), mode('default'))
    expect(await read()).toEqual({ kind: 'mode', mode: 'default' })
  })

  it.each(['bypassPermissions', 'auto'])(
    'skips %s in the project and local settings, as the CLI does',
    async (ignored) => {
      await put(files.user, mode('plan'))
      await put(project('settings.json'), mode(ignored))
      await put(project('settings.local.json'), mode(ignored))
      expect(await read()).toEqual({ kind: 'mode', mode: 'plan' })
    }
  )

  it('takes bypass and auto from the user, managed and --settings layers', async () => {
    await put(files.user, mode('bypassPermissions'))
    expect(await read()).toEqual({ kind: 'mode', mode: 'bypassPermissions' })
    expect(await read({ settings: JSON.stringify(mode('auto')) })).toEqual({
      kind: 'mode',
      mode: 'auto'
    })
    await put(files.managed, mode('plan'))
    expect(await read()).toEqual({ kind: 'mode', mode: 'plan' })
  })

  it('reads the managed drop-ins, the last file winning', async () => {
    await put(files.managed, mode('plan'))
    await put(path.join(`${files.managed.slice(0, -'.json'.length)}.d`, '10-a.json'), mode('auto'))
    expect(await read()).toEqual({ kind: 'mode', mode: 'auto' })
  })

  const git = (cwd: string, ...args: string[]): void => {
    execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' })
  }
  const localOf = (dir: string): string => path.join(dir, '.claude', 'settings.local.json')
  async function repo(): Promise<void> {
    git(folder, 'init', '-q')
    git(folder, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'x', '--allow-empty')
  }

  it("reads the main checkout's local settings in a worktree", async () => {
    await repo()
    const linked = path.join(root, 'linked')
    git(folder, 'worktree', 'add', '-q', linked)
    await put(localOf(folder), mode('acceptEdits'))
    expect(await startupModeOf({}, linked, files)).toEqual({ kind: 'mode', mode: 'acceptEdits' })
  })

  it("reads the repository root's local settings from a subfolder", async () => {
    await repo()
    const sub = path.join(folder, 'apps', 'web')
    await fs.mkdir(sub, { recursive: true })
    await put(localOf(folder), mode('acceptEdits'))
    expect(await startupModeOf({}, sub, files)).toEqual({ kind: 'mode', mode: 'acceptEdits' })
    // Of two local files that disagree, the looser one is named.
    await put(localOf(sub), mode('default'))
    expect(await startupModeOf({}, sub, files)).toEqual({ kind: 'mode', mode: 'acceptEdits' })
  })

  it('is unknown when the repository root cannot be resolved', async () => {
    await put(path.join(folder, '.git'), `gitdir: ${path.join(root, 'gone', 'worktrees', 'x')}\n`)
    expect(await read()).toEqual({ kind: 'unknown' })
  })

  it("reads CLAUDE_CONFIG_DIR's settings, which the spawn inherits", async () => {
    const dir = path.join(root, 'config')
    await put(path.join(dir, 'settings.json'), mode('dontAsk'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', dir)
    expect(await startupModeOf({}, folder)).toEqual({ kind: 'mode', mode: 'dontAsk' })
    vi.unstubAllEnvs()
  })

  it('counts --settings and --setting-sources', async () => {
    await put(project('settings.json'), mode('plan'))
    await put(files.user, mode('acceptEdits'))
    expect(await read({ settingSources: 'user' })).toEqual({ kind: 'mode', mode: 'acceptEdits' })
    expect(await read({ settings: JSON.stringify(mode('auto')) })).toEqual({
      kind: 'mode',
      mode: 'auto'
    })
    await put(path.join(folder, 'extra.json'), mode('dontAsk'))
    expect(await read({ settings: 'extra.json' })).toEqual({ kind: 'mode', mode: 'dontAsk' })
  })

  it('is auto when nothing sets a mode', async () => {
    await put(files.user, { model: 'x' })
    expect(await read()).toEqual({ kind: 'mode', mode: 'auto', unset: true })
  })

  it.each([
    '[]',
    '{"permissions":"all"}',
    '{"permissions":{"defaultMode":1}}',
    '{"permissions":{"defaultMode":"yolo"}}'
  ])('is unknown, never a mild mode, for the malformed %s', async (text) => {
    await put(files.user, text)
    expect(await read()).toEqual({ kind: 'unknown' })
  })

  it('is unknown when a file that could set it cannot be read', async () => {
    await put(project('settings.json'), '{ nope')
    expect(await read()).toEqual({ kind: 'unknown' })
    expect(await read({ settings: 'missing.json' })).toEqual({ kind: 'unknown' })
  })

  const unknown = { kind: 'unknown' }

  it.each([{ agent: 'reviewer' }, { bare: true }, { safeMode: true }])(
    'is unknown for %o with no mode flag, whatever the settings say',
    async (config) => {
      expect(await read(config)).toEqual(unknown)
      await put(files.user, mode('plan'))
      expect(await read(config)).toEqual(unknown)
    }
  )

  it.each(['--agent reviewer', '--agent=reviewer', '--bare', '--safe-mode'])(
    'counts %s in the extra arguments',
    async (extraArgs) => {
      await put(files.user, mode('default'))
      expect(await read({ extraArgs })).toEqual(unknown)
    }
  )

  it('keeps the mode flag in safe mode, where the CLI says permissions work normally', async () => {
    expect(await read({ safeMode: true, permissionMode: 'plan' })).toEqual({
      kind: 'mode',
      mode: 'plan'
    })
  })

  it.each([{ agent: 'reviewer' }, { bare: true }])(
    'is unknown for %o also with a mode flag: the CLI does not say which one wins',
    async (config) => {
      expect(await read({ ...config, permissionMode: 'default' })).toEqual(unknown)
    }
  )

  it.each([{ agent: 'reviewer' }, { bare: true }, { safeMode: true }])(
    'stays bypass for %o when the folder skips permissions: nothing is looser',
    async (config) => {
      const bypass = { kind: 'mode', mode: 'bypassPermissions' }
      expect(await read({ ...config, dangerouslySkipPermissions: true })).toEqual(bypass)
      expect(await read({ ...config, permissionMode: 'bypassPermissions' })).toEqual(bypass)
    }
  )

  const agent = { agent: 'reviewer' }
  it.each<[string, () => Promise<void>]>([
    ['user', () => put(files.user, { ...agent, ...mode('default') })],
    ['project', () => put(project('settings.json'), agent)],
    ['local', () => put(project('settings.local.json'), agent)],
    ['managed', () => put(files.managed, agent)],
    [
      'managed drop-in',
      () => put(path.join(`${files.managed.slice(0, -'.json'.length)}.d`, 'a.json'), agent)
    ]
  ])('is unknown when the %s settings name an agent', async (_layer, write) => {
    await put(files.user, mode('default'))
    await write()
    expect(await read()).toEqual(unknown)
    expect(await read({ permissionMode: 'default' })).toEqual(unknown)
  })

  it('counts an agent in --settings, and none in a file --setting-sources leaves out', async () => {
    expect(await read({ settings: JSON.stringify(agent) })).toEqual(unknown)
    await put(project('settings.json'), agent)
    await put(files.user, mode('plan'))
    expect(await read({ settingSources: 'user' })).toEqual({ kind: 'mode', mode: 'plan' })
  })

  it('is unknown with a mode flag when a file that could name an agent cannot be read', async () => {
    await put(project('settings.json'), '{ nope')
    expect(await read({ permissionMode: 'default' })).toEqual(unknown)
  })
})

describe('an endpoint of its own in the settings of a folder', () => {
  const endpoint = { env: { ANTHROPIC_BASE_URL: 'http://localhost:1234' } }
  const named = (config = {}, at = folder): Promise<boolean> =>
    settingsNameEndpoint(config, at, files)

  it('is none with no settings, or with settings that name none', async () => {
    expect(await named()).toBe(false)
    await put(files.user, { env: { OTHER: '1' } })
    await put(project('settings.json'), { env: { ANTHROPIC_BASE_URL: '' } })
    await put(project('settings.local.json'), '')
    await put(files.managed, mode('plan'))
    expect(await named()).toBe(false)
  })

  it.each([
    ["the user's", () => files.user],
    ["the project's", () => project('settings.json')],
    ['the local', () => project('settings.local.json')],
    ['the managed', () => files.managed],
    ['a managed drop-in', () => path.join(root, 'managed.d', '10-net.json')]
  ])('is seen in %s settings, and those unreadable count as one', async (_what, file) => {
    await put(file(), endpoint)
    expect(await named()).toBe(true)
    await put(file(), '{ not json')
    expect(await named()).toBe(true)
    await put(file(), { env: 'ANTHROPIC_BASE_URL' })
    expect(await named()).toBe(true)
    await fs.rm(file())
    expect(await named()).toBe(false)
    // There, and not a file that can be read.
    await fs.mkdir(file())
    expect(await named()).toBe(true)
  })

  it('is seen in settings the folder starts with by name', async () => {
    expect(await named({ settings: JSON.stringify(endpoint) })).toBe(true)
    await put(path.join(folder, 'mine.json'), endpoint)
    expect(await named({ settings: 'mine.json' })).toBe(true)
    expect(await named({ settings: 'missing.json' })).toBe(true)
  })

  it("is seen in the main checkout's local settings, from a worktree", async () => {
    const git = (...args: string[]): void => void execFileSync('git', args, { cwd: folder })
    git('init', '-q')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x')
    const tree = path.join(root, 'tree')
    git('worktree', 'add', '-q', tree)
    clearRootCache()
    expect(await named({}, tree)).toBe(false)
    await put(project('settings.local.json'), endpoint)
    expect(await named({}, tree)).toBe(true)
  })
})
