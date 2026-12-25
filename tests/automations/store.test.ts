/**
 * Automations P3 S-3 (AC-5): `<userData>/automations.json`.
 *
 * Against a real filesystem: the promise under test is about what is, and is not, on disk.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, statSync } from 'node:fs'
import * as path from 'node:path'
import { openAutomationsStore, type AutomationsState } from '../../src/main/automations/store'
import { realTmpdir } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>

const h = vi.hoisted(() => ({
  userDataDir: '',
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: IpcHandler): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))

let dir = ''
let file = ''

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-automations-store-'))
  file = path.join(dir, 'automations.json')
})

const stored = {
  id: 'a-1',
  name: 'Morning plan',
  enabled: true,
  subject: 'upkeep',
  origin: { by: 'migrated' },
  triggers: [{ kind: 'interval', everyMinutes: 30 }],
  conditions: [],
  do: { kind: 'prompt', prompt: 'plan' },
  folders: ['/org/proj/www'],
  mode: 'observe',
  model: 'haiku',
  effort: 'low',
  timeoutSeconds: 300,
  carryLastResult: false,
  allowNetwork: false,
  ifMissed: 'run-once',
  runOnBoot: false,
  notifyOn: 'silent',
  perFolder: { '/org/proj/www': { failureStreak: 0, seenKeys: [] } }
}

describe('unknown version', () => {
  const body = JSON.stringify({ version: 3, automations: [stored], bots: [{ id: 'b' }] })

  it('opens read-only, refuses every save with a message and never touches the file', async () => {
    await fs.writeFile(file, body)
    const before = statSync(file).mtimeMs

    const store = await openAutomationsStore(file)
    expect(store.readOnly).toMatch(/version 3/)
    expect(store.readOnly).toMatch(/update Harnu/i)
    // What can be read is shown.
    expect(store.state().automations.map((a) => a.id)).toEqual(['a-1'])

    await expect(
      store.transact((s) => ({ next: { ...s, automations: [] }, result: null }))
    ).rejects.toMatchObject({ code: 'AUTOMATIONS_READ_ONLY', message: store.readOnly })
    // A save that changes nothing is refused too: "every save".
    await expect(store.transact((s) => ({ next: s, result: null }))).rejects.toMatchObject({
      code: 'AUTOMATIONS_READ_ONLY'
    })

    expect(await fs.readFile(file, 'utf8')).toBe(body)
    expect(statSync(file).mtimeMs).toBe(before)
    expect(await fs.readdir(dir)).toEqual(['automations.json'])
  })

  it('does not run a migration over it', async () => {
    await fs.writeFile(file, body)
    let seeded = 0
    await openAutomationsStore(file, async () => {
      seeded += 1
      return { version: 1, automations: [] }
    })
    expect(seeded).toBe(0)
    expect(await fs.readFile(file, 'utf8')).toBe(body)
  })

  it('refuses every save through the app too, with the same message', async () => {
    await fs.writeFile(file, body)
    h.userDataDir = dir
    vi.resetModules()
    h.ipc.clear()
    const shell = await import('../../src/main/scheduler-shell')
    const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
    shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
    registerAutomationsIpc(() => null)
    await shell.whenSchedulerLoaded()
    const call = (channel: string, ...args: unknown[]): Promise<unknown> =>
      h.ipc.get(channel)!(null, ...(args as never[]))
    try {
      await expect(call('automations:list')).resolves.toMatchObject({
        readOnly: expect.stringMatching(/version 3/),
        items: [{ id: 'a-1' }]
      })
      const refused = { code: 'AUTOMATIONS_READ_ONLY' }
      for (const [channel, ...args] of [
        ['automations:save', { id: 'a-1', name: 'x' }],
        ['automations:setEnabled', 'a-1', false],
        ['automations:delete', 'a-1'],
        ['automations:runNow', 'a-1']
      ] as const) {
        await expect(call(channel, ...args), channel).rejects.toMatchObject(refused)
      }
      // P4 S-8: the old screen's `scheduler:*` channels are gone; what they called still refuses.
      await expect(shell.setWorkerPinned('a-1', true), 'pin').rejects.toMatchObject(refused)
      await expect(shell.tryAgain('a-1'), 'try again').rejects.toMatchObject(refused)
      const input = {
        folder: '/org/proj/www',
        name: 'n',
        prompt: 'p',
        everyMinutes: 5,
        mode: 'observe' as const
      }
      await expect(shell.createWorkerForAgent(input)).rejects.toMatchObject(refused)
      await expect(
        shell.updateWorkerForAgent({ id: 'a-1', set: { name: 'x' } })
      ).rejects.toMatchObject(refused)
      await expect(shell.deleteWorkerForAgent('a-1')).rejects.toMatchObject(refused)
      expect(await fs.readFile(file, 'utf8')).toBe(body)
    } finally {
      shell.stopSchedulerTicker()
    }
  })

  it('a file that cannot be understood at all is read-only as well, never read as empty', async () => {
    for (const broken of [
      '{ not json',
      '[]',
      '{"automations":[]}',
      '{"version":1,"automations":7}'
    ]) {
      await fs.writeFile(file, broken)
      const store = await openAutomationsStore(file)
      expect(store.readOnly, broken).toBeTruthy()
      await expect(store.transact((s) => ({ next: s, result: null }))).rejects.toMatchObject({
        code: 'AUTOMATIONS_READ_ONLY'
      })
      expect(await fs.readFile(file, 'utf8')).toBe(broken)
    }
  })
})

describe('a version 1 store', () => {
  const doc = (extra: Record<string, unknown> = {}): string =>
    JSON.stringify({ version: 1, automations: [stored], ...extra })
  const onDisk = async (): Promise<Record<string, unknown>> =>
    JSON.parse(await fs.readFile(file, 'utf8'))
  const rename =
    (id: string, name: string) =>
    (s: AutomationsState): { next: AutomationsState; result: null } => ({
      next: { ...s, automations: s.automations.map((a) => (a.id === id ? { ...a, name } : a)) },
      result: null
    })

  it('opens writable, and queued saves never lose one another', async () => {
    await fs.writeFile(file, doc())
    const store = await openAutomationsStore(file)
    expect(store.readOnly).toBeUndefined()

    await Promise.all(
      ['b', 'c', 'd'].map((id) =>
        store.transact((s) => ({
          next: { ...s, automations: [...s.automations, { ...s.automations[0], id }] },
          result: null
        }))
      )
    )
    await store.transact(rename('c', 'third'))

    const written = (await onDisk()).automations as Array<{ id: string; name: string }>
    expect(written.map((a) => a.id)).toEqual(['a-1', 'b', 'c', 'd'])
    expect(written[2].name).toBe('third')
    expect(await fs.readdir(dir)).toEqual(['automations.json'])
  })

  it('writes nothing when nothing changed', async () => {
    await fs.writeFile(file, doc())
    const store = await openAutomationsStore(file)
    const body = await fs.readFile(file, 'utf8')
    await store.transact((s) => ({ next: { ...s }, result: null }))
    expect(await fs.readFile(file, 'utf8')).toBe(body)
  })

  it('a failed write leaves the state as it was', async () => {
    const blocked = path.join(dir, 'not-a-dir')
    await fs.writeFile(blocked, 'x')
    const store = await openAutomationsStore(path.join(blocked, 'automations.json'), async () => ({
      version: 1,
      automations: []
    }))
    // The seed could not be written: read-only, and nothing was lost.
    expect(store.readOnly).toBeTruthy()

    await fs.writeFile(file, doc())
    const writable = await openAutomationsStore(file)
    await fs.rm(file)
    await fs.mkdir(file)
    await expect(writable.transact(rename('a-1', 'renamed'))).rejects.toThrow()
    expect(writable.state().automations[0].name).toBe('Morning plan')
  })

  it('keeps an entry it cannot read instead of dropping it on the next save', async () => {
    await fs.writeFile(file, doc({ automations: [stored, { id: 'bad', triggers: 7 }] }))
    const store = await openAutomationsStore(file)
    await store.transact(rename('a-1', 'renamed'))
    expect((await onDisk()).unmigrated).toEqual([
      { raw: { id: 'bad', triggers: 7 }, reason: expect.any(String) }
    ])
  })

  it('keeps a folder-gone pause on the next load', async () => {
    const paused = { why: 'folder-gone', since: 10 }
    await fs.writeFile(
      file,
      doc({
        automations: [
          {
            ...stored,
            perFolder: { '/org/proj/www': { failureStreak: 0, seenKeys: [], paused } }
          }
        ]
      })
    )
    const store = await openAutomationsStore(file)
    expect(store.state().automations[0].perFolder['/org/proj/www'].paused).toEqual(paused)
  })
})

// ── Automations P5 S-4: the per-subject queue and the seen keys ───────────────

describe('P5 S-4 queue and seen keys', () => {
  const read = async (perFolder: unknown) => {
    const { parseAutomationsFile } = await import('../../src/main/automations/store')
    const { state } = parseAutomationsFile(
      JSON.stringify({
        version: 1,
        automations: [
          {
            id: 'a1',
            folders: ['/w'],
            triggers: [{ kind: 'pr', on: 'merged' }],
            do: { kind: 'prompt', prompt: 'x' },
            perFolder: { '/w': perFolder }
          }
        ]
      })
    )
    return state.automations[0].perFolder['/w']
  }

  it('reads a stored queue and keeps the clock slot beside it', async () => {
    const q = { subject: 'pr:o/r#1', key: 'k', line: 'Trigger: x', also: ['j'], at: 1, closesAt: 2 }
    const s = await read({ queue: [q], pending: { key: 'manual', line: 'manual', at: 5 } })
    expect(s.queue).toEqual([q])
    expect(s.pending).toEqual({ key: 'manual', line: 'manual', at: 5 })
  })

  it('drops a malformed queue entry, a repeated subject, and phase 3 string keys', async () => {
    const good = { subject: 'pr:o/r#1', key: 'k', line: 'Trigger: x', also: [], at: 1, closesAt: 2 }
    const s = await read({
      queue: [
        good,
        { ...good, key: 'k2' },
        { subject: 'x' },
        'nope',
        { ...good, subject: 'b', also: [3] }
      ],
      seenKeys: ['old-string', { key: 'k0', at: 3 }, { key: 7, at: 1 }]
    })
    expect(s.queue).toEqual([good])
    expect(s.seenKeys).toEqual([{ key: 'k0', at: 3 }])
  })

  it('has no queue field when none is stored', async () => {
    expect('queue' in (await read({ queue: [] }))).toBe(false)
    expect('queue' in (await read({ queue: 'x' }))).toBe(false)
  })

  // T90: a held entry that lost its hold on a read started the run it was holding back.
  it('keeps an own-run hold with its probes, and drops a malformed one', async () => {
    const q = {
      subject: 'file:notes.md',
      key: 'k',
      line: 'Trigger: x',
      also: [],
      at: 1,
      closesAt: 2
    }
    const probes = [
      { kind: 'write', file: '/www/notes.md', mtimeMs: 5 },
      { kind: 'settle', by: 'sid-1' }
    ]
    const s = await read({
      queue: [
        { ...q, ownHold: { probes } },
        { ...q, subject: 'file:a', ownHold: { probes: [{ kind: 'write', file: 3 }] } },
        { ...q, subject: 'file:b', ownHold: { probes: [] } },
        { ...q, subject: 'file:c', ownHold: 'yes' }
      ]
    })
    expect(s.queue).toEqual([
      { ...q, ownHold: { probes } },
      { ...q, subject: 'file:a' },
      { ...q, subject: 'file:b' },
      { ...q, subject: 'file:c' }
    ])
  })

  // P5 S-5 (R-11)
  it('keeps a held run and the many-events mark, and drops a malformed one', async () => {
    const q = { subject: 'pr:o/r#1', key: 'k', line: 'Trigger: x', also: [], at: 1, closesAt: 2 }
    const s = await read({
      queue: [
        { ...q, held: true },
        { ...q, subject: 'pr:o/r#2', held: 'yes' }
      ],
      manyEvents: { since: 7, answer: 'all' }
    })
    expect(s.queue).toEqual([
      { ...q, held: true },
      { ...q, subject: 'pr:o/r#2' }
    ])
    expect(s.manyEvents).toEqual({ since: 7, answer: 'all' })
    expect((await read({ manyEvents: { since: 7 } })).manyEvents).toEqual({ since: 7 })
    expect((await read({ manyEvents: { since: 7, answer: 'x' } })).manyEvents).toEqual({ since: 7 })
    expect('manyEvents' in (await read({ manyEvents: { since: 'x' } }))).toBe(false)
    expect('manyEvents' in (await read({ manyEvents: 3 }))).toBe(false)
  })
})
