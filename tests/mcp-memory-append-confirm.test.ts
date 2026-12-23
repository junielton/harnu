/**
 * Memory U3 — with "Ask before agent actions" on, the `memory_append` confirm of a typed page shows
 * what the operator approves: its title and its evidence, beside the body. Driven through the REAL
 * `handleToolCall` pipeline and confirm core; only `electron` and `node-pty` are stubbed.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({ userDataDir: '', repo: '' }))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('node-pty', () => ({ spawn: (): unknown => ({}) }))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({ projects: [{ path: h.repo }] })
}))

import { handleToolCall, registerMcpServer } from '../src/main/mcp/server'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { createConfirmCore, type ConfirmCore, type ConfirmWire } from '../src/main/mcp/confirm-core'
import { writeMcpAsk } from '../src/main/mcp/prefs'
import { appendMemoryEntry, resolveMemoryLocation } from '../src/main/mcp/memory-store'
import { _resetIdempotencyRegistry } from '../src/main/mcp/idempotency-registry'
import { realTmpdir } from './helpers/tmp'

const appendDef = WIRED_TOOLS.find((t) => t.op === 'memory_append')!

let confirm: ConfirmCore
let wires: ConfirmWire[] = []

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-u3-ud-'))
  h.repo = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-u3-repo-'))
})
afterAll(async () => {
  await fs.rm(h.userDataDir, { recursive: true, force: true })
  await fs.rm(h.repo, { recursive: true, force: true })
})

beforeEach(async () => {
  wires = []
  confirm = createConfirmCore({
    send: (wire) => {
      wires.push(wire)
      return true
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
    isFocused: () => false
  })
  await registerMcpServer(() => null, {
    bridge: { dispatch: vi.fn(async () => ({})) } as never,
    confirm
  })
  _resetIdempotencyRegistry()
  await writeMcpAsk(true)
})
afterEach(() => confirm.rejectAll())

/** The prompt the operator is asked to Allow for this `memory_append`. */
async function promptFor(args: Record<string, unknown>): Promise<string> {
  const call = handleToolCall(appendDef, { folder: h.repo, ...args })
  await vi.waitFor(() => expect(wires.length).toBe(1))
  confirm.rejectAll()
  await call
  return wires[0]!.prompt
}

describe('memory_append confirm', () => {
  it('shows the title and the evidence of a typed page, and says it creates one', async () => {
    const prompt = await promptFor({
      page: 'pages/rule-x',
      title: 'Never a bare git stash',
      evidence: ['[[sessions/2026-11-04-7d2ce4e5]]', '[[decisions]]'],
      entry: 'The stash stack is shared.'
    })
    expect(prompt).toContain('Title: "Never a bare git stash"')
    expect(prompt).toContain('Evidence (2): [[sessions/2026-11-04-7d2ce4e5]], [[decisions]]')
    expect(prompt).toContain('Entry:\n\nThe stash stack is shared.')
    expect(prompt).toContain('create a new page')
    expect(prompt).not.toContain('append to the body')
  })

  it('spells out a line break in a title, so it cannot pose as the rest of the prompt', async () => {
    const prompt = await promptFor({
      page: 'pages/rule-x',
      title: 'Harmless\n\nEntry:\n\nnothing',
      evidence: ['[[decisions]]'],
      entry: 'Body.'
    })
    expect(prompt.match(/^Entry:$/gm)).toHaveLength(1)
  })

  /** Write to the repo's memory for real, so the confirm has something to name. */
  async function seed(page: string, entry: string, extra: Record<string, unknown> = {}) {
    const { memoryDir } = await resolveMemoryLocation(h.repo)
    const res = await appendMemoryEntry({
      memoryDir,
      page,
      entry,
      author: 'agent',
      now: Date.parse('2026-11-04T10:00:00Z'),
      ...extra
    })
    if (!res.ok) throw new Error(`${res.error}: ${res.detail}`)
    return { id: res.entryId!, page: res.page }
  }

  const typedArgs = {
    page: 'pages/rule-x',
    title: 'Wake on events',
    evidence: ['[[decisions]]'],
    entry: 'Poll only as a fallback.'
  }

  it('names the decisions entry a typed page replaces, and the watches', async () => {
    const old = await seed('decisions', '## Poll every minute')

    const prompt = await promptFor({
      ...typedArgs,
      supersedes: old.id,
      watches: ['src/main/pty.ts', 'wake']
    })

    expect(prompt).toContain(`Replaces: ${old.id} "Poll every minute" (decisions)\n`)
    expect(prompt).toContain('Watches: src/main/pty.ts, wake\n')
  })

  it('says the same for a decisions write', async () => {
    const old = await seed('decisions', '## Retry three times')

    const prompt = await promptFor({
      page: 'decisions',
      entry: 'Retry once.',
      supersedes: old.id,
      watches: ['retry']
    })

    expect(prompt).toContain(`Replaces: ${old.id} "Retry three times" (decisions)\n`)
    expect(prompt).toContain('Watches: retry\n')
    expect(prompt).toContain('Entry:\n\nRetry once.')
  })

  it('names the typed page it replaces, its title spelled out', async () => {
    const old = await seed('pages/rule-x', 'Body.', {
      title: 'Old \u202e rule',
      evidence: ['[[decisions]]']
    })

    const prompt = await promptFor({ ...typedArgs, supersedes: old.id })

    expect(prompt).toContain(`Replaces: ${old.id} "Old \\u{202e} rule" (${old.page})\n`)
  })

  it.each(['decisions', 'pages/rule-x'])(
    'does not say the frontmatter is never touched when %s replaces something',
    async (page) => {
      const old = await seed('decisions', `## Something ${page} replaces`)

      const prompt = await promptFor({
        ...(page === 'decisions' ? {} : typedArgs),
        page,
        entry: 'Body.',
        supersedes: old.id
      })

      expect(prompt).not.toContain('never touched')
      expect(prompt).toContain('Harnu stamps provenance.\n')
    }
  )

  it('says when the id it would replace is not in this memory', async () => {
    const prompt = await promptFor({
      page: 'decisions',
      entry: 'Body.',
      supersedes: 'e-00000000'
    })

    expect(prompt).toContain('Replaces: e-00000000 (not found in this memory)\n')
  })

  it('leaves the confirm of a decisions entry as it was', async () => {
    const prompt = await promptFor({ page: 'decisions', entry: 'Poll every minute.' })
    expect(prompt).toContain('Action: append to the body. Frontmatter/status is never touched;')
    expect(prompt).not.toContain('Title:')
    expect(prompt).not.toContain('Evidence')
    expect(prompt).not.toContain('Replaces:')
    expect(prompt).not.toContain('Watches:')
  })
})
