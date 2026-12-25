/**
 * What no bot may read, as it is on the disk now (spec 2026-12-22-automations-p8-bots, S-10, AC-58): the
 * other bots' homes, Claude Code's private files and Harnu's data folder. That a start uses the list is in
 * `bot-sessions.test.ts`; that the rules hold against a real `claude` is the probe's job.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CredentialPath } from '../../src/main/mcp/credential-files'
import { mkRealTmp } from '../helpers/tmp'

const h = vi.hoisted(() => ({ folders: [] as string[], scanOk: true }))
vi.mock('../../src/main/fleet-model', () => ({
  getFleetFolders: async (): Promise<unknown[]> => h.folders.map((path) => ({ path })),
  lastScanOk: (): boolean => h.scanOk,
  fleetProjectsRoot: (): string => `${process.env.HOME}/.claude/projects`
}))

import { homesOnDisk, knownFolders, privateFiles } from '../../src/main/bots/private-files'

const realHome = process.env.HOME
let root = ''
let data = ''
let claude = ''

const put = async (p: string, text = 'x'): Promise<string> => {
  await fs.mkdir(path.dirname(p), { recursive: true })
  await fs.writeFile(p, text)
  return p
}
const home = async (p: string): Promise<string> => {
  await put(path.join(p, 'bot.md'))
  await put(path.join(p, 'memory/fact.md'))
  return p
}
const covers = (list: readonly CredentialPath[], p: string): boolean =>
  list.some((c) => c.path === p || (c.kind === 'folder' && p.startsWith(c.path + path.sep)))
/** Fail one call of the file system for one path, as a disk or a permission of macOS does. */
const failsAt = (at: string, code: string): void => {
  const readdir = fs.readdir.bind(fs)
  vi.spyOn(fs, 'readdir').mockImplementation((async (p: string, ...more: never[]) => {
    if (p === at) throw Object.assign(new Error(code), { code, path: at })
    return (readdir as (...a: unknown[]) => Promise<unknown>)(p, ...more)
  }) as never)
}

beforeEach(async () => {
  root = mkRealTmp('harnu-private-')
  data = path.join(root, 'Harnu data')
  claude = path.join(root, '.claude')
  h.folders = []
  h.scanOk = true
  await fs.mkdir(data)
  await fs.mkdir(claude)
  process.env.HOME = root
})
afterEach(async () => {
  vi.restoreAllMocks()
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
  await fs.rm(root, { recursive: true, force: true })
})

