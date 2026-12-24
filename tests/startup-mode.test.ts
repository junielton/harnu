/**
 * Automations P6 S-8 — the permission mode a new session of a folder starts with, as the worker
 * dialog and the confirm of `start_worker` disclose it. It must never understate.
 */
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startupModeOf, type SettingsFiles } from '../src/main/startup-mode'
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
    await put(project('settings.local.json'), mode('bypassPermissions'))
    expect(await read()).toEqual({ kind: 'mode', mode: 'bypassPermissions' })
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

  it("is Claude Code's own default when nothing sets one", async () => {
    await put(files.user, { model: 'x' })
    expect(await read()).toEqual({ kind: 'own-default' })
  })

  it('is unknown when a file that could set it cannot be read', async () => {
    await put(project('settings.json'), '{ nope')
    expect(await read()).toEqual({ kind: 'unknown' })
    expect(await read({ settings: 'missing.json' })).toEqual({ kind: 'unknown' })
  })
})
