/**
 * Memory U4, the operator's side of the global memory: the IPC doors the Global tab calls, and the
 * one read-only exception that lets the viewer open an accepted page. A fake home, no git.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({
  userData: '',
  sent: [] as string[],
  handlers: new Map<string, (e: unknown, args: unknown) => Promise<unknown>>()
}))

vi.mock('electron', () => ({
  app: { getPath: (): string => h.userData, isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [{ webContents: { send: (channel: string) => h.sent.push(channel) } }]
    }
  },
  ipcMain: {
    handle: (channel: string, fn: (e: unknown, args: unknown) => Promise<unknown>): void => {
      h.handlers.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('../src/main/claude-reader', async (original) => ({
  ...(await original<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))

import { markdownGate, readMarkdownFile } from '../src/main/markdown-read'
import { registerMemoryReadHandlers } from '../src/main/memory-ipc'
import { globalRoot, proposeGlobalPage } from '../src/main/mcp/memory-global-store'
import { renderTypedPage } from '../src/main/mcp/memory-pages-core'
import { useFakeHome } from './helpers/fake-home'
import { mkRealTmpAsync } from './helpers/tmp'

useFakeHome()

// Loose on purpose: each test reads the fields it asserts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = Record<string, any>

let checkout: string
let memoryDir: string
let root: string

const call = (channel: string, args?: unknown): Promise<Answer> =>
  h.handlers.get(channel)!({}, args) as Promise<Answer>

async function propose(title: string): Promise<string> {
  const page = `pages/rule-${title.toLowerCase().replace(/ /g, '-')}`
  await fs.writeFile(
    path.join(memoryDir, `${page}.md`),
    renderTypedPage(
      {
        id: 'e-0000abcd',
        kind: 'rule',
        title,
        valid_from: '2026-12-01',
        author: 'agent',
        evidence: ['[[sessions/x]]']
      },
      'Wait, then try once more.\n'
    )
  )
  const res = await proposeGlobalPage(root, {
    memoryDir,
    checkout,
    page,
    proposedBy: 'agent',
    now: new Date('2026-12-02T10:00:00Z')
  })
  if (!res.ok) throw new Error(res.detail)
  return res.proposalId
}

beforeEach(async () => {
  const tmp = await mkRealTmpAsync('harnu-global-ipc-')
  h.userData = path.join(tmp, 'userData')
  h.sent = []
  checkout = path.join(tmp, 'example-web')
  memoryDir = path.join(checkout, '.harnu', 'memory')
  await fs.mkdir(path.join(memoryDir, 'pages'), { recursive: true })
  root = globalRoot()
  registerMemoryReadHandlers()
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('the operator doors over IPC', () => {
  it('list, accept, reject and retire answer in envelopes and check their arguments', async () => {
    expect(await call('memory:global:list')).toEqual({
      ok: true,
      data: { accepted: [], pending: [] }
    })
    const first = await propose('Retry once')
    const second = await propose('Close the lid')

    for (const bad of [undefined, {}, { id: 'p-1' }, { id: '../p-00000000' }, { id: 7 }]) {
      for (const door of ['accept', 'reject']) {
        expect(await call(`memory:global:${door}`, bad)).toMatchObject({
          ok: false,
          error: 'BAD_ARGS'
        })
      }
    }
    for (const bad of [{}, { page: 'global/../x' }, { page: 'pages/rule-x' }]) {
      expect(await call('memory:global:retire', bad)).toMatchObject({ error: 'BAD_ARGS' })
    }
    expect(await call('memory:global:accept', { id: 'p-00000000' })).toMatchObject({
      ok: false,
      error: 'PROPOSAL_NOT_FOUND',
      detail: expect.any(String)
    })

    expect(await call('memory:global:accept', { id: first })).toEqual({
      ok: true,
      data: { page: 'global/rules/retry-once' }
    })
    expect(await call('memory:global:reject', { id: second })).toMatchObject({
      ok: true,
      data: { id: second, file: path.join(root, 'rejected', `${second}.md`) }
    })
    expect(await call('memory:global:retire', { page: 'global/rules/retry-once' })).toMatchObject({
      ok: true,
      data: { page: 'global/rules/retry-once', file: expect.stringContaining('retired') }
    })
    // Every door that changed something told the windows.
    expect(h.sent.filter((c) => c === 'memory:global:changed').length).toBeGreaterThanOrEqual(3)
  })

  it('a refusal at accept says the kinds and keeps the proposal', async () => {
    const id = await propose('Retry once')
    const file = path.join(root, 'pending', `${id}.md`)
    await fs.appendFile(file, `\nSee ~/${'Work'}space/org/proj.\n`)
    const refused = await call('memory:global:accept', { id })
    expect(refused).toMatchObject({ ok: false, error: 'PROMOTE_PRIVACY' })
    expect(refused.kinds).toContain('workspace-dir')
    expect(JSON.stringify(refused)).not.toContain('org/proj')
    expect((await call('memory:global:list')).data.pending).toHaveLength(1)
  })
})

describe('the viewer and the global memory', () => {
  it('reads an accepted page, read only, and nothing else under the root', async () => {
    await call('memory:global:accept', { id: await propose('Retry once') })
    const waiting = await propose('Close the lid')
    const accepted = path.join(root, 'rules', 'retry-once.md')

    expect(await readMarkdownFile(accepted)).toMatchObject({ ok: true, readOnly: true })
    // The writer and the watcher do not get the exception.
    expect(await markdownGate(accepted)).toMatchObject({ ok: false })

    const link = path.join(root, 'rules', 'linked.md')
    await fs.writeFile(path.join(checkout, 'other.md'), 'not a global page')
    await fs.symlink(path.join(checkout, 'other.md'), link)
    for (const file of [
      path.join(root, 'pending', `${waiting}.md`),
      path.join(root, 'origins.json'),
      path.join(root, 'sources.json'),
      path.join(root, 'rules', '.hidden.md'),
      path.join(root, 'retired', 'retry-once.md'),
      path.join(root, 'rules', 'deeper', 'x.md'),
      link
    ]) {
      expect(await readMarkdownFile(file), file).toMatchObject({ ok: false })
    }
  })
})
