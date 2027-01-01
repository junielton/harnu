/**
 * "Keep artifacts local" (spec docs/specs/2026-12-30-artifacts, S-7: AC-43 to AC-46 and AC-70).
 *
 * Everything runs on the real path: the IPC handlers main registers, the real Claude adapter behind
 * the registry, real files in temporary folders, real git repos and the real `createWorktree`.
 * Nothing here touches the settings of this machine or of this repo.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { promises as fs, readdirSync, readFileSync, statSync } from 'node:fs'
import * as path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const h = vi.hoisted(() => ({
  userDataDir: '',
  handlers: new Map<string, (event: unknown, args: unknown) => unknown>()
}))

vi.mock('electron', () => ({
  app: { getPath: (): string => h.userDataDir },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, args: unknown) => unknown): void => {
      h.handlers.set(channel, fn)
    }
  }
}))

import { adapterFor, resetAdaptersForTests } from '../src/main/adapter-registry'
import {
  inheritKeepLocal,
  keepLocalState,
  registerArtifactIpc,
  setKeepLocal
} from '../src/main/artifacts/ipc'
import { withSettingsLock } from '../src/main/claude-settings'
import { createWorktree } from '../src/main/worktree-ipc'
import type { KeepLocalResult, KeepLocalState } from '../src/shared/agent-adapter'
import { BARE_MANIFEST, createFakeAdapter } from './helpers/fake-adapter'
import { mkRealTmpAsync } from './helpers/tmp'

const run = promisify(execFile)

const APP_URL = 'app://index.html'
const DENY = ['Artifact', 'mcp__claude-artifacts']
const GUARDED = { enableArtifact: false, permissions: { deny: DENY } }

const temps: string[] = []
const locked: string[] = []
let stop: (() => void) | null = null

beforeEach(async () => {
  h.userDataDir = await tmp('keeplocal-data-')
  h.handlers.clear()
  resetAdaptersForTests()
  stop = registerArtifactIpc({
    dispatch: async () => undefined,
    openPage: async () => ({ ok: false, error: 'unused' }) as never,
    knownFolder: async () => true,
    trash: async () => undefined,
    send: () => undefined,
    isTrusted: (url) => url === APP_URL
  })
})

afterEach(async () => {
  stop?.()
  for (const dir of locked.splice(0)) await fs.chmod(dir, 0o755).catch(() => undefined)
  for (const dir of temps.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

async function tmp(prefix = 'keeplocal-'): Promise<string> {
  const dir = await mkRealTmpAsync(prefix)
  temps.push(dir)
  return dir
}

const git = (cwd: string, ...args: string[]): Promise<unknown> => run('git', ['-C', cwd, ...args])

async function repo(): Promise<string> {
  const main = path.join(await tmp(), 'example-web')
  await fs.mkdir(main, { recursive: true })
  await run('git', ['init', '-q', '-b', 'main', main])
  await git(main, 'config', 'user.email', 'dev@example.com')
  await git(main, 'config', 'user.name', 'Dev')
  await fs.writeFile(path.join(main, 'README.md'), '# example\n')
  await git(main, 'add', '-A')
  await git(main, 'commit', '-qm', 'init')
  return main
}

/** A worktree made outside Harnu: plain git, no Harnu code. */
async function plainWorktree(main: string, name: string): Promise<string> {
  const dir = path.join(path.dirname(main), name)
  await git(main, 'worktree', 'add', '-q', '-b', name, dir)
  return dir
}

const settingsFile = (dir: string): string => path.join(dir, '.claude', 'settings.local.json')

