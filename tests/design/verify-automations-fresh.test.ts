import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { BUILD_READS, staleBuild } from '../../scripts/design/verify-automations-build.mjs'
import { mkRealTmp } from '../helpers/tmp'

/** `verify-automations.mjs --app` measures a build: it must be the build of the code that is here. */
const ROOT = resolve(__dirname, '../..')
const BUILT = 1_700_000_000

let root = ''
let record = ''
const put = (file: string, text: string, at: number): void => {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text)
  utimesSync(join(root, file), at, at)
}
const dirsAt = (at: number): void => {
  for (const d of ['src', 'src/renderer']) utimesSync(join(root, d), at, at)
}
const check = (): string | null => staleBuild(root, record)

beforeEach(() => {
  root = mkRealTmp('harnu-verify-fresh-')
  record = join(root, 'record.json')
  for (const f of ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html'])
    put(f, 'built', BUILT)
  put('src/renderer/Card.vue', '360px', BUILT - 100)
  put('CHANGELOG.md', '# Changelog', BUILT - 100)
  dirsAt(BUILT - 100)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the build is of this code', () => {
  it('a build newer than every file is fresh', () => {
    expect(check()).toBeNull()
  })

  it('a file changed after the build is named, in src and outside it', () => {
    put('src/renderer/Card.vue', '356px', BUILT + 100)
    expect(check()).toContain('src/renderer/Card.vue')
    expect(check()).toContain('npm run build')
    put('src/renderer/Card.vue', '360px', BUILT - 100)
    put('CHANGELOG.md', '# Changed', BUILT + 100)
    expect(check()).toContain('CHANGELOG.md')
  })

  it('a file taken away after the build counts too', () => {
    rmSync(join(root, 'src/renderer/Card.vue'))
    expect(check()).toContain('src/renderer')
  })

  it('the same code written again, as a checkout away and back does, is still fresh', () => {
    expect(check()).toBeNull() // it remembers what this build was made of
    put('src/renderer/Card.vue', '360px', BUILT + 100)
    dirsAt(BUILT + 100)
    expect(check()).toBeNull()
    put('src/renderer/Card.vue', '356px', BUILT + 200)
    expect(check()).toContain('src/renderer/Card.vue')
  })

  it('what it remembers is of one build only', () => {
    expect(check()).toBeNull()
    put('out/main/index.js', 'built', BUILT + 50)
    put('out/preload/index.js', 'built', BUILT + 50)
    put('out/renderer/index.html', 'built', BUILT + 50)
    put('src/renderer/Card.vue', '360px', BUILT + 100)
    expect(check()).toContain('src/renderer/Card.vue')
  })

  it('no build at all says so, also when only a part of it is there', () => {
    rmSync(join(root, 'out/renderer/index.html'))
    expect(check()).toContain('out/renderer/index.html is missing')
  })

  it('covers every file outside src that the source imports', () => {
    const files = execFileSync('git', ['ls-files', 'src'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter((f) => /\.(ts|vue|mjs|js)$/.test(f))
    const outside = new Set<string>()
    for (const file of files) {
      const text = readFileSync(join(ROOT, file), 'utf8')
      for (const [, spec] of text.matchAll(/(?:from|import)\s*\(?\s*'(\.\.?\/[^'?]+)/g)) {
        const at = posix.normalize(posix.join(posix.dirname(file), spec))
        if (!at.startsWith('src/') && !at.startsWith('..')) outside.add(at)
      }
    }
    expect(outside.size).toBeGreaterThan(3)
    const covered = (f: string): boolean =>
      BUILD_READS.some((r) => f === r || f.startsWith(`${r}/`))
    expect([...outside].filter((f) => !covered(f))).toEqual([])
  })
})