describe('the homes of other bots', () => {
  it('finds every one beside its own, and never its own', async () => {
    const own = await home(path.join(root, 'work/portal/.harnu/bots/ada'))
    const bob = await home(path.join(root, 'work/portal/.harnu/bots/bob'))
    await put(path.join(root, 'work/portal/.harnu/bots/.DS_Store'))
    expect(await homesOnDisk([path.join(root, 'work/portal')], own)).toEqual([bob])
  })

  it('closes a folder of bots whole when its own is not in it: every worktree can have a copy', async () => {
    const own = await home(path.join(root, 'work/portal/.harnu/bots/ada'))
    for (const n of ['w1/.harnu/bots/ada', 'w1/.harnu/bots/bob', 'w1/.harnu/bots/eve'])
      await home(path.join(root, n))
    await home(path.join(root, 'Harnu/bots/removed'))
    await fs.mkdir(path.join(root, 'empty/.harnu/bots'), { recursive: true })
    const projects = ['work/portal', 'w1', 'empty', 'none'].map((p) => path.join(root, p))
    expect((await homesOnDisk(projects, own)).sort()).toEqual(
      [path.join(root, 'Harnu/bots'), path.join(root, 'w1/.harnu/bots')].sort()
    )
  })

  it('names the real place when a folder on the way is a link', async () => {
    await home(path.join(root, 'disk/bots/eve'))
    await fs.symlink(path.join(root, 'disk'), path.join(root, 'Harnu'))
    const project = path.join(root, 'link')
    await home(path.join(root, 'work/portal/.harnu/bots/bob'))
    await fs.symlink(path.join(root, 'work/portal'), project)
    expect((await homesOnDisk([project], '/none')).sort()).toEqual(
      [path.join(root, 'disk/bots'), path.join(root, 'work/portal/.harnu/bots')].sort()
    )
  })

  it('a home that is a link is named by both, and never when it leads to its own', async () => {
    const own = await home(path.join(root, 'work/portal/.harnu/bots/ada'))
    const moved = await home(path.join(root, 'moved/eve'))
    const bots = path.dirname(own)
    await fs.symlink(moved, path.join(bots, 'eve'))
    await fs.symlink(own, path.join(bots, 'me'))
    const found = await homesOnDisk([path.join(root, 'work/portal')], own)
    expect(found).toEqual(expect.arrayContaining([moved]))
    expect(found.filter((p) => p === own || own.startsWith(p + path.sep))).toEqual([])
  })

  it('a link a bot planted cannot close a folder that is no home', async () => {
    const project = path.join(root, 'work/portal')
    await put(path.join(project, 'src/a.ts'))
    await fs.mkdir(path.join(project, '.harnu/bots'), { recursive: true })
    await fs.symlink(path.join(project, 'src'), path.join(project, '.harnu/bots/evil'))
    const second = path.join(root, 'work/second')
    await fs.mkdir(path.join(second, '.harnu'), { recursive: true })
    await fs.mkdir(path.join(root, 'tools/bin'), { recursive: true })
    await fs.symlink(path.join(root, 'tools'), path.join(second, '.harnu/bots'))
    const found = await homesOnDisk([project, second], '/none')
    expect(found.filter((p) => !p.startsWith(path.join(project, '.harnu/bots')))).toEqual([])
  })

  it('a folder of bots that cannot be listed is closed whole, and refused when its own home is in it', async () => {
    const own = await home(path.join(root, 'work/portal/.harnu/bots/ada'))
    await home(path.join(root, 'work/other/.harnu/bots/bob'))
    const projects = ['work/portal', 'work/other'].map((p) => path.join(root, p))
    failsAt(path.join(root, 'work/other/.harnu/bots'), 'EPERM')
    expect(await homesOnDisk(projects, own)).toEqual([path.join(root, 'work/other/.harnu/bots')])
    failsAt(path.dirname(own), 'EPERM')
    await expect(homesOnDisk(projects, own)).rejects.toMatchObject({ path: path.dirname(own) })
  })
})

describe('the projects Harnu knows', () => {
  const file = (): string => path.join(data, 'projects.json')

  it('are the pinned, the hidden and the ones with sessions', async () => {
    h.folders = ['/w/seen']
    await put(
      file(),
      JSON.stringify({ version: 1, projects: [{ path: '/w/pinned' }], hiddenPaths: ['/w/hidden'] })
    )
    expect((await knownFolders(data)).sort()).toEqual(['/w/hidden', '/w/pinned', '/w/seen'])
    await fs.rm(file())
    expect(await knownFolders(data)).toEqual(['/w/seen'])
  })

  it('are never fewer without a word', async () => {
    for (const bad of ['{', '{"version":1}', '{"version":1,"projects":[{}]}']) {
      await put(file(), bad)
      await expect(knownFolders(data)).rejects.toMatchObject({ path: file() })
    }
    await fs.rm(file())
    h.scanOk = false
    await expect(knownFolders(data)).rejects.toMatchObject({ path: path.join(claude, 'projects') })
  })
})