async function writeSettings(dir: string, content: unknown): Promise<string> {
  await fs.mkdir(path.join(dir, '.claude'), { recursive: true })
  const raw = typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`
  await fs.writeFile(settingsFile(dir), raw)
  return raw
}

const raw = (dir: string): Promise<string> => fs.readFile(settingsFile(dir), 'utf8')
const settings = async (dir: string): Promise<Record<string, unknown>> => JSON.parse(await raw(dir))
const exists = (p: string): Promise<boolean> =>
  fs.lstat(p).then(
    () => true,
    () => false
  )

/** This option's warnings only: a repo with no remote also warns about its base branch. */
const notBlocked = (warnings: string[]): string[] =>
  warnings.filter((w) => w.startsWith('Keep artifacts local'))

async function lock(dir: string): Promise<void> {
  locked.push(dir)
  await fs.chmod(dir, 0o555)
}

const invoke = <T>(channel: string, args: unknown, url = APP_URL): Promise<T> =>
  Promise.resolve(h.handlers.get(channel)!({ senderFrame: { url } }, args)) as Promise<T>

const read = (folder: string): Promise<KeepLocalState> =>
  invoke('artifacts:keepLocalRead', { folder })
const toggle = (folder: string, on: boolean): Promise<KeepLocalResult> =>
  invoke('artifacts:keepLocalSet', { folder, on })

describe('keep artifacts local', () => {
  it('on writes the keys and keeps unknown keys', async () => {
    const folder = await tmp()
    await writeSettings(folder, {
      zeta: 1,
      permissions: { allow: ['Bash(ls:*)'], deny: ['Read(./private/**)'], custom: true },
      alpha: { b: 2, a: 1 }
    })

    expect(await toggle(folder, true)).toEqual({ ok: true })

    const next = await settings(folder)
    expect(next).toEqual({
      zeta: 1,
      permissions: {
        allow: ['Bash(ls:*)'],
        deny: ['Read(./private/**)', 'Artifact', 'mcp__claude-artifacts'],
        custom: true
      },
      alpha: { b: 2, a: 1 },
      enableArtifact: false
    })
    expect(Object.keys(next)).toEqual(['zeta', 'permissions', 'alpha', 'enableArtifact'])
    expect(Object.keys(next.permissions as object)).toEqual(['allow', 'deny', 'custom'])
    expect(Object.keys(next.alpha as object)).toEqual(['b', 'a'])

    // A second time adds nothing and does not even rewrite the file.
    const once = await raw(folder)
    const before = (await fs.stat(settingsFile(folder))).ino
    expect(await toggle(folder, true)).toEqual({ ok: true })
    expect(await raw(folder)).toBe(once)
    expect((await fs.stat(settingsFile(folder))).ino).toBe(before)

    // With no file yet, it is created with the three values and nothing else.
    const bare = await tmp()
    expect(await toggle(bare, true)).toEqual({ ok: true })
    expect(await settings(bare)).toEqual(GUARDED)
  })

  it('off removes only what was added', async () => {
    const folder = await tmp()
    const original = {
      model: 'opus',
      permissions: {
        allow: ['Artifact'],
        deny: ['mcp__claude-artifacts__publish_version', 'Artifact(x)', 'Bash(rm:*)']
      },
      hooks: {}
    }
    await writeSettings(folder, original)
    await toggle(folder, true)
    expect((await read(folder)).on).toBe(true)

    expect(await toggle(folder, false)).toEqual({ ok: true })
    expect(await raw(folder)).toBe(`${JSON.stringify(original, null, 2)}\n`)
    expect((await read(folder)).on).toBe(false)

    // `enableArtifact: true` is not a value the toggle owns.
    const other = await tmp()
    await writeSettings(other, { enableArtifact: true, permissions: { deny: ['Artifact'] } })
    await toggle(other, false)
    expect(await settings(other)).toEqual({ enableArtifact: true, permissions: { deny: [] } })

    // Nothing to remove: no file appears.
    const bare = await tmp()
    expect(await toggle(bare, false)).toEqual({ ok: true })
    expect(await exists(path.join(bare, '.claude'))).toBe(false)

    // "On" only while all three are present.
    for (const partial of [
      { permissions: { deny: DENY } },
      { enableArtifact: true, permissions: { deny: DENY } },
      { enableArtifact: false, permissions: { deny: ['Artifact'] } },
      { enableArtifact: false, permissions: { deny: ['mcp__claude-artifacts'] } },
      { enableArtifact: false }
    ]) {
      await writeSettings(folder, partial)
      expect((await read(folder)).on, JSON.stringify(partial)).toBe(false)
    }
    await writeSettings(folder, GUARDED)
    expect((await read(folder)).on).toBe(true)
  })

  it('corrupt file is never overwritten', async () => {
    const main = await repo()
    const first = await plainWorktree(main, 'wt-a')
    const second = await plainWorktree(main, 'wt-b')

    for (const corrupt of [
      '{ not json',
      '[]',
      '{ "permissions": { "deny": "Artifact" } }',
      '{ "permissions": [] }'
    ]) {
      const good = await writeSettings(main, { keep: 'me' })
      await writeSettings(first, corrupt)
      for (const on of [true, false]) {
        expect(await toggle(main, on), corrupt).toEqual({
          ok: false,
          reason: 'unreadable',
          paths: [settingsFile(first)]
        })
      }
      expect(await raw(main), corrupt).toBe(good)
      expect(await raw(first), corrupt).toBe(corrupt)
      expect(await exists(settingsFile(second)), corrupt).toBe(false)
      expect((await read(main)).on).toBe(false)
    }

    // Each write is atomic: the file is replaced, never truncated in place.
    await fs.rm(path.join(first, '.claude'), { recursive: true })
    const old = await writeSettings(main, { keep: 'me' })
    const witness = path.join(main, '.claude', 'witness.json')
    await fs.link(settingsFile(main), witness)
    expect(await toggle(main, true)).toEqual({ ok: true })
    expect(await fs.readFile(witness, 'utf8')).toBe(old)
    expect(await settings(main)).toMatchObject({ keep: 'me', enableArtifact: false })
    expect((await fs.readdir(path.join(main, '.claude'))).sort()).toEqual([
      'settings.local.json',
      'witness.json'
    ])

    // A write that fails midway leaves the others done and names the checkouts left out.
    {
      const main2 = await repo()
      const first2 = await plainWorktree(main2, 'wt-a')
      const second2 = await plainWorktree(main2, 'wt-b')
      await fs.mkdir(path.join(first2, '.claude'))
      await lock(path.join(first2, '.claude'))

      expect(await toggle(main2, true)).toEqual({
        ok: false,
        reason: 'write-failed',
        paths: [first2]
      })
      expect(await settings(main2)).toEqual(GUARDED)
      expect(await settings(second2)).toEqual(GUARDED)
      expect((await read(main2)).on).toBe(false)
    }
  })

  it('never reads or writes through a link that leaves its place', async () => {
    const outside = await tmp('keeplocal-outside-')
    const target = path.join(outside, 'target.json')
    await fs.writeFile(target, '{ "mine": true }\n')

    // The settings file, the `.claude` directory, and a link to nowhere.
    const byFile = await tmp()
    await fs.mkdir(path.join(byFile, '.claude'))
    await fs.symlink(target, settingsFile(byFile))
    const byDir = await tmp()
    await fs.writeFile(path.join(outside, 'settings.local.json'), '{}\n')
    await fs.symlink(outside, path.join(byDir, '.claude'))
    const dangling = await tmp()
    await fs.mkdir(path.join(dangling, '.claude'))
    await fs.symlink(path.join(outside, 'missing.json'), settingsFile(dangling))
    // A link inside the project that names another file of it.
    const inside = await tmp()
    await fs.mkdir(path.join(inside, '.claude'))
    await fs.writeFile(path.join(inside, 'package.json'), '{ "name": "example-web" }\n')
    await fs.symlink('../package.json', settingsFile(inside))

    for (const folder of [byFile, byDir, dangling, inside]) {
      expect(await toggle(folder, true)).toEqual({
        ok: false,
        reason: 'unreadable',
        paths: [settingsFile(folder)]
      })
    }
    expect(await fs.readFile(target, 'utf8')).toBe('{ "mine": true }\n')
    expect(await fs.readFile(path.join(outside, 'settings.local.json'), 'utf8')).toBe('{}\n')
    expect(await exists(path.join(outside, 'missing.json'))).toBe(false)
    expect(await fs.readFile(path.join(inside, 'package.json'), 'utf8')).toBe(
      '{ "name": "example-web" }\n'
    )

    // A worktree whose file links to the main checkout's is the same file: written once, link kept.
    const main = await repo()
    const linked = await plainWorktree(main, 'wt-a')
    await writeSettings(main, {})
    await fs.mkdir(path.join(linked, '.claude'))
    await fs.symlink(settingsFile(main), settingsFile(linked))
    expect(await toggle(main, true)).toEqual({ ok: true })
    expect((await fs.lstat(settingsFile(linked))).isSymbolicLink()).toBe(true)
    expect(await settings(main)).toEqual(GUARDED)
    expect((await read(linked)).on).toBe(true)
  })

  it('repo scope covers existing and new worktrees', async () => {
    const main = await repo()
    const existing = await plainWorktree(main, 'wt-a')
    const gone = await plainWorktree(main, 'wt-gone')
    await fs.rm(gone, { recursive: true })

    // Turned on from a worktree: the main checkout and every existing worktree get it.
    expect(await toggle(existing, true)).toEqual({ ok: true })
    expect(await settings(main)).toEqual(GUARDED)
    expect(await settings(existing)).toEqual(GUARDED)
    expect(await exists(gone)).toBe(false)
    expect((await read(main)).on).toBe(true)

    // A worktree Harnu creates is born with it.
    const born = await createWorktree(main, 'feat/born')
    expect(await settings(born.path)).toEqual(GUARDED)
    expect(notBlocked(born.warnings)).toEqual([])
    expect((await read(born.path)).on).toBe(true)

    // One made outside Harnu is not, so the item reads off until turned on again.
    const outsider = await plainWorktree(main, 'wt-outside')
    expect((await read(main)).on).toBe(false)
    expect(await toggle(main, true)).toEqual({ ok: true })
    expect(await settings(outsider)).toEqual(GUARDED)
    expect((await read(main)).on).toBe(true)

    // The main checkout is the source of truth: with it off, or with two of the three, nothing is copied.
    await toggle(main, false)
    const plain = await createWorktree(main, 'feat/plain')
    expect(await exists(settingsFile(plain.path))).toBe(false)
    await writeSettings(main, { enableArtifact: false, permissions: { deny: ['Artifact'] } })
    const partial = await createWorktree(main, 'feat/partial')
    expect(await exists(settingsFile(partial.path))).toBe(false)

    // A repo whose seed step links the file into each worktree is blocked through that link: no warning.
    {
      const main2 = await repo()
      await writeSettings(main2, GUARDED)
      await fs.writeFile(
        path.join(main2, 'WORKTREE.md'),
        '---\nseed:\n  link:\n    - .claude/settings.local.json\n---\n'
      )
      const linked = await createWorktree(main2, 'feat/linked')
      expect((await fs.lstat(settingsFile(linked.path))).isSymbolicLink()).toBe(true)
      expect(notBlocked(linked.warnings)).toEqual([])
      expect((await read(main2)).on).toBe(true)
    }

    // A new worktree that cannot be written is kept, with a warning.
    {
      // A tracked file that does not parse arrives with the checkout.
      const main2 = await repo()
      await writeSettings(main2, '{ broken')
      await git(main2, 'add', '-f', '.claude/settings.local.json')
      await git(main2, 'commit', '-qm', 'broken settings')
      await writeSettings(main2, GUARDED)

      const broken = await createWorktree(main2, 'feat/broken')
      expect(await raw(broken.path)).toBe('{ broken')
      expect(notBlocked(broken.warnings)).toEqual([
        expect.stringContaining('publishing is not blocked in')
      ])
      expect(notBlocked(broken.warnings)[0]).toContain(broken.path)
      expect((await read(main2)).on).toBe(false)

      // A write that fails: the repo's own setup step leaves `.claude` read-only.
      const other = await repo()
      await writeSettings(other, GUARDED)
      await fs.writeFile(
        path.join(other, 'WORKTREE.md'),
        '---\nsetup:\n  - mkdir -p .claude && chmod 555 .claude\n---\n'
      )
      const sealed = await createWorktree(other, 'feat/sealed')
      locked.push(path.join(sealed.path, '.claude'))
      expect(await exists(sealed.path)).toBe(true)
      expect(await exists(settingsFile(sealed.path))).toBe(false)
      expect(notBlocked(sealed.warnings)).toEqual([
        expect.stringContaining('publishing is not blocked in')
      ])
      expect((await read(other)).on).toBe(false)
    }
  })

  it('provided by the adapter', async () => {
    const folder = await tmp()
    expect(await read(folder)).toEqual({ available: true, on: false, clients: ['Claude Code'] })

    // Only an adapter with both methods counts, and its name is the one shown.
    const none = createFakeAdapter(BARE_MANIFEST)
    const both = createFakeAdapter(BARE_MANIFEST, { cloudPublishGuard: true })
    expect(await keepLocalState(folder, [none])).toEqual({
      available: false,
      on: false,
      clients: []
    })
    expect(await keepLocalState(folder, [none, both])).toEqual({
      available: true,
      on: false,
      clients: ['Fake agent']
    })
    expect(await setKeepLocal(folder, true, [none, both])).toEqual({ ok: true })
    expect(both.calls.map((c) => c.command)).toContain('setCloudPublishGuard')
    for (const method of ['readCloudPublishGuard', 'setCloudPublishGuard'] as const) {
      const half = createFakeAdapter(BARE_MANIFEST, { cloudPublishGuard: true })
      delete half[method]
      expect((await keepLocalState(folder, [half])).available, method).toBe(false)
    }

    // The registry is what the IPC asks: without the methods there is no option and nothing is written.
    const claude = adapterFor()
    claude.readCloudPublishGuard = undefined
    claude.setCloudPublishGuard = undefined
    expect(await read(folder)).toEqual({ available: false, on: false, clients: [] })
    expect((await toggle(folder, true)).ok).toBe(false)
    expect(await exists(path.join(folder, '.claude'))).toBe(false)

    // The values belong to one CLI: only its adapter spells them.
    const src = path.resolve(__dirname, '../src')
    const providers = path.join(src, 'main/providers') + path.sep
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const p = path.join(dir, name)
        return statSync(p).isDirectory() ? walk(p) : [p]
      })
    for (const literal of ['enableArtifact', 'mcp__claude-artifacts']) {
      const holders = walk(src).filter((f) => readFileSync(f, 'utf8').includes(literal))
      expect(
        holders.some((f) => f.startsWith(providers)),
        literal
      ).toBe(true)
      expect(
        holders.filter((f) => !f.startsWith(providers)),
        literal
      ).toEqual([])
    }
  })

  it('writes only for the app and only into a folder that exists', async () => {
    const folder = await tmp()
    expect(
      await invoke('artifacts:keepLocalSet', { folder, on: true }, 'https://example.com')
    ).toEqual({ ok: false, error: 'NOT_THE_APP' })
    for (const args of [{}, { folder }, { folder, on: 'yes' }, { folder: 7, on: true }]) {
      expect((await invoke<KeepLocalResult>('artifacts:keepLocalSet', args)).ok).toBe(false)
    }
    expect(await exists(path.join(folder, '.claude'))).toBe(false)

    const missing = path.join(folder, 'nope')
    expect((await toggle(missing, true)).ok).toBe(false)
    expect(await exists(missing)).toBe(false)
  })

  it('the file it writes does not make a checkout look new', async () => {
    // This machine may already ignore the file for every repo: read no global git config.
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
    vi.stubEnv('XDG_CONFIG_HOME', await tmp('keeplocal-xdg-'))
    const rule = '/.claude/settings.local.json'
    const excludeFile = (main: string): string => path.join(main, '.git', 'info', 'exclude')
    const rules = async (main: string): Promise<string[]> =>
      (await fs.readFile(excludeFile(main), 'utf8').catch(() => ''))
        .split('\n')
        .filter((l) => l === rule)
    const status = async (dir: string): Promise<string> =>
      (
        await run('git', ['-C', dir, 'status', '--porcelain', '--untracked-files=all'])
      ).stdout.toString()

    // Neither ignored nor tracked: excluded once, for every checkout, old and new.
    const main = await repo()
    const older = await plainWorktree(main, 'older')
    expect(await toggle(main, true)).toEqual({ ok: true })
    expect(await rules(main)).toHaveLength(1)
    expect(await status(main)).toBe('')
    expect(await status(older)).toBe('')
    const added = await createWorktree(main, 'wave-2')
    expect(await status(added.path)).toBe('')
    // Turning it off leaves the line; turning it on again does not repeat it.
    await toggle(main, false)
    expect(await rules(main)).toHaveLength(1)
    await toggle(main, true)
    expect(await rules(main)).toHaveLength(1)
    await expect(fs.stat(path.join(main, '.gitignore'))).rejects.toThrow()

    // Already ignored: the exclude file is not touched.
    const ignoring = await repo()
    await fs.writeFile(path.join(ignoring, '.gitignore'), '.claude/settings.local.json\n')
    await toggle(ignoring, true)
    expect(await rules(ignoring)).toEqual([])

    // Tracked: written all the same, shows as a change, no exclude line.
    const tracking = await repo()
    await writeSettings(tracking, { model: 'opus' })
    await git(tracking, 'add', '-f', '.claude/settings.local.json')
    await git(tracking, 'commit', '-qm', 'settings')
    expect(await toggle(tracking, true)).toEqual({ ok: true })
    expect(await settings(tracking)).toMatchObject(GUARDED)
    expect(await rules(tracking)).toEqual([])
    expect(await status(tracking)).toContain(' M .claude/settings.local.json')

    // An exclude that cannot be written never stops the option.
    const stuck = await repo()
    await fs.rm(excludeFile(stuck), { force: true })
    await fs.mkdir(excludeFile(stuck), { recursive: true })
    expect(await toggle(stuck, true)).toEqual({ ok: true })
    expect(await settings(stuck)).toEqual(GUARDED)

    // Turning it off writes no exclude line.
    const off = await repo()
    await writeSettings(off, { model: 'opus', enableArtifact: false })
    expect(await toggle(off, false)).toEqual({ ok: true })
    expect(await settings(off)).toEqual({ model: 'opus' })
    expect(await rules(off)).toEqual([])
  })

  /** A repo whose git directory does not sit in its checkout, with one linked worktree. */
  async function detachedRepo(
    kind: 'submodule' | 'separate-git-dir'
  ): Promise<{ main: string; linked: string; gitDir: string }> {
    const root = await tmp()
    let main: string
    let gitDir: string
    if (kind === 'submodule') {
      const lib = await repo()
      const parent = await repo()
      await git(parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'sub')
      main = path.join(parent, 'sub')
      gitDir = path.join(parent, '.git', 'modules', 'sub')
      await git(main, 'config', 'user.email', 'dev@example.com')
      await git(main, 'config', 'user.name', 'Dev')
    } else {
      main = path.join(root, 'checkout')
      gitDir = path.join(root, 'store', 'repo.git')
      await fs.mkdir(path.dirname(gitDir), { recursive: true })
      await run('git', ['init', '-q', '-b', 'main', `--separate-git-dir=${gitDir}`, main])
      await git(main, 'config', 'user.email', 'dev@example.com')
      await git(main, 'config', 'user.name', 'Dev')
      await git(main, 'commit', '-qm', 'init', '--allow-empty')
    }
    const linked = path.join(root, 'linked')
    await git(main, 'worktree', 'add', '-q', '-b', 'linked', linked)
    return { main, linked, gitDir }
  }

  const clear = async (...dirs: string[]): Promise<void> => {
    for (const dir of dirs) await fs.rm(path.join(dir, '.claude'), { recursive: true, force: true })
  }

  it('finds the main checkout of a submodule from anywhere in the repo', async () => {
    const { main, linked } = await detachedRepo('submodule')
    const sub = path.join(main, 'packages')
    await fs.mkdir(sub, { recursive: true })
    for (const from of [main, linked, sub]) {
      await clear(main, linked)
      expect(await toggle(from, true), from).toEqual({ ok: true })
      expect(await settings(main), from).toEqual(GUARDED)
      expect(await settings(linked), from).toEqual(GUARDED)
      expect((await read(from)).on, from).toBe(true)
      await fs.rm(settingsFile(main))
      expect((await read(from)).on, from).toBe(false)
    }
    // A new worktree asked for from a linked one still gets what the main checkout has.
    await toggle(main, true)
    await clear(linked)
    expect(await settings((await createWorktree(linked, 'feat/sub-born')).path)).toEqual(GUARDED)
    // The shelved restore goes through the same function, with a checkout of its own.
    await clear(linked)
    expect(await inheritKeepLocal(linked, linked)).toBeNull()
    expect(await settings(linked)).toEqual(GUARDED)
  })

  it('never reads "on" where the main checkout cannot be found', async () => {
    const { main, linked, gitDir } = await detachedRepo('separate-git-dir')

    // Git keeps no record of it: from a linked worktree it is left out, and said so.
    expect(await toggle(linked, true)).toEqual({
      ok: false,
      reason: 'write-failed',
      paths: [gitDir]
    })
    expect(await settings(linked)).toEqual(GUARDED)
    expect(await exists(path.join(main, '.claude'))).toBe(false)
    expect((await read(linked)).on).toBe(false)
    expect(await toggle(linked, false)).toMatchObject({ ok: false, paths: [gitDir] })

    // From the main checkout and from inside it, it is found and the whole repo is covered.
    const sub = path.join(main, 'packages')
    await fs.mkdir(sub, { recursive: true })
    for (const from of [main, sub]) {
      await clear(main, linked)
      expect(await toggle(from, true), from).toEqual({ ok: true })
      expect(await settings(main), from).toEqual(GUARDED)
      expect((await read(from)).on, from).toBe(true)
    }

    // A worktree asked for from a linked one gets what the others have, since main cannot be asked.
    expect(await settings((await createWorktree(linked, 'feat/sep-born')).path)).toEqual(GUARDED)
  })

  it('keeps a bare repository working', async () => {
    const src = await repo()
    const bare = path.join(await tmp(), 'project.git')
    await run('git', ['clone', '-q', '--bare', src, bare])
    const a = path.join(path.dirname(bare), 'a')
    const b = path.join(path.dirname(bare), 'b')
    await git(bare, 'worktree', 'add', '-q', '-b', 'a', a)
    await git(bare, 'worktree', 'add', '-q', '-b', 'b', b)
    for (const from of [a, bare]) {
      await clear(a, b)
      expect(await toggle(from, true), from).toEqual({ ok: true })
      expect(await settings(a)).toEqual(GUARDED)
      expect(await settings(b)).toEqual(GUARDED)
      expect((await read(from)).on, from).toBe(true)
    }
    // Nothing is written beside the repository.
    expect(await exists(path.join(path.dirname(bare), '.claude'))).toBe(false)
    expect(await exists(path.join(bare, '.claude'))).toBe(false)
    await clear(b)
    expect(await inheritKeepLocal(bare, b)).toBeNull()
    expect(await settings(b)).toEqual(GUARDED)
  })

  it('keeps the mode of the file it rewrites', async () => {
    const folder = await tmp()
    await writeSettings(folder, { model: 'opus' })
    await fs.chmod(settingsFile(folder), 0o600)
    await toggle(folder, true)
    expect((await fs.stat(settingsFile(folder))).mode & 0o777).toBe(0o600)
    await toggle(folder, false)
    expect((await fs.stat(settingsFile(folder))).mode & 0o777).toBe(0o600)
  })

  it('keeps a change another writer makes while it waits for the lock', async () => {
    const folder = await tmp()
    await writeSettings(folder, { model: 'opus' })
    let release = (): void => {}
    const gate = new Promise<void>((r) => (release = r))
    const held = withSettingsLock(settingsFile(folder), async () => {
      await gate
      await writeSettings(folder, { model: 'opus', theirs: true })
    })
    const toggled = toggle(folder, true)
    await new Promise((r) => setTimeout(r, 300))
    release()
    await held
    expect(await toggled).toEqual({ ok: true })
    expect(await settings(folder)).toMatchObject({ theirs: true, enableArtifact: false })
  })

  it('writes nothing in a bare repository with no worktree, and never reads "on" there', async () => {
    const src = await repo()
    const bare = path.join(await tmp(), 'project.git')
    await run('git', ['clone', '-q', '--bare', src, bare])

    expect(await toggle(bare, true)).toEqual({ ok: false, reason: 'unavailable', paths: [bare] })
    expect(await exists(path.join(bare, '.claude'))).toBe(false)
    expect((await read(bare)).on).toBe(false)
    // Nothing to remove either.
    expect(await toggle(bare, false)).toEqual({ ok: true })
    // Its first worktree has nothing to inherit, and no warning to show.
    const born = await createWorktree(bare, 'feat/first')
    expect(notBlocked(born.warnings)).toEqual([])
    expect((await read(bare)).on).toBe(false)
  })

  it('does not take a repository git cannot read for a plain folder', async () => {
    const folder = await tmp()
    await fs.writeFile(path.join(folder, '.git'), 'gitdir: /nowhere/at/all\n')
    await writeSettings(folder, GUARDED)
    expect((await read(folder)).on).toBe(false)
    await fs.rm(path.join(folder, '.claude'), { recursive: true })
    await expect(toggle(folder, true)).rejects.toThrow('git cannot read')
    expect(await exists(path.join(folder, '.claude'))).toBe(false)
  })

  it('writes nothing into a folder the git directory names that is not its checkout', async () => {
    const main = await repo()
    const linked = await plainWorktree(main, 'linked')
    const other = await repo()
    await git(main, 'config', 'core.worktree', other)

    const result = await toggle(linked, true)
    expect(result).toEqual({
      ok: false,
      reason: 'write-failed',
      paths: [path.join(main, '.git')]
    })
    expect(await exists(path.join(other, '.claude'))).toBe(false)
    expect(await settings(linked)).toEqual(GUARDED)
    expect((await read(linked)).on).toBe(false)
  })
})
