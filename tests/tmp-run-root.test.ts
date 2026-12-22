/**
 * The per-run temp root every suite works in (`tests/setup/tmp-root.ts`): one directory per run,
 * so nothing a test forgets to remove stays in the machine's temp directory.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createRunRoot, removeRoot, sweepStaleRoots } from './setup/tmp-root'
import { mkRealTmp, realTmpdir } from './helpers/tmp'

let base = ''
beforeEach(() => {
  base = mkRealTmp('run-root-')
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

/** The pid of a process that has already ended. */
const deadPid = (): number => spawnSync(process.execPath, ['-e', '']).pid

describe('this very run', () => {
  it('works inside its own root, in the workers and through the helpers', () => {
    const root = process.env.HARNU_TEST_TMP_ROOT
    expect(root).toBeTruthy()
    expect(os.tmpdir()).toBe(root)
    expect(realTmpdir()).toBe(root)
  })

  it.skipIf(process.platform === 'win32')('leaves room for a unix socket path', () => {
    // The deepest socket a fixture binds; macOS caps `sun_path` at 104 bytes, NUL included.
    const socket = join(realTmpdir(), 'harnu-xxxxxxxx-XXXXXX', 'companion', 'c.sock')
    expect(Buffer.byteLength(socket)).toBeLessThan(104)
  })
})

describe('createRunRoot', () => {
  it('gives two runs different roots, each named after its process', () => {
    const [a, b] = [createRunRoot(base), createRunRoot(base)]
    expect(a).not.toBe(b)
    expect(dirname(a)).toBe(dirname(b))
    expect(basename(a).startsWith(`${process.pid}-`)).toBe(true)
  })
})

describe('sweepStaleRoots', () => {
  it('removes the root of a dead run with everything in it', async () => {
    const parent = dirname(createRunRoot(base))
    const stale = join(parent, `${deadPid()}-AbCdEf`)
    mkdirSync(join(stale, 'left', 'behind'), { recursive: true })
    writeFileSync(join(stale, 'left', 'behind', 'f'), 'x')
    await sweepStaleRoots(parent)
    expect(existsSync(stale)).toBe(false)
  })

  it('keeps the root of a run that is still going, and anything it did not name', async () => {
    const live = createRunRoot(base)
    const parent = dirname(live)
    mkdirSync(join(parent, 'not-a-root'))
    await sweepStaleRoots(parent)
    expect(readdirSync(parent).sort()).toEqual([basename(live), 'not-a-root'].sort())
  })
})

describe('removeRoot', () => {
  it.skipIf(process.platform === 'win32')('removes a folder a test left read-only', async () => {
    const root = createRunRoot(base)
    mkdirSync(join(root, 'locked'))
    writeFileSync(join(root, 'locked', 'f'), 'x')
    spawnSync('chmod', ['500', join(root, 'locked')])
    await removeRoot(root)
    expect(existsSync(root)).toBe(false)
  })
})
