import { chmodSync, mkdtempSync, mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PID = 424242

vi.mock('../src/main/pty', () => ({
  pidForSession: () => PID,
  sessionOwnedByHarnu: () => true
}))

import { resolvePeerSocket } from '../src/main/messaging'

describe.skipIf(process.platform === 'win32')('resolvePeerSocket', () => {
  let dir: string
  let server: Server
  const socket = (): string => join(dir, 'cc-socks', `${PID}.sock`)

  beforeEach(async () => {
    // A short root: a socket path holds about 104 bytes.
    dir = mkdtempSync('/tmp/hv-peer-')
    mkdirSync(join(dir, 'cc-socks'), { mode: 0o700 })
    vi.stubEnv('XDG_RUNTIME_DIR', dir)
    server = createServer()
    await new Promise<void>((done) => server.listen(socket(), done))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await new Promise((done) => server.close(done))
    rmSync(dir, { recursive: true, force: true })
  })

  it('finds the live socket of the session', async () => {
    expect(await resolvePeerSocket('s1')).toMatchObject({ pid: PID, socket: socket() })
  })

  it('never writes to a socket in a directory others can change', async () => {
    chmodSync(join(dir, 'cc-socks'), 0o777)
    expect((await resolvePeerSocket('s1'))?.socketFound).toBe(false)
  })

  it.each(['the socket', 'its directory'])('never follows a link in place of %s', async (what) => {
    const at = what === 'the socket' ? socket() : join(dir, 'cc-socks')
    renameSync(at, join(dir, 'real'))
    symlinkSync(join(dir, 'real'), at)
    expect((await resolvePeerSocket('s1'))?.socketFound).toBe(false)
  })

  it('never writes to a socket another user owns', async () => {
    const uid = process.getuid?.() ?? 0
    vi.spyOn(process, 'getuid').mockReturnValue(uid + 1)
    const found = await resolvePeerSocket('s1')
    expect(found?.socket).toBeUndefined()
    expect(found?.socketFound).toBe(false)
  })
})
