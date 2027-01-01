/**
 * BUG-55: what Harnu sends in place of a sandbox when the operator's permission profile hides files. The
 * answers to `config/read` have the form of 0.180.0; what Codex makes of the result is in
 * `evals/t545-codex/read-limit.mjs`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { heldTo, readLimit, type Writes } from '../src/main/providers/codex/read-limit'
import { realTmpdir } from './helpers/tmp'

type Layer = { name: { type: string }; config: object; disabledReason?: string }
const layer = (type: string, config: object, disabledReason?: string): Layer => ({
  name: { type },
  config,
  ...(disabledReason ? { disabledReason } : {})
})
/** The answer to `config/read`, with the highest layer first. */
const answer = (...layers: Layer[]): object => ({
  config: Object.assign(
    {},
    ...layers
      .filter((l) => !l.disabledReason)
      .map((l) => l.config)
      .reverse()
  ),
  layers
})
const profile = (filesystem: object, more: object = {}): object => ({
  default_permissions: 'mine',
  permissions: { mine: { description: null, extends: null, filesystem, ...more } }
})
const DENIES = { ':root': 'read', '/work/secret.txt': 'deny' }
const LISTED = { ':minimal': 'read', '/work': 'write' }

describe('whether the operator’s profile hides files', () => {
  const limitOf = (...layers: Layer[]): unknown => readLimit(answer(...layers))

  it('one that lists what may be read, and one that denies some', () => {
    expect(limitOf(layer('user', profile(LISTED)))).toEqual({ profile: 'mine', hides: 'listed' })
    expect(limitOf(layer('user', profile(DENIES)))).toEqual({ profile: 'mine', hides: 'denied' })
    // Codex's other word for it.
    const none = { ':root': 'read', '/work/secret.txt': 'none' }
    expect(limitOf(layer('user', profile(none)))).toEqual({ profile: 'mine', hides: 'denied' })
    // Of the two, the list is what a sandbox loses.
    const both = { ...LISTED, '/work/secret.txt': 'deny' }
    expect(limitOf(layer('user', profile(both)))).toEqual({ profile: 'mine', hides: 'listed' })
  })

  it.each([
    ['no profile', {}],
    ['a sandbox mode', { sandbox_mode: 'workspace-write' }],
    ['one of Codex’s own', { default_permissions: ':workspace' }],
    ['its full access', { default_permissions: ':danger-full-access' }],
    ['one that hides nothing', profile({ ':root': 'read', '/work': 'write' })],
    ['one that is there and not chosen', { permissions: { mine: { filesystem: LISTED } } }]
  ])('none: %s', (_, config) => {
    expect(limitOf(layer('user', config))).toBeUndefined()
  })

  it('goes by the highest layer that chooses, as Codex does', () => {
    const user = layer('user', profile(LISTED))
    expect(limitOf(layer('project', { sandbox_mode: 'read-only' }), user)).toBeUndefined()
    expect(limitOf(layer('project', { model: 'm' }), user)).toBeDefined()
    expect(limitOf(layer('project', profile(DENIES)), layer('user', {}))).toBeDefined()
    // In one layer the profile wins.
    const both = { ...profile(LISTED), sandbox_mode: 'danger-full-access' }
    expect(limitOf(layer('user', both))).toBeDefined()
    // A project that is not trusted does not count.
    expect(limitOf(layer('project', profile(LISTED), 'no'), layer('user', {}))).toBeUndefined()
  })

  it('reads what a profile builds on, the nearer one first', () => {
    const on = (name: string, filesystem: object): object => ({
      default_permissions: 'mine',
      permissions: {
        mine: { extends: name, filesystem },
        base: { extends: ':workspace', filesystem: { '/work/a': 'deny' } }
      }
    })
    expect(limitOf(layer('user', on('base', {})))).toMatchObject({ hides: 'denied' })
    expect(limitOf(layer('user', on('base', { '/work/a': 'read' })))).toBeUndefined()
    expect(limitOf(layer('user', on(':workspace', {})))).toBeUndefined()
    expect(
      limitOf(layer('user', on(':workspace', { ':workspace_roots': { '**/*.env': 'deny' } })))
    ).toMatchObject({ hides: 'denied' })
  })

  it.each([
    ['its organization’s', { default_permissions: 'corp' }],
    ['a built-in one Harnu does not know', { default_permissions: ':later' }],
    ['one that builds on itself', profile(LISTED, { extends: 'mine' })],
    ['one that builds on nothing there is', profile(LISTED, { extends: 'gone' })],
    ['one with a right Harnu does not know', profile({ ...LISTED, '/x': 'append' })],
    ['one that is no table', { default_permissions: 'mine', permissions: { mine: 'x' } }],
    ['a name that is none', { default_permissions: 7 }]
  ])('says so when it cannot tell: %s', (_, config) => {
    expect(() => limitOf(layer('user', config))).toThrow(/cannot tell which files it hides/)
  })

  it.each([null, {}, { config: {} }, { layers: [] }])('and for an answer like %j', (a) => {
    expect(() => readLimit(a)).toThrow(/did not say what its settings are/)
  })
})

