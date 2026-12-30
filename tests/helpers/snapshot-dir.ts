// A fixture that is costly to build (real git) but that tests change: build it once, copy it, and put
// the copy back at the SAME path before each test. Same path, because a linked worktree records
// absolute paths.

import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './tmp'

// Without `verbatimSymlinks`, a relative link would come back pointing at an absolute path.
const COPY = { recursive: true, preserveTimestamps: true, verbatimSymlinks: true }

export function snapshotDir(dir: string): { restore(): void; cleanup(): void } {
  const copy = mkdtempSync(path.join(realTmpdir(), 'harnu-snapshot-'))
  cpSync(dir, copy, COPY)
  return {
    restore(): void {
      rmSync(dir, { recursive: true, force: true })
      cpSync(copy, dir, COPY)
    },
    cleanup: () => rmSync(copy, { recursive: true, force: true })
  }
}
