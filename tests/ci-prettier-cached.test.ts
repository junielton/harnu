import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import { openCache } from '../scripts/ci/prettier-cached-core.mjs'

describe('openCache (prettier-cached)', () => {
  let dir: string
  let shared: string
  beforeEach(() => {
    dir = mkRealTmp('harnu-prettier-')
    shared = join(dir, '.format-cache')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('lends the shared cache and publishes what the run wrote', () => {
    writeFileSync(shared, '["old"]')
    const cache = openCache(dir, 1)
    expect(readFileSync(cache.scratch, 'utf8')).toBe('["old"]')
    writeFileSync(cache.scratch, '["new"]')
    expect(readFileSync(shared, 'utf8')).toBe('["old"]')
    cache.close(0)
    expect(readFileSync(shared, 'utf8')).toBe('["new"]')
    expect(readdirSync(dir)).toEqual(['.format-cache'])
  })

  it('starts cold on a shared cache that is not valid JSON', () => {
    writeFileSync(shared, '[["1","2')
    const cache = openCache(dir, 1)
    expect(readdirSync(dir)).toEqual(['.format-cache'])
    writeFileSync(cache.scratch, '[]')
    cache.close(0)
    expect(readFileSync(shared, 'utf8')).toBe('[]')
  })

  it('never publishes a half-written cache', () => {
    writeFileSync(shared, '["good"]')
    const cache = openCache(dir, 1)
    writeFileSync(cache.scratch, '["ha')
    cache.close(0)
    expect(readFileSync(shared, 'utf8')).toBe('["good"]')
    expect(readdirSync(dir)).toEqual(['.format-cache'])
  })

  it.each([2, 134, null])('publishes nothing after exit %s', (exitCode) => {
    writeFileSync(shared, '["good"]')
    const cache = openCache(dir, 1)
    writeFileSync(cache.scratch, '["suspect"]')
    cache.close(exitCode)
    expect(readFileSync(shared, 'utf8')).toBe('["good"]')
    expect(readdirSync(dir)).toEqual(['.format-cache'])
  })

  it('clears copies left by a killed run, but not those of one still running', () => {
    const killed = join(dir, '.format-cache.7.tmp')
    const running = join(dir, '.format-cache.8.tmp')
    writeFileSync(killed, '[]')
    writeFileSync(running, '[]')
    const longAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
    utimesSync(killed, longAgo, longAgo)
    openCache(dir, 1)
    expect(readdirSync(dir)).toEqual(['.format-cache.8.tmp'])
  })
})

/** The real wrapper and the real Prettier, over a repo that is only a temp folder. */
describe('prettier-cached.mjs', () => {
  const REPO = resolve(__dirname, '..')
  const CONFLICT = 'const a = 1\n<<<<<<< HEAD\nconst b = 2\n=======\n'
  let root: string
  beforeEach(() => {
    root = mkRealTmp('harnu-prettier-run-')
    mkdirSync(join(root, 'scripts/ci'), { recursive: true })
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(
      join(REPO, 'node_modules/prettier'),
      join(root, 'node_modules/prettier'),
      'junction'
    )
    for (const name of ['prettier-cached.mjs', 'prettier-cached-core.mjs']) {
      copyFileSync(join(REPO, 'scripts/ci', name), join(root, 'scripts/ci', name))
    }
    write(
      '.prettierrc.yaml',
      'semi: false\nsingleQuote: true\nprintWidth: 100\ntrailingComma: none\n'
    )
    write('a.ts', 'const a = 1\n')
    write('b.yml', 'a: 1\n')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const write = (name: string, text: string): void => writeFileSync(join(root, name), text)
  const run = (mode: '--check' | '--write'): number | null =>
    spawnSync(process.execPath, [join(root, 'scripts/ci/prettier-cached.mjs'), mode, '.'], {
      encoding: 'utf8'
    }).status

  it.each([
    ['a conflict marker, found by a check', 'a.ts', CONFLICT, '--check'],
    ['a conflict marker, found by a write', 'a.ts', CONFLICT, '--write'],
    ['broken YAML', 'b.yml', 'a: [1, 2\nb: : x\n', '--check']
  ] as const)(
    'keeps failing on %s',
    (_label, file, text, first) => {
      expect(run('--check')).toBe(0)
      write(file, text)
      expect(run(first)).toBe(2)
      expect(run('--check')).toBe(2)
      expect(readdirSync(join(root, 'node_modules/.cache/prettier'))).toEqual(['.format-cache'])
    },
    30_000
  )

  it('keeps failing on an unformatted file, and passes once it is fixed', () => {
    expect(run('--check')).toBe(0)
    write('a.ts', 'const   a = 1;\n')
    expect(run('--check')).toBe(1)
    expect(run('--check')).toBe(1)
    write('a.ts', 'const a = 1\n')
    expect(run('--check')).toBe(0)
  }, 30_000)
})
