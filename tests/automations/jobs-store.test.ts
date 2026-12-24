/**
 * Automations P6 S-1 (AC-4): `<userData>/workers.json`.
 *
 * Against a real filesystem: the promise under test is about what is, and is not, on disk.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { promises as fs, statSync } from 'node:fs'
import * as path from 'node:path'
import { openJobsStore, type JobsState } from '../../src/main/automations/jobs-store'
import { createJob, step } from '../../src/main/automations/jobs-core'
import {
  FINISHED_KEPT_MS,
  type JobInput,
  type WorkerJob
} from '../../src/main/automations/jobs-types'
import { realTmpdir } from '../helpers/tmp'

const T0 = Date.UTC(2026, 11, 24, 9, 0, 0)
const now = (): number => T0 + 120_000

let dir = ''
let file = ''

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-workers-store-'))
  file = path.join(dir, 'workers.json')
})

/** A job with something in every part a restart must keep. */
function busyJob(id = 'w-1'): WorkerJob {
  let job = createJob(
    {
      id,
      goal: 'Take #412 to merge',
      brief: 'The login form.',
      folder: '/org/proj/www',
      branch: 'feature/login-form',
      origin: { by: 'operator' },
      finish: { kind: 'pr', repo: 'org/repo', number: 412 },
      wakes: [
        { kind: 'pr', on: 'check-red' },
        { kind: 'pr', on: 'conflict' }
      ],
      pr: { repo: 'org/repo', number: 412 },
      sourceSessionId: 'op-1'
    },
    T0
  )
  const env = { window: true, usageLimited: false, folderBusy: false, awake: 0 }
  const send = (input: JobInput, at: number): void => {
    job = step(job, input, at).job
  }
  send({ type: 'beat', env }, T0)
  send({ type: 'delivered', key: job.sending!.key, sessionId: 's-1' }, T0)
  send({ type: 'turn-start', foreign: [{ path: 'a.ts', hash: '1' }] }, T0 + 1)
  send({ type: 'tree', tree: [{ path: 'b.ts', hash: '2' }] }, T0 + 2)
  send({ type: 'talk', sessionId: 'op-1', files: [{ path: 'a.ts', hash: '1' }] }, T0 + 3)
  send({ type: 'turn-end', contextPercent: 41 }, T0 + 4)
  send({ type: 'events', events: [{ key: 'k1', line: 'check failed', label: 'check failed' }] }, T0)
  send({ type: 'beat', env: { ...env, window: false } }, T0 + 60_000)
  send(
    { type: 'facts', facts: { checks: 'failing', headSha: '4be1c02', greens: 0, mergeable: 'X' } },
    T0 + 60_000
  )
  return job
}

const add = (store: Awaited<ReturnType<typeof openJobsStore>>, job: WorkerJob): Promise<void> =>
  store.transact((s: JobsState) => ({
    next: { ...s, jobs: [...s.jobs, job] },
    result: undefined
  }))

