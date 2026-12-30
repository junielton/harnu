import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { install, installKey, prune, treeProblem } from '../scripts/dev/worktree-install.mjs'
import { realTmpdir } from './helpers/tmp'

/**
 * scripts/dev/worktree-install.mjs clones a stored `node_modules` into a new worktree instead of
 * running `npm ci`. The clone is only ever allowed to be the same tree `npm ci` would write, so
 * most of these cases are the ways it must refuse and run `npm ci`.
 */
const ABI = '150'
let root: string
let commonDir: string

const write = (file: string, text: string): void => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text)
}

const LOCK = {
  packages: {
    '': { name: 'app' },
    'node_modules/electron': { version: '45.0.0', dev: true },
    'node_modules/node-pty': { version: '1.1.0' },
    'node_modules/win-only': { version: '1.0.0', optional: true }
  } as Record<string, Record<string, unknown>>
}

function worktree(name: string, lock: object = LOCK): string {
  const cwd = join(root, name)
  write(join(cwd, 'package.json'), JSON.stringify({ name: 'app', scripts: {} }))
  write(join(cwd, 'package-lock.json'), JSON.stringify(lock))
  return cwd
}

/** What a real `npm ci` leaves, reduced to what the checks read. */
function fakeNpmCi(cwd: string): number {
  const nm = join(cwd, 'node_modules')
  rmSync(nm, { recursive: true, force: true })
  const packages = JSON.parse(readFileSync(join(cwd, 'package-lock.json'), 'utf8')).packages
  const installed: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries<Record<string, unknown>>(packages)) {
    if (!key || entry.optional) continue
    installed[key] = entry
    write(join(cwd, key, 'package.json'), JSON.stringify({ version: entry.version }))
  }
  write(join(nm, 'electron/abi_version'), ABI)
  const meta = `${process.platform}--${process.arch}--${ABI}`
  write(join(nm, 'node-pty/build/Release/.forge-meta'), meta)
  write(join(nm, '.package-lock.json'), JSON.stringify({ packages: installed }))
  return 0
}

const copy = (from: string, to: string): void => cpSync(from, to, { recursive: true })

function run(cwd: string, over: object = {}) {
  const deps = {
    clone: vi.fn(copy),
    npmCi: vi.fn(fakeNpmCi),
    prepare: vi.fn(() => 0),
    ptyWorks: vi.fn(() => true),
    log: vi.fn(),
    ...over
  }
  return { ...install({ cwd, commonDir, deps }), deps }
}

const storeDir = (): string => join(commonDir, 'harnu-node-modules')
const stored = (cwd: string): string => join(storeDir(), installKey(cwd), 'node_modules')
const partials = (cwd: string): string[] =>
  readdirSync(cwd).filter((n) => n.startsWith('node_modules.clone-'))

beforeEach(() => {
  root = mkdtempSync(join(realTmpdir(), 'wt-install-'))
  commonDir = join(root, 'git')
  mkdirSync(commonDir)
})

