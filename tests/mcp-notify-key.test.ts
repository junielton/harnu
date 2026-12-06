import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { CommandBridge } from '../src/main/command-bridge'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { createNoticeKeyStore, setNoticeKeyStore } from '../src/main/notice-keys'
import { realTmpdir } from './helpers/tmp'

/**
 * Automations P1 (D-10, AC-4) — `notify`'s optional `key`, through the REAL wired handler and
 * the real file-backed store.
 */
const notifyHandler = WIRED_TOOLS.find((t) => t.op === 'notify')!.handler!

function fakeBridge(fail = false): { bridge: CommandBridge; calls: unknown[] } {
  const calls: unknown[] = []
  const bridge = {
    dispatch: async (command: string, payload: unknown): Promise<unknown> => {
      if (fail) throw new Error('renderer gone')
      calls.push({ command, payload })
      return { id: `n${calls.length}` }
    }
  } as unknown as CommandBridge
  return { bridge, calls }
}

function ctx(bridge: CommandBridge, folder = '/home/u/repo'): Parameters<typeof notifyHandler>[1] {
  return { folder, folders: [], denyFolders: [], bridge } as unknown as Parameters<
    typeof notifyHandler
  >[1]
}

function body(res: CallToolResult): Record<string, unknown> {
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected text')
  return JSON.parse(first.text)
}

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(realTmpdir(), 'harnu-notify-key-'))
  setNoticeKeyStore(createNoticeKeyStore(join(dir, 'notice-keys.json')))
})
afterEach(() => {
  setNoticeKeyStore(null)
  rmSync(dir, { recursive: true, force: true })
})

describe('notify key (AC-4)', () => {
  it('two calls with the same key in the same folder make one row; the second ACK says deduped', async () => {
    const { bridge, calls } = fakeBridge()
    const args = { folder: '/home/u/repo', title: 'CI is red on #418', key: 'pr:418:ci-red' }
    const first = body((await notifyHandler(args, ctx(bridge))) as CallToolResult)
    const second = body((await notifyHandler(args, ctx(bridge))) as CallToolResult)
    expect(calls).toHaveLength(1)
    expect(first.deduped).toBeUndefined()
    expect(second).toEqual({ ok: true, op: 'notify', deduped: true })
  })

  it('a call without a key is never deduped', async () => {
    const { bridge, calls } = fakeBridge()
    const args = { folder: '/home/u/repo', title: 'same text' }
    await notifyHandler(args, ctx(bridge))
    const second = body((await notifyHandler(args, ctx(bridge))) as CallToolResult)
    expect(calls).toHaveLength(2)
    expect(second.deduped).toBeUndefined()
  })

  it('the same key in another folder is posted', async () => {
    const { bridge, calls } = fakeBridge()
    await notifyHandler({ title: 't', key: 'k' }, ctx(bridge, '/a'))
    await notifyHandler({ title: 't', key: 'k' }, ctx(bridge, '/b'))
    expect(calls).toHaveLength(2)
  })

  it('a notice that failed to post does not silence the next one', async () => {
    const broken = fakeBridge(true)
    await expect(notifyHandler({ title: 't', key: 'k' }, ctx(broken.bridge))).rejects.toThrow()
    const { bridge, calls } = fakeBridge()
    await notifyHandler({ title: 't', key: 'k' }, ctx(bridge))
    expect(calls).toHaveLength(1)
  })

  it('a blank key is refused', async () => {
    const { bridge, calls } = fakeBridge()
    const res = (await notifyHandler({ title: 't', key: '   ' }, ctx(bridge))) as CallToolResult
    expect(res.isError).toBe(true)
    expect(calls).toHaveLength(0)
  })
})