describe('round trip and version', () => {
  it('opens empty with no file and writes nothing until a change', async () => {
    const store = await openJobsStore(file, now)
    expect(store.readOnly).toBeUndefined()
    expect(store.state()).toEqual({ version: 1, jobs: [] })
    await store.transact((s) => ({ next: s, result: null }))
    expect(await fs.readdir(dir)).toEqual([])
  })

  it('keeps the queue, seen keys, counts and every other field across a restart', async () => {
    const job = busyJob()
    expect(job).toMatchObject({
      wakeCount: 0,
      waiting: 'window',
      contextPercent: 41,
      tree: [{ path: 'b.ts', hash: '2' }],
      asked: [{ path: 'a.ts', hash: '1' }],
      talk: { sessionId: 'op-1', sent: 1 }
    })
    expect(job.queue).toHaveLength(1)
    expect(job.seenKeys.map((s) => s.key)).toEqual(['k1'])

    const first = await openJobsStore(file, now)
    await add(first, job)
    expect(JSON.parse(await fs.readFile(file, 'utf8')).version).toBe(1)

    const second = await openJobsStore(file, now)
    expect(second.state().jobs).toEqual([job])
    expect(first.state().jobs).toEqual([job])
  })

  it('keeps a count, a wake in flight and a back-off across a restart', async () => {
    const job: WorkerJob = {
      ...busyJob(),
      wakeCount: 7,
      failureStreak: 2,
      wakeSent: 2,
      sending: { key: 'k1', at: T0 },
      backoff: { attempts: 2, retryAt: T0 + 300_000, since: T0, resetAt: T0 + 300_000 },
      limited: { since: T0, resetAt: T0 + 300_000 },
      current: { key: 'k0', kind: 'event', line: 'x', at: T0, counted: true },
      turn: { startedAt: T0, foreign: [] },
      ask: { kind: 'question', text: 'Which?', options: ['a', 'b'] },
      heldAsk: { kind: 'confirm', text: 'Done.' }
    }
    const first = await openJobsStore(file, now)
    await add(first, job)
    expect((await openJobsStore(file, now)).state().jobs).toEqual([job])
  })

  it('serializes writes, so two at once both land', async () => {
    const store = await openJobsStore(file, now)
    await Promise.all([add(store, busyJob('w-1')), add(store, busyJob('w-2'))])
    expect((await openJobsStore(file, now)).state().jobs.map((j) => j.id)).toEqual(['w-1', 'w-2'])
  })

  it('a failed write leaves memory as it was', async () => {
    const store = await openJobsStore(path.join(dir, 'taken', 'workers.json'), now)
    await fs.writeFile(path.join(dir, 'taken'), 'a file where a folder should be')
    await expect(add(store, busyJob())).rejects.toThrow()
    expect(store.state().jobs).toEqual([])
  })

  it('opens an unknown version read-only, shows what it can and never touches the file', async () => {
    const body = JSON.stringify({ version: 2, jobs: [busyJob()], extra: true })
    await fs.writeFile(file, body)
    const before = statSync(file).mtimeMs

    const store = await openJobsStore(file, now)
    expect(store.readOnly).toMatch(/version 2/)
    expect(store.readOnly).toMatch(/update Harnu/i)
    expect(store.state().jobs.map((j) => j.id)).toEqual(['w-1'])
    for (const next of [(s: JobsState) => ({ ...s, jobs: [] }), (s: JobsState) => s]) {
      await expect(store.transact((s) => ({ next: next(s), result: null }))).rejects.toMatchObject({
        code: 'WORKERS_READ_ONLY',
        message: store.readOnly
      })
    }
    expect(await fs.readFile(file, 'utf8')).toBe(body)
    expect(statSync(file).mtimeMs).toBe(before)
    expect(await fs.readdir(dir)).toEqual(['workers.json'])
  })

  it.each([
    ['broken JSON', '{"version": 1,'],
    ['not an object', '[]'],
    ['no list of jobs', '{"version":1}']
  ])('opens %s read-only', async (_name, body) => {
    await fs.writeFile(file, body)
    const store = await openJobsStore(file, now)
    expect(store.readOnly).toBeTruthy()
    expect(store.state().jobs).toEqual([])
    expect(await fs.readFile(file, 'utf8')).toBe(body)
  })

  it('keeps an entry it cannot read instead of dropping it', async () => {
    await fs.writeFile(
      file,
      JSON.stringify({ version: 1, jobs: [{ id: 'broken' }, busyJob('w-1')] })
    )
    const store = await openJobsStore(file, now)
    expect(store.state().jobs.map((j) => j.id)).toEqual(['w-1'])
    await add(store, busyJob('w-2'))
    const again = await openJobsStore(file, now)
    expect(again.state().unreadable).toEqual([
      { raw: { id: 'broken' }, reason: expect.any(String) }
    ])
  })

  it('drops a part that is not well formed and keeps the job', async () => {
    const job = { ...busyJob(), heldAsk: 'confirm', backoff: { attempts: 1 } }
    await fs.writeFile(file, JSON.stringify({ version: 1, jobs: [job] }))
    const [read] = (await openJobsStore(file, now)).state().jobs
    expect(read.id).toBe('w-1')
    expect(read.heldAsk).toBeUndefined()
    expect(read.backoff).toBeUndefined()
  })

  it('keeps a finished job 90 days', async () => {
    const ended = step(busyJob(), { type: 'end' }, T0 + 60_000).job
    const first = await openJobsStore(file, now)
    await add(first, ended)
    const at = T0 + 60_000 + FINISHED_KEPT_MS
    expect((await openJobsStore(file, () => at - 1)).state().jobs).toHaveLength(1)
    const later = await openJobsStore(file, () => at)
    expect(later.state().jobs).toEqual([])
    await add(later, busyJob('w-2'))
    expect(JSON.parse(await fs.readFile(file, 'utf8')).jobs.map((j: WorkerJob) => j.id)).toEqual([
      'w-2'
    ])
  })
})