describe('worktree-install', () => {
  it('installs the first worktree with npm ci and clones the second', () => {
    expect(run(worktree('a'))).toMatchObject({ code: 0, via: 'npm' })
    const b = worktree('b')
    const second = run(b)
    expect(second).toMatchObject({ code: 0, via: 'clone' })
    expect(second.deps.npmCi).not.toHaveBeenCalled()
    // `prepare` is what installs this worktree's git hooks.
    expect(second.deps.prepare).toHaveBeenCalledWith(b)
    expect(treeProblem(join(b, 'node_modules'), b)).toBeNull()
    expect(partials(b)).toEqual([])
  })

  it('runs npm ci for a different lockfile, install script or .npmrc', () => {
    run(worktree('a'))
    const lock = structuredClone(LOCK)
    lock.packages['node_modules/node-pty'].version = '1.1.1'
    expect(run(worktree('b', lock)).via).toBe('npm')

    const c = worktree('c')
    write(join(c, 'package.json'), JSON.stringify({ name: 'app', scripts: { postinstall: 'x' } }))
    expect(run(c).via).toBe('npm')

    const d = worktree('d')
    write(join(d, '.npmrc'), 'omit=dev')
    expect(run(d).via).toBe('npm')
  })

  it('keys on platform, arch, Node version and ABI', () => {
    const cwd = worktree('a')
    const base = {
      platform: 'darwin',
      arch: 'arm64',
      version: 'v24.0.0',
      versions: { modules: '1' }
    }
    const keys = [
      base,
      { ...base, platform: 'linux' },
      { ...base, arch: 'x64' },
      { ...base, version: 'v24.0.1' },
      { ...base, versions: { modules: '2' } }
    ].map((r) => installKey(cwd, r as never))
    expect(new Set(keys).size).toBe(keys.length)
  })

  const damage: [string, (nm: string) => void][] = [
    ['an install that never finished', (nm) => rmSync(join(nm, '.package-lock.json'))],
    ['a missing package', (nm) => rmSync(join(nm, 'electron'), { recursive: true })],
    [
      'a package at another version',
      (nm) => write(join(nm, 'electron/package.json'), '{"version":"44.0.0"}')
    ],
    [
      'node-pty not built',
      (nm) => rmSync(join(nm, 'node-pty/build'), { recursive: true, force: true })
    ],
    [
      'node-pty built for another Electron ABI',
      (nm) => write(join(nm, 'electron/abi_version'), '151')
    ],
    [
      'a tree installed without dev dependencies',
      (nm) =>
        write(
          join(nm, '.package-lock.json'),
          JSON.stringify({ packages: { 'node_modules/node-pty': { version: '1.1.0' } } })
        )
    ]
  ]
  it.each(damage)('refuses a stored copy with %s, then replaces it', (_name, breakIt) => {
    const a = worktree('a')
    run(a)
    breakIt(stored(a))
    const b = worktree('b')
    expect(run(b)).toMatchObject({ code: 0, via: 'npm' })
    expect(treeProblem(join(b, 'node_modules'), b)).toBeNull()
    expect(partials(b)).toEqual([])
    expect(run(worktree('c')).via).toBe('clone')
  })

  it.each(damage)('never stores %s', (_name, breakIt) => {
    const a = worktree('a')
    const npmCi = (cwd: string): number => {
      fakeNpmCi(cwd)
      breakIt(join(cwd, 'node_modules'))
      return 0
    }
    expect(run(a, { npmCi }).code).toBe(0)
    expect(existsSync(stored(a))).toBe(false)
  })

  it('accepts the `libc` npm 10 drops from the installed lockfile, and no other difference', () => {
    const lock = structuredClone(LOCK)
    const binding = 'node_modules/binding-linux'
    lock.packages[binding] = { version: '1.0.0', integrity: 'sha512-a', libc: ['glibc'] }
    const npm10 = (cwd: string, change: object = {}): number => {
      fakeNpmCi(cwd)
      const file = join(cwd, 'node_modules/.package-lock.json')
      const hidden = JSON.parse(readFileSync(file, 'utf8'))
      delete hidden.packages[binding].libc
      Object.assign(hidden.packages[binding], change)
      write(file, JSON.stringify(hidden))
      return 0
    }
    const a = worktree('a', lock)
    for (const change of [{ version: '1.0.1' }, { integrity: 'sha512-b' }]) {
      run(a, { npmCi: (cwd: string) => npm10(cwd, change) })
      expect(treeProblem(join(a, 'node_modules'), a)).toContain('differs from the lockfile')
      expect(existsSync(stored(a))).toBe(false)
    }
    run(a, { npmCi: npm10 })
    expect(run(worktree('b', lock)).via).toBe('clone')
  })

  it('runs npm ci when the clone dies half way, and leaves nothing that looks installed', () => {
    run(worktree('a'))
    const b = worktree('b')
    let atInstall: string[] = []
    const result = run(b, {
      clone: (_from: string, to: string) => {
        write(join(to, 'electron/package.json'), '{}')
        throw new Error('interrupted')
      },
      npmCi: (cwd: string) => {
        atInstall = readdirSync(cwd)
        return fakeNpmCi(cwd)
      }
    })
    expect(result).toMatchObject({ code: 0, via: 'npm' })
    expect(atInstall.filter((n) => n.startsWith('node_modules'))).toEqual([])
  })

  it('clears the partial clone of a run that was killed', () => {
    run(worktree('a'))
    const b = worktree('b')
    write(join(b, 'node_modules.clone-dead/x'), '')
    expect(run(b).via).toBe('clone')
    expect(partials(b)).toEqual([])
  })

  it('refuses a clone whose source was pruned meanwhile', () => {
    const a = worktree('a')
    run(a)
    const result = run(worktree('b'), {
      clone: (from: string, to: string) => {
        copy(from, to)
        if (from.startsWith(storeDir())) rmSync(from, { recursive: true })
      }
    })
    expect(result.via).toBe('npm')
  })

  it('runs npm ci when node-pty does not open a pty or prepare fails', () => {
    run(worktree('a'))
    expect(run(worktree('b'), { ptyWorks: () => false }).via).toBe('npm')
    run(worktree('c'))
    expect(run(worktree('d'), { prepare: () => 1 }).via).toBe('npm')
  })

  it('runs npm ci over an existing node_modules', () => {
    const a = worktree('a')
    run(a)
    expect(run(a).via).toBe('npm')
  })

  it('returns the exit code of a failed npm ci and stores nothing', () => {
    const a = worktree('a')
    expect(run(a, { npmCi: () => 7 }).code).toBe(7)
    expect(existsSync(storeDir())).toBe(false)
  })

  it('prunes old copies and leftovers, and nothing it did not name', () => {
    const now = Date.now()
    const days = (n: number): Date => new Date(now - n * 24 * 60 * 60 * 1000)
    const key = (c: string): string => c.repeat(32)
    const make = (name: string, age: number): void => {
      mkdirSync(join(storeDir(), name), { recursive: true })
      utimesSync(join(storeDir(), name), days(age), days(age))
    }
    make(key('a'), 30) // the current one stays whatever its age
    make(key('b'), 1)
    make(key('c'), 2)
    make(key('d'), 3) // over the limit of three
    make(key('e'), 20)
    make('tmp-old', 2)
    make('tmp-live', 0)
    make('notes', 99)
    prune(storeDir(), key('a'), now)
    expect(readdirSync(storeDir()).sort()).toEqual([
      key('a'),
      key('b'),
      key('c'),
      'notes',
      'tmp-live'
    ])
  })
})
