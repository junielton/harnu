/**
 * The PTY host boundary (spec 2026-12-09 typing path, AC-6): in `src/main`, only
 * `pty-host/core.ts` imports `node-pty`. Every node-pty instance is then held by that core, which
 * is what lets S-3b move it to the PTY host process.
 *
 * The specifiers come from TypeScript's own pre-processor, so a comment that names node-pty is not
 * an import, and a type import, a re-export, a `require` and a dynamic `import()` all are.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const MAIN = join(__dirname, '..', 'src', 'main')
const CORE = 'pty-host/core.ts'

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.[cm]?[jt]sx?$/.test(entry.name) ? [path] : []
  })
}

function importsNodePty(text: string): boolean {
  return ts
    .preProcessFile(text, true, true)
    .importedFiles.some(
      ({ fileName }) => fileName === 'node-pty' || fileName.startsWith('node-pty/')
    )
}

describe('the pty host boundary', () => {
  it('node-pty is imported only by the pty host core', () => {
    const importers = sourceFiles(MAIN)
      .filter((path) => importsNodePty(readFileSync(path, 'utf8')))
      .map((path) => relative(MAIN, path).split(sep).join('/'))
    expect(importers).toEqual([CORE])
  })

  it('sees every form an import of node-pty can take', () => {
    for (const code of [
      "import { spawn } from 'node-pty'",
      "import type { IPty } from 'node-pty'",
      "import * as pty from 'node-pty'",
      "export { spawn } from 'node-pty'",
      "const pty = require('node-pty')",
      "const pty = await import('node-pty')",
      "import 'node-pty/lib/index'"
    ]) {
      expect(importsNodePty(code), code).toBe(true)
    }
    expect(importsNodePty("// import { spawn } from 'node-pty'\nconst name = 'node-pty'")).toBe(
      false
    )
  })
})
