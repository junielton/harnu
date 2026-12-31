/**
 * O3: the handoff is still written for a folder whose digests are off, and it does not quote the
 * conversation of a session of such a folder. The real writer over a real repository.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  ipcMain: { handle: (): void => {} }
}))

import { createHandoffWriter, type HandoffDeps } from '../src/main/memory-handoff'
import { buildMemoryWrite, memoryDirFor } from '../src/main/mcp/memory-core'
import { setSessionDigests } from '../src/main/session-digests'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const T0 = Date.parse('2026-12-23T13:00:00.000Z')
const SID = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'
const OTHER = '99999999-0000-4000-8000-000000000009'

let tmp: string
let repo: string
let elsewhere: string

beforeEach(() => {
  tmp = mkRealTmp('digest-handoff-')
  userData.dir = join(tmp, 'userData')
  repo = join(tmp, 'proj')
  elsewhere = join(tmp, 'other-checkout')
  mkdirSync(repo)
  mkdirSync(elsewhere)
  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' })
  }
  git('init', '-q', '-b', 'main')
  git(
    '-c',
    'user.name=Dev',
    '-c',
    'user.email=dev@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'chore: start'
  )
})

afterEach(() => rmSync(tmp, { recursive: true, force: true }))

/** A digest page of `sessionId` on `main`, saying `said` and asking `asked`. */
function digest(sessionId: string, said: string, asked: string): void {
  const sessions = join(memoryDirFor(repo), 'sessions')
  mkdirSync(sessions, { recursive: true })
  const short = sessionId.slice(0, 8)
  writeFileSync(
    join(sessions, `2026-12-23-${short}.md`),
    buildMemoryWrite({
      existing: '',
      entry: `# T\n\n_Session \`${short}\` · ended · auto-digest · evidence: commits_\n\n## Last message\n\n> ${said}\n\n## Open questions\n\n> - ${asked}`,
      provenance: { author: 'agent', at: '2026-12-23', branch: 'main', sessionId },
      mode: 'append'
    })
  )
}

/** Writes the handoff of session {@link SID}, which ran in `repo`, and returns the page. */
async function handoff(over: Partial<HandoffDeps> = {}): Promise<string> {
  await createHandoffWriter({
    now: () => T0,
    locale: () => 'en',
    prs: async () => null,
    log: () => undefined,
    folderOfSession: async (id) => (id === OTHER ? elsewhere : undefined),
    ...over
  })(repo, SID)
  return readFileSync(join(memoryDirFor(repo), 'hot.md'), 'utf8')
}

describe('the handoff of a folder with session digests off', () => {
  it('quotes its own session while the folder is on', async () => {
    digest(SID, 'The importer is done.', 'Ship it now?')
    const page = await handoff()
    expect(page).toContain('The importer is done.')
    expect(page).toContain('Ship it now?')
  })

  it('is still written from git, and quotes nothing of its own session', async () => {
    digest(SID, 'The importer is done.', 'Ship it now?')
    await setSessionDigests(repo, false)
    const page = await handoff()
    expect(page).toContain('## Branch')
    expect(page).toContain('chore: start')
    expect(page).not.toContain('The importer is done.')
    expect(page).not.toContain('Ship it now?')
    expect(page).not.toContain('## Last session')
    expect(page).not.toContain('## Open questions')
    expect(page).toContain('## Next action\n\n- —')
  })

  it('does not borrow the quote of a session whose folder is off', async () => {
    digest(OTHER, 'Said in the other checkout.', 'Which port?')
    expect(await handoff()).toContain('Said in the other checkout.')

    await setSessionDigests(elsewhere, false)
    const page = await handoff()
    expect(page).not.toContain('Said in the other checkout.')
    expect(page).not.toContain('Which port?')
    expect(page).toContain('## Branch')
  })

  // A session nobody can place is taken to have run where the handoff is asked for.
  it('borrows nothing it cannot place, for a folder that is off', async () => {
    digest('11111111-0000-4000-8000-000000000001', 'From a gone transcript.', 'Keep it?')
    expect(await handoff()).toContain('From a gone transcript.')
    await setSessionDigests(repo, false)
    expect(await handoff()).not.toContain('From a gone transcript.')
  })

  it('quotes nothing while the switch file cannot be read', async () => {
    digest(SID, 'The importer is done.', 'Ship it now?')
    mkdirSync(userData.dir, { recursive: true })
    writeFileSync(join(userData.dir, 'session-digests.json'), '{ not json')
    const page = await handoff()
    expect(page).toContain('## Branch')
    expect(page).not.toContain('The importer is done.')
    expect(page).not.toContain('Ship it now?')
  })

  it('quotes again once the folder is on again', async () => {
    digest(SID, 'The importer is done.', 'Ship it now?')
    await setSessionDigests(repo, false)
    await setSessionDigests(repo, true)
    expect(await handoff()).toContain('The importer is done.')
  })
})

// What an agent is told about the borrowed quote: a session with an open question is not "empty".
it('harnu-features says a session borrows only when it concluded and asked nothing', () => {
  const doc = readFileSync(join(__dirname, '../docs/harnu-features.md'), 'utf8')
  expect(doc.replace(/\s+/g, ' ')).toContain('A session that concluded and asked nothing leaves')
})
