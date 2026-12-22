/**
 * BUG-1 (spec 2026-12-04-macos-test-suite S-1, AC-2) — tests build temp fixtures under the REAL
 * temp dir. On macOS `os.tmpdir()` is `/var/folders/...` and `/var` is a symlink to
 * `/private/var`; production realpaths folders before comparing them, so a fixture built under
 * the bare spelling compares unequal to itself seen through production. That was ~75 failures on
 * macOS while Linux CI, whose `/tmp` is real, stayed green.
 *
 * Use `realTmpdir()` / `mkRealTmp()` from `tests/helpers/tmp.ts`. A test that needs the
 * unresolved spelling on purpose goes in {@link ALLOWED}, with the reason.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const REPO_ROOT = resolve(__dirname, '..')

/** Files that may name the bare tmpdir, each with why. Paths are repo-relative. */
const ALLOWED: Record<string, string> = {
  'tests/helpers/tmp.ts': 'the helper itself',
  'tests/setup/tmp-root.ts': 'makes the root the helper then resolves to',
  'tests/tmp-run-root.test.ts': 'asserts os.tmpdir() itself is the run root',
  'tests/pty-prompt-spill.test.ts': 'asserts a path is not under os.tmpdir()',
  'tests/no-bare-tmpdir.test.ts': 'this gate, which spells the pattern out',
  'tests/gc-opinion-wiring.test.ts': "asserts production source contains 'tmpdir()' (a string)",
  'tests/messaging-socket.test.ts': 'names os.tmpdir() in a test title (a string)'
}

/** A call to the bare tmpdir: `tmpdir()`, `os.tmpdir()`, any `<ns>.tmpdir()`, not `realTmpdir()`. */
const BARE_TMPDIR = /(?<![\w$])(?:[\w$]+\.)?tmpdir\(\)/

/** `file:line` of every bare tmpdir call under `tests/`, outside {@link ALLOWED}. */
function offenders(): string[] {
  const files = execFileSync('git', ['ls-files', '--', 'tests/*.ts', 'tests/**/*.ts'], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  })
    .split('\n')
    .filter(Boolean)
  const out: string[] = []
  for (const file of files) {
    if (file in ALLOWED) continue
    readFileSync(resolve(REPO_ROOT, file), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (BARE_TMPDIR.test(line)) out.push(`${file}:${i + 1}: ${line.trim()}`)
      })
  }
  return out
}

describe('tests build temp fixtures under the real tmpdir', () => {
  it('bans a bare tmpdir', () => {
    expect(offenders()).toEqual([])
  })

  it('the pattern catches the bare forms and leaves the helper alone', () => {
    for (const line of [
      "mkdtempSync(join(tmpdir(), 'x-'))",
      "fs.mkdtemp(path.join(os.tmpdir(), 'x-'))",
      'const t = nodeOs.tmpdir()'
    ]) {
      expect(BARE_TMPDIR.test(line), line).toBe(true)
    }
    expect(BARE_TMPDIR.test("mkdtempSync(join(realTmpdir(), 'x-'))")).toBe(false)
  })
})