describe('the files of Claude Code', () => {
  const inConfig = [
    '.credentials.json',
    'projects/p/a.jsonl',
    'backups/.claude.json.backup.1',
    'history.jsonl',
    'file-history/s/a@v1',
    'paste-cache/a.txt',
    'image-cache/s/1.png',
    'plans/a.md',
    'tasks/s/1.json',
    'debug/a.txt',
    'settings.json',
    // Beyond the review's list: the keys of live sessions, and what background ones were asked and said.
    'sessions/1.key',
    'daemon/control.key',
    'jobs/a/state.json',
    // Beyond it too: the keys of the editor connections, and the operator's own settings.
    'ide/1.lock',
    'settings.local.json',
    // An older name of `.claude.json`.
    '.config.json'
  ]

  it('`.claude.json` in the home folder, with its copies', async () => {
    const list = await privateFiles({ userData: data })
    expect(covers(list, path.join(root, '.claude.json'))).toBe(true)
    const copies = ['.claude.json.backup', '.claude.json.tmp.75.ab']
    for (const n of copies) await put(path.join(root, n))
    await put(path.join(root, 'notes.json'))
    const later = await privateFiles({ userData: data })
    for (const n of copies) expect(covers(later, path.join(root, n)), n).toBe(true)
    expect(covers(later, path.join(root, 'notes.json'))).toBe(false)
  })

  it.each(inConfig)('%s, also before it exists', async (name) => {
    expect(covers(await privateFiles({ userData: data }), path.join(claude, name))).toBe(true)
  })

  it('the keychain of macOS, where its sign-in is, there or not', async () => {
    const list = await privateFiles({ userData: data })
    expect(covers(list, path.join(root, 'Library/Keychains/login.keychain-db'))).toBe(true)
    expect(covers(list, path.join(root, 'Library/Preferences/a.plist'))).toBe(false)
  })

  it('the copies of its settings and of its sign-in', async () => {
    const names = ['settings.json.bak', 'settings.json.bak.1791', '.credentials.json.tmp']
    for (const n of names) await put(path.join(claude, n))
    const list = await privateFiles({ userData: data })
    for (const n of names) expect(covers(list, path.join(claude, n)), n).toBe(true)
  })

  it('and not what holds instructions', async () => {
    const list = await privateFiles({ userData: data })
    for (const n of ['CLAUDE.md', 'rules/a.md', 'skills/a/SKILL.md', 'agents/a.md', 'plugins/a'])
      expect(covers(list, path.join(claude, n)), n).toBe(false)
  })

  it('in `CLAUDE_CONFIG_DIR` too, with the usual folder still closed', async () => {
    const configDir = path.join(root, 'elsewhere')
    await put(path.join(configDir, 'settings.json.bak'))
    const list = await privateFiles({ userData: data, configDir })
    for (const n of [...inConfig, '.claude.json', 'settings.json.bak'])
      expect(covers(list, path.join(configDir, n)), n).toBe(true)
    for (const n of inConfig) expect(covers(list, path.join(claude, n)), n).toBe(true)
  })

  it('by the real place too when the folder, or a file in it, is a link', async () => {
    const dot = path.join(root, 'dotfiles')
    await fs.rm(claude, { recursive: true })
    await put(path.join(dot, 'claude/history.jsonl'))
    const settings = await put(path.join(dot, 'work.json'))
    await fs.symlink(settings, path.join(dot, 'claude/settings.json'))
    await fs.symlink(path.join(dot, 'claude'), claude)
    const list = await privateFiles({ userData: data })
    for (const p of [path.join(dot, 'claude/history.jsonl'), settings])
      expect(covers(list, p), p).toBe(true)
  })
})

describe('the data folder of Harnu', () => {
  it('is closed whatever is in it, except the skills', async () => {
    for (const n of ['a-new-store.json', 'a new folder/x/y.json', '.hidden', 'skills/a/SKILL.md'])
      await put(path.join(data, n))
    const list = await privateFiles({ userData: data })
    const open = (await fs.readdir(data)).filter((n) => !covers(list, path.join(data, n)))
    expect(open).toEqual(['skills'])
    expect(covers(list, path.join(data, 'a new folder/x/y.json'))).toBe(true)
  })

  it('what a start itself writes is closed before it is there', async () => {
    const list = await privateFiles({ userData: data })
    for (const n of ['bot-sessions/b/r.json', 'bot-folders', 'scheduler-runs/a.jsonl'])
      expect(covers(list, path.join(data, n)), n).toBe(true)
  })
})

describe('a folder that cannot be listed', () => {
  it.each(['Harnu data', '.claude', '.'])('stops the start, and says which: %s', async (name) => {
    const at = path.join(root, name)
    failsAt(at, 'EACCES')
    await expect(privateFiles({ userData: data })).rejects.toMatchObject({ path: at })
  })

  it('a computer without Claude Code’s folder yet is no failure', async () => {
    await fs.rm(claude, { recursive: true })
    expect(covers(await privateFiles({ userData: data }), path.join(claude, 'projects/a'))).toBe(
      true
    )
  })
})
