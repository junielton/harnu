/**
 * Automations P5 S-3 and stp-16 — where the notifications cursor waits while Harnu is closed (R-9),
 * with the hints its reads left unconfirmed (R-12), written together so neither goes without the other.
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { readGithubState, writeGithubState } from '../../src/main/automations/github-cursor-file'
import type { Hint } from '../../src/main/automations/github-confirm-core'
import { mkRealTmp } from '../helpers/tmp'

let file: string

beforeEach(() => {
  file = join(mkRealTmp('harnu-cursor-'), 'automations-github.json')
})

const HINT: Hint = {
  repo: 'org/repo',
  number: 418,
  on: 'review-requested',
  since: '2026-12-12T06:00:00.000Z',
  arrivedAt: 1_765_000_000_000
}

describe('the notifications cursor file', () => {
  it('round-trips the cursor and the held hints, private to the user', async () => {
    await writeGithubState(file, { cursor: '2026-12-12T07:00:00.000Z', hints: [HINT] })
    expect(await readGithubState(file)).toEqual({
      cursor: '2026-12-12T07:00:00.000Z',
      hints: [HINT]
    })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 1,
      notificationsCursor: '2026-12-12T07:00:00.000Z',
      hints: [HINT]
    })
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('a file an older Harnu wrote (no hints) reads with none', async () => {
    writeFileSync(
      file,
      JSON.stringify({ version: 1, notificationsCursor: '2026-12-12T07:00:00.000Z' })
    )
    expect(await readGithubState(file)).toEqual({ cursor: '2026-12-12T07:00:00.000Z', hints: [] })
  })

  it('drops a hint it cannot read, keeps the others', async () => {
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        notificationsCursor: '2026-12-12T07:00:00.000Z',
        hints: [
          HINT,
          { ...HINT, on: 'merged' },
          { ...HINT, number: -1 },
          { ...HINT, since: 'x' },
          7
        ]
      })
    )
    expect((await readGithubState(file)).hints).toEqual([HINT])
  })

  it('reads no cursor and no hints from a missing, broken, other-version or non-date file', async () => {
    const empty = { cursor: null, hints: [] }
    expect(await readGithubState(file)).toEqual(empty)
    writeFileSync(file, '{not json')
    expect(await readGithubState(file)).toEqual(empty)
    writeFileSync(
      file,
      JSON.stringify({ version: 2, notificationsCursor: '2026-12-12T07:00:00.000Z', hints: [HINT] })
    )
    expect(await readGithubState(file)).toEqual(empty)
    writeFileSync(file, JSON.stringify({ version: 1, notificationsCursor: 'yesterday' }))
    expect(await readGithubState(file)).toEqual(empty)
  })
})
