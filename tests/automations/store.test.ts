/**
 * Automations P3 S-3 (AC-5): `<userData>/automations.json`.
 *
 * Against a real filesystem: the promise under test is about what is, and is not, on disk.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { promises as fs, statSync } from 'node:fs'
import * as path from 'node:path'
import { openAutomationsStore } from '../../src/main/automations/store'
import { realTmpdir } from '../helpers/tmp'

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
  const body = JSON.stringify({ version: 2, automations: [stored], bots: [{ id: 'b' }] })

  it('opens read-only, refuses every save with a message and never touches the file', async () => {
    await fs.writeFile(file, body)
    const before = statSync(file).mtimeMs

    const store = await openAutomationsStore(file)
    expect(store.readOnly).toMatch(/version 2/)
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
