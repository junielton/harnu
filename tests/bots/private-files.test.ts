/**
 * What no bot may read, as it is on the disk now (spec 2026-12-22-automations-p8-bots, S-10, AC-58): the
 * other bots' homes, Claude Code's private files and Harnu's data folder. That a start uses the list is in
 * `bot-sessions.test.ts`; that the rules hold against a real `claude` is the probe's job.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CredentialPath } from '../../src/main/mcp/credential-files'
import { endsWith, makePipe } from '../helpers/pipe'
import { mkRealTmp } from '../helpers/tmp'

const h = vi.hoisted(() => ({ folders: [] as string[], scanOk: true }))
vi.mock('../../src/main/fleet-model', () => ({
  getFleetFolders: async (): Promise<unknown[]> => h.folders.map((path) => ({ path })),
  lastScanOk: (): boolean => h.scanOk,
  fleetProjectsRoot: (): string => `${process.env.HOME}/.claude/projects`
}))

import {
  HOMES_LIMIT,
  homesOnDisk,
  knownFolders,
  privateFiles,
  TooManyFiles,
  TooManyHomes,
  Unlisted,
  WIDE_LIMIT
} from '../../src/main/bots/private-files'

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

  it('a link in a folder of bots closes nothing, wherever it leads', async () => {
    const own = await home(path.join(root, 'work/portal/.harnu/bots/ada'))
    const bots = path.dirname(own)
    // To a home, to a folder with a planted `bot.md`, to a folder of the project, to itself, to nowhere.
    const moved = await home(path.join(root, 'moved/eve'))
    await put(path.join(root, 'work/portal/src/bot.md'))
    for (const [name, to] of [
      ['eve', moved],
      ['src', path.join(root, 'work/portal/src')],
      ['me', own],
      ['nowhere', path.join(root, 'nowhere')]
    ])
      await fs.symlink(to, path.join(bots, name))
    expect(await homesOnDisk([path.join(root, 'work/portal')], own)).toEqual([])
    // Nor for a bot of another project: 2,000 of them, once, made its start fail.
    expect(await homesOnDisk([path.join(root, 'work/portal')], '/none')).toEqual([bots])
  })

  it('a folder of bots that is itself a link, or is behind one, closes nothing', async () => {
    const real = await home(path.join(root, 'tools/bin'))
    for (const [project, at] of [
      ['work/one', '.harnu/bots'],
      ['work/two', '.harnu']
    ]) {
      await fs.mkdir(path.join(root, project, path.dirname(at)), { recursive: true })
      const to = at === '.harnu' ? path.join(root, 'planted') : path.dirname(real)
      await fs.mkdir(path.join(root, 'planted/bots/x'), { recursive: true })
      await fs.symlink(to, path.join(root, project, at))
    }
    const projects = ['work/one', 'work/two'].map((p) => path.join(root, p))
    expect(await homesOnDisk(projects, '/none')).toEqual([])
  })

  it('more folders than bots can have been stop the bots of that project, and no other', async () => {
    const own = await home(path.join(root, 'work/portal/.harnu/bots/ada'))
    const bots = path.dirname(own)
    const project = path.join(root, 'work/portal')
    const many = Array.from({ length: HOMES_LIMIT + 1 }, (_, i) => path.join(bots, `x${i}`))
    for (const p of many) await fs.mkdir(p)
    await expect(homesOnDisk([project], own)).rejects.toBeInstanceOf(TooManyHomes)
    await expect(homesOnDisk([project], own)).rejects.toMatchObject({ path: bots })
    expect(await homesOnDisk([project], '/none')).toEqual([bots])
    // One that the store names is a bot, and does not count.
    expect(await homesOnDisk([project], own, [many[0]])).toHaveLength(many.length)
  })

  it('a folder on the way that cannot be opened closes the folder of bots by its name', async () => {
    const eve = await home(path.join(root, 'work/other/.harnu/bots/eve'))
    const harnu = path.join(root, 'work/other/.harnu')
    for (const at of [harnu, path.join(harnu, 'bots')])
      for (const mode of [0o000, 0o311]) {
        await fs.chmod(at, mode)
        const found = await homesOnDisk([path.join(root, 'work/other')], '/none')
        await fs.chmod(at, 0o755)
        expect(found, `${at} ${mode.toString(8)}`).toEqual([path.dirname(eve)])
      }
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

describe('the keys of SSH', () => {
  it('`~/.ssh` is closed, there or not, and commands may read the known servers and public keys', async () => {
    const ssh = path.join(root, '.ssh')
    for (const make of [false, true]) {
      const open = make ? ['id_ed25519.pub', 'known_hosts', 'known_hosts2'] : []
      if (make) for (const n of ['id_ed25519', 'id.pub.old', ...open]) await put(path.join(ssh, n))
      const list = await privateFiles({ userData: data })
      expect(covers(list, path.join(ssh, 'id_ed25519'))).toBe(true)
      expect(list.filter((p) => p.opens)).toEqual([{ path: ssh, kind: 'folder', opens: open }])
    }
  })

  it('and so is a key kept elsewhere, where a link leads', async () => {
    const key = await put(path.join(root, 'dotfiles/keys/work'))
    const known = await put(path.join(root, 'dotfiles/known'))
    const other = await put(path.join(root, 'dotfiles/keys/other'))
    await fs.mkdir(path.join(root, 'dotfiles/ssh'))
    await fs.symlink(path.join(root, 'dotfiles/ssh'), path.join(root, '.ssh'))
    await fs.symlink(key, path.join(root, '.ssh/id'))
    await fs.symlink(known, path.join(root, '.ssh/known_hosts'))
    await fs.symlink(path.join(root, 'gone'), path.join(root, '.ssh/broken'))
    const list = await privateFiles({ userData: data })
    for (const p of [key, known, path.join(root, 'dotfiles/ssh/x')])
      expect(covers(list, p), p).toBe(true)
    expect(covers(list, other)).toBe(false)
    expect(list.filter((p) => p.opens)).toEqual(
      ['.ssh', 'dotfiles/ssh'].map((n) => ({
        path: path.join(root, n),
        kind: 'folder',
        opens: []
      }))
    )
  })

  it('and so is where a link in a subfolder of it leads, a file or a whole folder', async () => {
    const file = await put(path.join(root, 'dotfiles/one'))
    const inFolder = await put(path.join(root, 'dotfiles/keys/deep/work'))
    const other = await put(path.join(root, 'dotfiles/other'))
    await fs.mkdir(path.join(root, '.ssh/a/b'), { recursive: true })
    await fs.symlink(file, path.join(root, '.ssh/a/b/one'))
    await fs.symlink(path.join(root, 'dotfiles/keys'), path.join(root, '.ssh/a/keys'))
    // A loop, and a way back into the folder itself, end nothing and add nothing.
    await fs.symlink(path.join(root, '.ssh'), path.join(root, '.ssh/a/b/up'))
    const list = await privateFiles({ userData: data })
    for (const p of [file, inFolder]) expect(covers(list, p), p).toBe(true)
    expect(covers(list, other)).toBe(false)
    expect(list).toContainEqual({ path: path.join(root, 'dotfiles/keys'), kind: 'folder' })
  })

  it('a link to a folder the bot needs closes the private keys in it, not the folder', async () => {
    const project = path.join(root, 'work/project')
    const key = await put(path.join(project, 'deploy'), '-----BEGIN OPENSSH PRIVATE KEY-----\n')
    const code = await put(path.join(project, 'src/a.ts'))
    const readme = await put(path.join(project, 'README.md'))
    await fs.mkdir(path.join(root, '.ssh'))
    for (const [name, to] of [
      ['project', project],
      ['above', path.dirname(project)],
      ['home', root]
    ])
      await fs.symlink(to, path.join(root, '.ssh', name))
    const list = await privateFiles({ userData: data, needs: [project] })
    expect(covers(list, key)).toBe(true)
    for (const p of [code, readme, project, root]) expect(covers(list, p), p).toBe(false)
  })

  const PEM = '-----BEGIN OPENSSH PRIVATE KEY-----\n'
  /** `~/.ssh` with `count` links to `to`. */
  const linked = async (to: string, count = 1): Promise<void> => {
    await fs.mkdir(path.join(root, '.ssh'), { recursive: true })
    for (let i = 0; i < count; i++) await fs.symlink(to, path.join(root, `.ssh/l${i}`))
  }

  it.each(['.', '.claude', 'conf', 'Harnu data', 'Harnu data/bot-skills'])(
    'a link to `%s`, which every session needs, closes only the keys in it',
    async (name) => {
      const at = path.join(root, name)
      const key = await put(path.join(at, 'deploy'), PEM)
      const code = await put(path.join(root, 'Harnu data/bot-skills/a/SKILL.md'))
      await linked(at)
      const configDir = path.join(root, 'conf')
      const list = await privateFiles({ userData: data, configDir })
      expect(covers(list, key)).toBe(true)
      for (const p of [at, code]) expect(covers(list, p), p).toBe(false)
    }
  )

  it('a link to the home folder does not close it, also with everything else elsewhere', async () => {
    const me = path.join(root, 'me')
    await linked(me)
    await fs.mkdir(me)
    await fs.rename(path.join(root, '.ssh'), path.join(me, '.ssh'))
    await fs.symlink(claude, path.join(me, '.claude'))
    process.env.HOME = me
    expect(covers(await privateFiles({ userData: data }), path.join(me, 'x'))).toBe(false)
  })

  it('a link to where the sandbox keeps its own files does not close it', async () => {
    const uid = process.getuid!()
    await linked(root)
    for (const at of [`/tmp/claude-${uid}`, '/private/tmp/claude']) {
      vi.spyOn(fs, 'realpath').mockImplementation((async (p: string) =>
        p.endsWith('/l0') ? at : p) as never)
      const stats = await fs.stat(root)
      const stat = fs.stat.bind(fs)
      vi.spyOn(fs, 'stat').mockImplementation((async (p: string) =>
        p === at ? stats : stat(p)) as never)
      expect(covers(await privateFiles({ userData: data }), at)).toBe(false)
      vi.restoreAllMocks()
    }
  })

  it('a link to `/` does not close the computer', async () => {
    await linked('/')
    const list = await privateFiles({ userData: data })
    expect(list.filter((p) => p.path === '/')).toEqual([])
  })

  it('in a folder the bot needs, a key counts by how the file starts, whatever its size', async () => {
    const at = path.join(root, 'work')
    const long = 'x'.repeat(2 * 1024 * 1024)
    const keys = [
      await put(path.join(at, 'pem'), PEM),
      await put(path.join(at, 'long'), PEM + long),
      await put(path.join(at, 'after-certificates'), 'x'.repeat(60_000) + PEM),
      await put(path.join(at, 'putty.ppk'), 'PuTTY-User-Key-File-3: ssh-ed25519\n')
    ]
    const others = [
      await put(path.join(at, 'README.md')),
      await put(path.join(at, 'empty'), ''),
      // Documented: a key so far into a file is not found.
      await put(path.join(at, 'log'), long + PEM)
    ]
    await linked(at)
    // One that cannot be read counts as a key; one that went away since the folder was listed does not.
    const failing = { closed: 'EACCES', gone: 'ENOENT' }
    for (const n of Object.keys(failing)) await put(path.join(at, n))
    keys.push(path.join(at, 'closed'))
    others.push(path.join(at, 'gone'))
    const open = fs.open.bind(fs)
    vi.spyOn(fs, 'open').mockImplementation(async (p, ...more) => {
      const code = failing[path.basename(String(p)) as keyof typeof failing]
      if (code) throw Object.assign(new Error(code), { code })
      return open(p, ...more)
    })
    const list = await privateFiles({ userData: data, needs: [at] })
    for (const p of keys) expect(covers(list, p), p).toBe(true)
    for (const p of others) expect(covers(list, p), p).toBe(false)
  })

  it('a folder the bot needs is looked at once, a few files at a time', async () => {
    const at = path.join(root, 'work')
    for (let i = 0; i < 60; i++) await put(path.join(at, `f${i}`))
    await linked(at, 5)
    const open = fs.open.bind(fs)
    const read: string[] = []
    let now = 0
    let most = 0
    vi.spyOn(fs, 'open').mockImplementation(async (p, ...more) => {
      read.push(String(p))
      most = Math.max(most, ++now)
      const file = await open(p, ...more)
      const close = file.close.bind(file)
      file.close = async () => (now--, close())
      return file
    })
    await privateFiles({ userData: data, needs: [at] })
    expect(read.filter((p) => p.startsWith(at)).length).toBe(60)
    expect(most).toBeLessThanOrEqual(16)
    expect(now).toBe(0)
  })

  it('one with more files than Harnu looks at, or that it cannot list, stops the start and is named', async () => {
    const at = path.join(root, 'work')
    await put(path.join(at, 'a'))
    // The link is named as the operator knows it, also when `~/.ssh` is itself a link.
    await linked(at)
    await fs.rename(path.join(root, '.ssh'), path.join(root, 'dotssh'))
    await fs.symlink(path.join(root, 'dotssh'), path.join(root, '.ssh'))
    const start = (): Promise<unknown> => privateFiles({ userData: data, needs: [at] })
    const readdir = fs.readdir.bind(fs)
    let count = WIDE_LIMIT
    vi.spyOn(fs, 'readdir').mockImplementation((async (p: string, ...more: never[]) => {
      const found = await (readdir as (...a: unknown[]) => Promise<unknown[]>)(p, ...more)
      return p === at ? Array.from({ length: count }, () => found[0]) : found
    }) as never)
    await expect(start()).resolves.toBeDefined()
    count++
    const failed = await start().catch((e: unknown) => e)
    expect(failed).toBeInstanceOf(TooManyFiles)
    expect(failed).toMatchObject({ path: at, link: path.join(root, '.ssh/l0') })
    vi.restoreAllMocks()
    failsAt(at, 'EACCES')
    await expect(start()).rejects.toEqual(new Unlisted(at))
  })

  it.each(['work/a', '.ssh/a.pub'])(
    '`%s` swapped for a pipe during the look does not hold it up, and is not listed',
    async (name) => {
      const at = path.join(root, name)
      await linked(path.dirname(await put(path.join(root, 'work/b'))))
      await put(at)
      let swapped = false
      const swap = async (p: unknown): Promise<void> => {
        if (p !== at || swapped) return
        swapped = true
        await makePipe(at)
      }
      const [open, lstat] = [fs.open.bind(fs), fs.lstat.bind(fs)]
      vi.spyOn(fs, 'open').mockImplementation(async (p, ...more) => {
        await swap(p)
        return open(p, ...more)
      })
      vi.spyOn(fs, 'lstat').mockImplementation((async (p: string) => {
        const stats = await lstat(p)
        await swap(p)
        return stats
      }) as never)
      const look = privateFiles({ userData: data, needs: [path.join(root, 'work')] })
      const list = await endsWith(look, [at])
      expect(swapped).toBe(true)
      expect(list).not.toBe('hangs')
      const all = list as Exclude<typeof list, 'hangs'>
      expect(all.filter((p) => p.path === at || p.opens?.length)).toEqual([])
    }
  )

  it('a file swapped for a link during the look is not listed: the sandbox would close what it leads to', async () => {
    const at = await put(path.join(root, 'work/a'))
    await linked(path.dirname(at))
    const other = await put(path.join(root, 'elsewhere/key'), PEM)
    const open = fs.open.bind(fs)
    vi.spyOn(fs, 'open').mockImplementation(async (p, ...more) => {
      if (p === at) {
        await fs.rm(at)
        await fs.symlink(other, at)
      }
      return open(p, ...more)
    })
    const list = await privateFiles({ userData: data, needs: [path.dirname(at)] })
    expect((await fs.lstat(at)).isSymbolicLink()).toBe(true)
    expect(covers(list, at)).toBe(false)
  })

  it('a link that a bot may have made, on the way of one in `~/.ssh`, is not followed', async () => {
    const programs = path.join(root, 'bin')
    await put(path.join(programs, 'keys/cat'))
    const project = path.join(root, 'work/project')
    await fs.mkdir(project, { recursive: true })
    await fs.symlink(programs, path.join(project, 'made'))
    for (const to of ['made', 'made/keys']) {
      await linked(path.join(project, to))
      const look = (mayWrite: string[]): Promise<CredentialPath[]> =>
        privateFiles({ userData: data, mayWrite })
      const cat = path.join(programs, 'keys/cat')
      expect(covers(await look([]), cat), to).toBe(true)
      for (const at of [project, project.toUpperCase()])
        if (at === project || process.platform === 'darwin')
          expect(covers(await look([at]), cat), at).toBe(false)
      await fs.rm(path.join(root, '.ssh'), { recursive: true })
    }
  })

  it('`..` after a link in the target of a link goes up from where that link leads', async () => {
    const key = await put(path.join(root, 'vault/work/id'))
    await fs.mkdir(path.join(root, 'vault/2026'))
    await fs.mkdir(path.join(root, 'keys'))
    await fs.symlink('../vault/2026', path.join(root, 'keys/current'))
    for (const to of ['../keys/current/../work/id', `${root}/keys/./current/../work/id`]) {
      await linked(to)
      const list = await privateFiles({ userData: data })
      expect(covers(list, key), to).toBe(true)
      // A link that a bot may have made is still seen on such a way.
      const made = await privateFiles({ userData: data, mayWrite: [path.join(root, 'keys')] })
      expect(covers(made, key), to).toBe(false)
      await fs.rm(path.join(root, '.ssh'), { recursive: true })
    }
  })

  it('nor one where the sandbox lets every command write', async () => {
    const programs = path.dirname(await put(path.join(root, 'bin/cat')))
    const temp = path.join(await fs.realpath('/tmp'), `claude-${process.getuid!()}`)
    await linked(path.join(temp, 'keys'))
    const stats = { folder: await fs.lstat(root), link: await fs.lstat(path.join(root, '.ssh/l0')) }
    const [lstat, readlink, realpath] = [
      fs.lstat.bind(fs),
      fs.readlink.bind(fs),
      fs.realpath.bind(fs)
    ]
    vi.spyOn(fs, 'lstat').mockImplementation((async (p: string) =>
      p === temp ? stats.folder : p === path.join(temp, 'keys') ? stats.link : lstat(p)) as never)
    vi.spyOn(fs, 'readlink').mockImplementation((async (p: string) =>
      p === path.join(temp, 'keys') ? programs : readlink(p)) as never)
    vi.spyOn(fs, 'realpath').mockImplementation((async (p: string) =>
      p.endsWith('/l0') ? programs : realpath(p)) as never)
    expect(covers(await privateFiles({ userData: data }), programs)).toBe(false)
  })

  it('with the home folder a project, the links of `~/.ssh` itself still close what they lead to', async () => {
    const key = await put(path.join(root, 'dotfiles/keys/work'))
    await fs.mkdir(path.join(root, '.ssh/a'), { recursive: true })
    await fs.symlink(path.dirname(key), path.join(root, '.ssh/a/keys'))
    await fs.rename(path.join(root, '.ssh'), path.join(root, 'dotfiles/ssh'))
    await fs.symlink(path.join(root, 'dotfiles/ssh'), path.join(root, '.ssh'))
    const list = await privateFiles({ userData: data, mayWrite: [root] })
    expect(covers(list, key)).toBe(true)
  })

  it('a name the sandbox would read as a pattern opens nothing, and other odd names do', async () => {
    const patterns = ['*.pub', 'b?.pub', 'c[X].pub', 'd[.pub', 'e].pub']
    const plain = ['f{X,Y}.pub', 'g\\X.pub', 'h X.pub']
    for (const n of [...patterns, ...plain]) await put(path.join(root, '.ssh', n))
    const list = await privateFiles({ userData: data })
    expect(list.flatMap((p) => p.opens ?? []).sort()).toEqual(plain)
  })

  it.each(['*', '?', '[', ']'])(
    'nothing is opened in a folder with %s in its path, where a link leads too',
    async (sign) => {
      const real = path.join(root, `dot${sign}files`)
      await put(path.join(real, 'a.pub'))
      await fs.symlink(real, path.join(root, '.ssh'))
      const opens = (await privateFiles({ userData: data })).filter((p) => p.opens)
      expect(opens).toEqual([
        { path: path.join(root, '.ssh'), kind: 'folder', opens: [] },
        { path: real, kind: 'folder', opens: [] }
      ])
    }
  )

  it.each(['a.pub', 'known_hosts', 'known_hosts2'])(
    '%s opens nothing when it is a link, a folder, a private key, or cannot be read',
    async (name) => {
      const at = path.join(root, '.ssh', name)
      const key = await put(path.join(root, 'elsewhere/key'))
      const opened = async (): Promise<unknown> =>
        (await privateFiles({ userData: data })).find((p) => p.opens)?.opens
      await put(at)
      expect(await opened()).toEqual([name])

      await fs.rm(at)
      await fs.symlink(key, at)
      expect(await opened()).toEqual([])
      expect(covers(await privateFiles({ userData: data }), key)).toBe(true)

      await fs.rm(at)
      await put(path.join(at, 'id'))
      expect(await opened()).toEqual([])

      await fs.rm(at, { recursive: true })
      await put(at, '-----BEGIN OPENSSH PRIVATE KEY-----\n')
      expect(await opened()).toEqual([])

      await put(at, 'PuTTY-User-Key-File-3: ssh-ed25519\n')
      expect(await opened()).toEqual([])

      await put(at)
      await fs.chmod(at, 0)
      expect(await opened()).toEqual([])
    }
  )
})

describe('the data folder of Harnu', () => {
  it("is closed whatever is in it, except the skills of bots' sessions", async () => {
    for (const n of [
      'a-new-store.json',
      'a new folder/x/y.json',
      '.hidden',
      'bot-skills/a/SKILL.md'
    ])
      await put(path.join(data, n))
    const list = await privateFiles({ userData: data })
    const open = (await fs.readdir(data)).filter((n) => !covers(list, path.join(data, n)))
    expect(open).toEqual(['bot-skills'])
    expect(covers(list, path.join(data, 'a new folder/x/y.json'))).toBe(true)
  })

  it('what a start itself writes is closed before it is there', async () => {
    const list = await privateFiles({ userData: data })
    for (const n of [
      'bot-sessions/b/r.json',
      'bot-folders',
      'scheduler-runs/a.jsonl',
      'bot-gates/a.json',
      // The skills of other sessions: with the doc-reader on, a file there holds the token of the Hook Bridge.
      'skills/1a/harnu/hooks/hooks.json'
    ])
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