describe('what a thread is held to', () => {
  let root: string
  let cwd: string
  let other: string
  beforeEach(() => {
    root = mkdtempSync(join(realTmpdir(), 'codex-limit-'))
    cwd = join(root, 'proj')
    other = join(root, 'other')
    mkdirSync(cwd)
    mkdirSync(other)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  type Held = { filesystem?: Record<string, unknown>; network: { enabled: boolean } }
  // The test's folders are in the temp folder, which the folder's sandbox may write too.
  const NO_TMP = { exclude_tmpdir_env_var: true, exclude_slash_tmp: true }
  const held = (
    writes: Writes,
    filesystem: object,
    { more = {}, sandbox = NO_TMP as object, permissions = {} } = {}
  ): Held => {
    const config = profile(filesystem, more) as { permissions: object }
    const user = {
      ...config,
      permissions: { ...config.permissions, ...permissions },
      sandbox_workspace_write: sandbox
    }
    const sent = heldTo(answer(layer('user', user)), { profile: 'mine', writes, cwd })
    expect(Object.keys(sent)).toEqual(['permissions'])
    const { mine } = sent.permissions as { mine: Held }
    // Codex lays a table over a table, and anything else takes its place.
    for (const [path, own] of Object.entries(filesystem)) {
      if (typeof own === 'object' && mine.filesystem && path in mine.filesystem) {
        expect(mine.filesystem[path], `the table of ${path}`).toBeTypeOf('object')
      }
    }
    return mine
  }
  const keeps = (name: string): string => join(cwd, name)
  const GUARDED = (): object =>
    Object.fromEntries(['.git', '.agents', '.codex', '.aws'].map((n) => [keeps(n), 'read']))

  it('Read only: every write is a read, and there is no network', () => {
    const files = { ':root': 'read', [cwd]: 'write', [other]: { '.': 'read', sub: 'write' } }
    expect(held('none', files, { more: { network: { enabled: true } } })).toEqual({
      filesystem: { [cwd]: 'read', [other]: { sub: 'read' } },
      network: { enabled: false }
    })
  })

  it('the folder: what is in it stays, and all else is a read', () => {
    const files = { ':root': 'read', [cwd]: 'write', [other]: 'write', [keeps('sub')]: 'write' }
    expect(held('folder', files, { more: { network: { enabled: true } } })).toEqual({
      filesystem: { [other]: 'read', ...GUARDED() },
      network: { enabled: false }
    })
  })

  it('what the profile hides is not among what Harnu sends', () => {
    const files = { ...DENIES, [cwd]: { '.': 'write', 'a.env': 'deny', '**/*.key': 'none' } }
    for (const writes of ['none', 'folder', 'ask'] as const) {
      const sent = JSON.stringify(held(writes, files))
      expect(sent).not.toMatch(/secret|a\.env|\.key|deny/)
    }
  })

  it('gives no right the profile does not', () => {
    const files = { [other]: 'write', [cwd]: 'read' }
    expect(held('folder', files).filesystem).toEqual({ [other]: 'read' })
    expect(held('folder', { [other]: 'read' }).filesystem).toBeUndefined()
    // Not even to read what it hides.
    expect(
      held('folder', { [cwd]: 'write', [keeps('.git')]: 'deny' }).filesystem
    ).not.toHaveProperty([keeps('.git')])
  })

  it('the repository’s own folders are read, also where the profile lets them be written', () => {
    for (const files of [
      { [cwd]: { '.': 'write', '.git': 'write', '.codex/skills': 'write' } },
      { [cwd]: 'write', [keeps('.git')]: 'write', [keeps('.codex/skills')]: 'write' }
    ]) {
      const sent = JSON.stringify(held('folder', files).filesystem)
      expect(sent).not.toContain('"write"')
      expect(sent).toMatch(/\.git":"read"/)
      expect(sent).toMatch(/\.codex\/skills":"read"/)
    }
    // The session's folder can be in one of them.
    cwd = join(other, '.codex/worktrees/one')
    mkdirSync(cwd, { recursive: true })
    const sandbox = { ...NO_TMP, writable_roots: [other] }
    const sent = held('ask', { [other]: 'write', [cwd]: 'write' }, { sandbox }).filesystem
    expect(sent).not.toHaveProperty([cwd])
  })

  it('a larger folder that may be written leaves the session’s own', () => {
    for (const larger of [':root', '/', root]) {
      expect(held('folder', { [larger]: 'write' }).filesystem).toEqual({
        [larger]: 'read',
        [cwd]: 'write',
        ...GUARDED()
      })
    }
    // Unless the profile says something else of it.
    expect(held('folder', { [root]: 'write', [cwd]: 'read' }).filesystem).toEqual({
      [root]: 'read'
    })
  })

  it('writes inside the table a profile has for a folder, where a string would undo what it hides', () => {
    const hidden = { 'secret.txt': 'deny' }
    const all = { ':root': 'write', [cwd]: hidden }
    for (const writes of ['folder', 'ask'] as const) {
      expect(held(writes, all).filesystem).toEqual({
        ':root': 'read',
        [cwd]: { '.': 'write' },
        ...GUARDED()
      })
    }
    expect(held('none', all).filesystem).toEqual({ ':root': 'read' })
    const git = { [cwd]: 'write', [keeps('.git')]: hidden }
    expect(held('folder', git).filesystem).toEqual({
      ...GUARDED(),
      [keeps('.git')]: { '.': 'read' }
    })
    const sandbox = { ...NO_TMP, writable_roots: [other] }
    expect(
      held('ask', { ':root': 'write', [other]: hidden }, { sandbox }).filesystem
    ).toMatchObject({
      [other]: { '.': 'write' }
    })
    // Also in the table of a profile it builds on, which Codex merges the same way.
    const base = { filesystem: { [cwd]: hidden } }
    const more = { extends: 'base' }
    expect(
      held('folder', { ':root': 'write' }, { more, permissions: { base } }).filesystem
    ).toMatchObject({ [cwd]: { '.': 'write' } })
  })

  it.runIf(process.platform === 'darwin')('and inside that of a temporary folder', () => {
    const files = { ':minimal': 'read', '/private/tmp': { 'secret.txt': 'deny' } }
    expect(held('none', files).filesystem).toEqual({
      '/private/tmp': { '.': 'read' },
      '/private/var/tmp': 'read'
    })
  })

  it('the folders a profile adds are read, and what it hides in them stays hidden', () => {
    const files = { ':workspace_roots': { '.': 'write', 'secret.txt': 'deny' } }
    const more = { extends: ':workspace', workspace_roots: { [other]: true, '/off': false } }
    expect(held('folder', files, { more }).filesystem).toEqual({
      ':workspace_roots': { '.': 'read' },
      ':tmpdir': 'read',
      ':slash_tmp': 'read',
      [cwd]: 'write',
      ...GUARDED()
    })
    // With none added, the rule for the folder stays as it is.
    expect(held('folder', files, { more: { extends: ':workspace' } }).filesystem).toEqual({
      ':tmpdir': 'read',
      ':slash_tmp': 'read',
      ...GUARDED()
    })
  })

  it('knows the older name of the folders', () => {
    const files = { ':root': 'read', ':project_roots': { '.': 'write', 'secret.txt': 'deny' } }
    expect(held('folder', files).filesystem).toEqual(GUARDED())
    expect(held('none', files).filesystem).toEqual({ ':project_roots': { '.': 'read' } })
  })

  it('goes by where a link leads', () => {
    symlinkSync(other, keeps('link'))
    symlinkSync(cwd, join(root, 'way'))
    const files = { [keeps('link')]: 'write', [join(root, 'way')]: 'write' }
    expect(held('folder', files).filesystem).toEqual({ [keeps('link')]: 'read', ...GUARDED() })
    const scoped = { ':workspace_roots': { '.': 'write', link: 'write' } }
    expect(held('folder', scoped).filesystem).toMatchObject({
      ':workspace_roots': { link: 'read' }
    })
  })

  it('knows the home folder, patterns and the end of a tree', () => {
    const home = join(homedir(), 'harnu-none')
    expect(held('folder', { '~/harnu-none': 'write', [home]: 'write' }).filesystem).toEqual({
      '~/harnu-none': 'read',
      [home]: 'read'
    })
    const below = { ':workspace_roots': { '~/harnu-none': 'write' } }
    expect(held('folder', below).filesystem).toEqual({
      ':workspace_roots': { '~/harnu-none': 'read' }
    })
    const files = {
      [`${cwd}/sub/**`]: 'write',
      [`${cwd}/../other/**`]: 'write',
      '/x/*.md': 'write'
    }
    expect(held('folder', files).filesystem).toEqual({
      [`${cwd}/../other/**`]: 'read',
      '/x/*.md': 'read'
    })
  })

  it('reads what a profile builds on, and changes it in the operator’s own', () => {
    const base = {
      extends: ':workspace',
      filesystem: { [other]: 'write' },
      network: { enabled: true }
    }
    const sent = held('none', {}, { more: { extends: 'base' }, permissions: { base } })
    expect(sent.filesystem).toEqual({
      ':workspace_roots': { '.': 'read' },
      ':tmpdir': 'read',
      ':slash_tmp': 'read',
      [other]: 'read'
    })
  })

  it('the temporary folders go by the sandbox, as in any session', () => {
    cwd = '/nowhere/proj' // the test's own is in one of them
    const files = { ':tmpdir': 'write', ':slash_tmp': 'write' }
    expect(held('folder', files, { sandbox: {} }).filesystem ?? {}).not.toHaveProperty([':tmpdir'])
    expect(held('folder', files).filesystem).toEqual({ ':tmpdir': 'read', ':slash_tmp': 'read' })
    expect(held('none', files, { sandbox: {} }).filesystem).toMatchObject({ ':tmpdir': 'read' })
  })

  // On a Mac Codex lets a command write there wherever a profile names `:minimal`.
  it.runIf(process.platform === 'darwin')('and `:minimal` opens none for writing', () => {
    const closed = { '/private/tmp': 'read', '/private/var/tmp': 'read' }
    expect(held('none', { ':minimal': 'read' }).filesystem).toEqual(closed)
    expect(held('folder', { ':minimal': 'read' }).filesystem).toEqual(closed)
    expect(held('folder', { ':minimal': 'read' }, { sandbox: {} }).filesystem).toEqual({
      '/private/var/tmp': 'read'
    })
    expect(held('none', { ':minimal': 'read', '/tmp': 'deny' }).filesystem).toEqual({
      '/private/var/tmp': 'read'
    })
  })

  it('Ask keeps the folders and the network the config adds, where the profile gives them too', () => {
    const files = { [cwd]: 'write', [other]: 'write', [join(root, 'third')]: 'write' }
    const sandbox = { ...NO_TMP, writable_roots: [other, '/nowhere'], network_access: true }
    const on = { network: { enabled: true } }
    const sent = held('ask', files, { sandbox, more: on })
    expect(sent.filesystem).toMatchObject({ [join(root, 'third')]: 'read' })
    expect(sent.filesystem).not.toHaveProperty([other])
    expect(sent.network.enabled).toBe(true)
    expect(held('ask', files, { sandbox }).network.enabled).toBe(false)
    expect(held('ask', files, { more: on }).network.enabled).toBe(false)
    expect(held('folder', files, { sandbox, more: on })).toMatchObject({
      filesystem: { [other]: 'read' },
      network: { enabled: false }
    })
  })
})
