import { mkdtempSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterAll, beforeAll } from 'vitest'

/**
 * Point the home directory at an empty temp folder for one test file. The memory handlers read the
 * global memory under `~/.harnu/global`, and a test must never read or write the real one.
 */
export function useFakeHome(): void {
  const real = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  beforeAll(() => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'home-'))
    process.env.HOME = home
    process.env.USERPROFILE = home
  })
  afterAll(() => {
    Object.assign(process.env, real)
  })
}
