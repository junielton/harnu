/**
 * Automations P5 S-3 — where the notifications cursor waits while Harnu is closed (R-9).
 */
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { readCursorFile, writeCursorFile } from '../../src/main/automations/github-cursor-file'

let file: string

beforeEach(() => {
  file = join(mkdtempSync(join(tmpdir(), 'harnu-cursor-')), 'automations-github.json')
})

describe('the notifications cursor file', () => {
  it('round-trips the cursor, private to the user', async () => {
    await writeCursorFile(file, '2026-12-12T07:00:00.000Z')
    expect(await readCursorFile(file)).toBe('2026-12-12T07:00:00.000Z')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 1,
      notificationsCursor: '2026-12-12T07:00:00.000Z'
    })
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('reads no cursor from a missing, broken, other-version or non-date file', async () => {
    expect(await readCursorFile(file)).toBeNull()
    writeFileSync(file, '{not json')
    expect(await readCursorFile(file)).toBeNull()
    writeFileSync(
      file,
      JSON.stringify({ version: 2, notificationsCursor: '2026-12-12T07:00:00.000Z' })
    )
    expect(await readCursorFile(file)).toBeNull()
    writeFileSync(file, JSON.stringify({ version: 1, notificationsCursor: 'yesterday' }))
    expect(await readCursorFile(file)).toBeNull()
  })
})
