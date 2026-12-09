/**
 * Missions v4 · S-24 · AC-67 (kept by S-40) — a mission is in one format at a time.
 *
 * Every verb is v4-shaped now (S-40 removed the v3 verbs and the v3 shape of the kept ones), but a v3
 * record may still be on disk. This suite drives the WIRED handlers (the array `server.ts` registers)
 * through the catalog schema and the gate's translation, the way a real call arrives, and proves:
 *
 *  1. a verb that writes, on a v3 mission, converts it on its first write: a v4 copy, the v3 file's
 *     bytes untouched (AC-22);
 *  2. once a mission has a v4 copy, an older-shaped call to a kept verb is refused and writes nothing,
 *     in either format;
 *  3. `mission_create` takes the v4 shape alone: an older argument is refused by the strict schema.
 *
 * Plus what the routing rests on: a name both formats share serves the record in the format it is
 * in; the caller is built from the transport and never from an argument; the facts a verb reads are
 * computed on the server; and a step added after a close request clears the request (decision 14),
 * shown through what the operator sees.
 *
 * The v3 record is a copy of the frozen real file under `tests/fixtures/missions-v4-compat/`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs, readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { toolByName } from '../src/main/mcp/tool-catalog'
import { buildPlanInput } from '../src/main/mcp/plan-input'
import { parseToolInput } from '../src/main/mcp/validate'
import { readMissionRecord } from '../src/main/missions/record-store'
import { runV4 } from '../src/main/missions/verbs'
import type { StepInput } from '../src/main/missions/state'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({ userDataDir: '' }))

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

/** The owner of the frozen v3 mission `mnt-5c0de001`, so the same session leads the v3 and the v4 missions here. */
const LEADER = '3f1c9a52-7d4e-4b8a-9c21-5e6a0b7d8f10'
const STRANGER = 'e0e0e0e0-0000-4000-8000-000000000001'
const FIXTURE_V3 = path.join(__dirname, 'fixtures', 'missions-v4-compat', 'missions')
const V3_FILE = 'mnt-5c0de001-modern-active.md'
const V3_ID = 'mnt-5c0de001'

type Result = {
  isError: boolean
  text: string
  json: Record<string, unknown>
}
type Handler = (
  args: Record<string, unknown>,
  ctx: Record<string, unknown>
) => Promise<{
  isError?: boolean
  content: Array<{ text?: string }>
}>

let repo = ''
let other = ''
let handlers: Record<string, Handler>
let setInputs: (fn: ((root: string) => Record<string, StepInput>) | null) => void

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-dual-ud-'))
  const mod = await import('../src/main/mcp/tool-handlers')
  handlers = Object.fromEntries(mod.WIRED_TOOLS.map((t) => [t.op, t.handler as unknown as Handler]))
  setInputs = (fn) => mod._setStepInputsForTest(fn ? async (root) => fn(root) : null)
})

beforeEach(async () => {
  repo = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-dual-repo-'))
  other = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-dual-other-'))
  setInputs(() => ({}))
})

afterAll(async () => {
  setInputs(null)
  await fs.rm(h.userDataDir, { recursive: true, force: true })
})

/** One call the way it arrives: catalog schema, then the gate's validation, then the handler. */
async function call(
  op: string,
  args: Record<string, unknown>,
  ctx: Record<string, unknown> = {}
): Promise<Result> {
  const def = toolByName(op as never)!
  const parsed = def.inputSchema.safeParse({ folder: repo, ...args })
  if (!parsed.success) {
    return { isError: true, text: `SCHEMA: ${parsed.error.message}`, json: {} }
  }
  const input = parsed.data as Record<string, unknown>
  const folder = typeof input.folder === 'string' ? input.folder : undefined
  const gate = parseToolInput(op as never, buildPlanInput(op as never, input, folder))
  if (!gate.ok) return { isError: true, text: `GATE: ${JSON.stringify(gate)}`, json: {} }
  const res = await handlers[op](input, {
    folder: folder ?? '',
    folders: [],
    denyFolders: [],
    bridge: undefined,
    ...ctx
  })
  const text = res.content[0]?.text ?? ''
  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    // an error line, not JSON
  }
  return { isError: res.isError === true, text, json }
}

const ok = (r: Result): Result => {
  expect(r.isError, r.text).toBe(false)
  return r
}

const sha = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex')

const dir = (root: string, name: string): string => path.join(root, '.harnu', name)
const filesOf = (root: string, name: string): string[] => {
  try {
    return readdirSync(dir(root, name)).filter((n) => n.endsWith('.md'))
  } catch {
    return []
  }
}
const readAll = (root: string, name: string): Record<string, string> =>
  Object.fromEntries(
    filesOf(root, name).map((n) => [n, readFileSync(path.join(dir(root, name), n), 'utf8')])
  )

/** A v3 mission: the frozen real file, copied under the throwaway repo's `.harnu/missions/`. */
async function createV3(): Promise<string> {
  await fs.mkdir(dir(repo, 'missions'), { recursive: true })
  await fs.copyFile(path.join(FIXTURE_V3, V3_FILE), path.join(dir(repo, 'missions'), V3_FILE))
  return V3_ID
}

const V4_CREATE = {
  title: 'Export the report as CSV',
  doneWhen: 'The CSV export is merged and a spreadsheet opens it',
  sessionId: LEADER,
  steps: [
    {
      title: 'Add the CSV exporter',
      criteria: [{ text: 'The pull request is merged', fact: 'pr-merged' }]
    }
  ]
}

async function createV4(): Promise<string> {
  return ok(await call('mission_create', V4_CREATE)).json.id as string
}

describe('a mission is in one format at a time', () => {
  it('a v4-shaped verb on a v3 mission converts it: a v4 copy, and the v3 file untouched', async () => {
    const id = await createV3()
    const v3Before = readAll(repo, 'missions')
    expect(Object.keys(v3Before)).toHaveLength(1)
    expect(filesOf(repo, 'missions-v4')).toEqual([])

    ok(
      await call('mission_add_ac', {
        missionId: id,
        stepId: 'stp-1',
        text: 'The export opens in a spreadsheet',
        by: 'session',
        sessionId: LEADER
      })
    )

    // The copy exists and holds the change; the v3 file is byte-for-byte what it was.
    const copy = await readMissionRecord(repo, id)
    expect(copy.ok && copy.source).toBe('v4')
    expect(filesOf(repo, 'missions-v4')).toHaveLength(1)
    expect(sha(JSON.stringify(readAll(repo, 'missions')))).toBe(sha(JSON.stringify(v3Before)))
    const step = copy.ok ? copy.record.steps.find((s) => s.id === 'stp-1') : undefined
    expect(step?.acs.map((a) => a.text)).toContain('The export opens in a spreadsheet')

    // From here the mission answers in v4.
    const get = ok(await call('mission_get', { missionId: id, sessionId: LEADER }))
    expect(get.json.source).toBe('v4')
  })

  it('an older-shaped call to a kept verb on a mission that has a v4 copy is refused, and writes nothing', async () => {
    const id = await createV3()
    ok(
      await call('mission_add_ac', {
        missionId: id,
        stepId: 'stp-1',
        text: 'The export opens in a spreadsheet',
        by: 'session',
        sessionId: LEADER
      })
    )
    const v3Before = readAll(repo, 'missions')
    const v4Before = readAll(repo, 'missions-v4')

    // The v3 shape of each: a step with `verification` and no criterion, a blocker cleared by its
    // reason, a Log entry of the v3 kind `progress`.
    const refused: Array<[string, Record<string, unknown>]> = [
      [
        'mission_add_step',
        { missionId: id, title: 'Add a step', verification: 'verifier', reason: 'more work' }
      ],
      ['mission_clear_blocker', { missionId: id, reason: 'the key arrived' }],
      ['mission_log', { missionId: id, kind: 'progress', note: 'Half way there' }]
    ]
    for (const [op, args] of refused) {
      const r = await call(op, { ...args, sessionId: LEADER })
      expect(r.isError, `${op}: ${r.text}`).toBe(true)
    }
    expect(readAll(repo, 'missions')).toEqual(v3Before)
    expect(readAll(repo, 'missions-v4')).toEqual(v4Before)
  })

  it('mission_create takes the v4 shape alone: an older argument is refused by the strict schema, and nothing is written', async () => {
    const v4 = await createV4()
    expect(filesOf(repo, 'missions-v4').some((n) => n.startsWith(v4))).toBe(true)
    expect(filesOf(repo, 'missions')).toEqual([])

    const before = [readAll(repo, 'missions'), readAll(repo, 'missions-v4')]
    for (const retired of [
      { declaredEnd: { kind: 'code', target: 'the CSV export', evidence: 'the PR is merged' } },
      { steward: false },
      { campaignId: 'cmp-ca0001aa', chapterId: 'ch-1' },
      { linkedCard: 'T358-mission-progress' },
      { scope: [{ kind: 'worktree', ref: 'docs/spec.md' }] }
    ]) {
      const r = await call('mission_create', { ...V4_CREATE, ...retired })
      expect(r.isError, JSON.stringify(retired)).toBe(true)
      expect(r.text, JSON.stringify(retired)).toMatch(/Unrecognized key/i)
    }
    // A v4 call that lacks `doneWhen` is refused too: the sentence is what the mission is for.
    const { doneWhen: _doneWhen, ...noDoneWhen } = V4_CREATE
    const bare = await call('mission_create', noDoneWhen)
    expect(bare.isError).toBe(true)
    expect([readAll(repo, 'missions'), readAll(repo, 'missions-v4')]).toEqual(before)
  })
})

describe('the names both formats share serve the record in the format it is in', () => {
  it('mission_get and mission_list read a v3 mission and change no byte; mission_log, as the first write, converts it by copy', async () => {
    const id = await createV3()
    const before = readAll(repo, 'missions')
    const read = ok(await call('mission_get', { missionId: id, sessionId: LEADER }))
    expect(read.json.source).toBe('v3-mission')
    ok(await call('mission_list', {}))
    expect(filesOf(repo, 'missions-v4')).toEqual([])
    expect(readAll(repo, 'missions')).toEqual(before)

    ok(
      await call('mission_log', {
        missionId: id,
        note: 'A note on the v3 mission',
        sessionId: LEADER
      })
    )
    // The write went to the v4 copy; the v3 file is byte for byte what it was.
    expect(filesOf(repo, 'missions-v4')).toHaveLength(1)
    expect(readAll(repo, 'missions')).toEqual(before)
    const copy = (await readMissionRecord(repo, id)) as { ok: true; log: string; source: string }
    expect(copy.source).toBe('v4')
    expect(copy.log).toContain('A note on the v3 mission')
  })

  it('mission_log, mission_set_blocker and mission_clear_blocker write the v4 record of a v4 mission', async () => {
    const id = await createV4()
    ok(
      await call('mission_log', {
        missionId: id,
        note: 'A decision',
        kind: 'decision',
        sessionId: LEADER
      })
    )
    const blocked = ok(
      await call('mission_set_blocker', {
        missionId: id,
        reason: 'The STAGING_API_KEY is missing from the shared vault',
        ask: 'Add the staging key',
        unblocks: 'the export can run',
        owner: 'operator',
        sessionId: LEADER
      })
    )
    expect(blocked.json.blockerId).toMatch(/^blk-\d+$/)
    expect(filesOf(repo, 'missions')).toEqual([])
    const log = (await readMissionRecord(repo, id)) as { ok: true; log: string }
    expect(log.log).toContain('A decision')

    // An operator-owned blocker is the operator's to clear, not a session's.
    const cleared = await call('mission_clear_blocker', {
      missionId: id,
      blockerId: blocked.json.blockerId,
      sessionId: LEADER
    })
    expect(cleared.isError).toBe(true)
    expect(cleared.text).toMatch(/^OPERATOR_ONLY:/)
  })

  it('mission_list answers both: a v3 mission as before, a v4 one as a row, a converted one once', async () => {
    const v3 = await createV3()
    const v4 = await createV4()
    const rows = ok(await call('mission_list', {})).json.missions as Array<Record<string, unknown>>
    // A v3-file mission is a row like any other, marked `v3`; the v4 row says `v4`.
    expect(rows.find((r) => r.id === v3)).toMatchObject({ format: 'v3', leads: LEADER })
    const v4Row = rows.find((r) => r.id === v4)
    expect(v4Row).toMatchObject({ title: 'Export the report as CSV', leads: LEADER, format: 'v4' })
    expect(String(v4Row?.headline)).toMatch(/step/)

    ok(
      await call('mission_add_ac', {
        missionId: v3,
        stepId: 'stp-1',
        text: 'The export opens in a spreadsheet',
        by: 'session',
        sessionId: LEADER
      })
    )
    const after = ok(await call('mission_list', {})).json.missions as Array<Record<string, unknown>>
    expect(after.filter((r) => r.id === v3)).toHaveLength(1)
    expect(after.find((r) => r.id === v3)?.format).toBe('v4')
  })
})

describe('the caller is built from the transport, and the facts on the server', () => {
  it('an ordinary client is a session and a scoped observer is a worker; an argument never changes the kind', async () => {
    const id = await createV4()
    const before = readAll(repo, 'missions-v4')

    // The Scheduler's observer is a Harnu worker bound to the folder: it reads and never writes.
    // (A steward's bearer used to be the other worker kind; nothing authenticates as a steward now.)
    const observer = { caller: { kind: 'scoped', scope: { role: 'observer', folder: repo } } }
    ok(await call('mission_get', { missionId: id }, observer))
    const write = await call(
      'mission_add_ac',
      {
        missionId: id,
        stepId: 'stp-1',
        text: 'Opens in a spreadsheet',
        by: 'session',
        sessionId: LEADER
      },
      observer
    )
    expect(write.isError).toBe(true)
    expect(write.text).toMatch(/^READ_ONLY:/)
    expect(readAll(repo, 'missions-v4')).toEqual(before)

    // The session id an ordinary client passes names a session and nothing more: it is not the
    // operator, and a stranger is not attached.
    const stranger = await call('mission_get', { missionId: id, sessionId: STRANGER })
    expect(stranger.isError).toBe(true)
    expect(stranger.text).toMatch(/^NOT_ATTACHED:/)
    expect(stranger.text).toContain('mission_attach')
    for (const claim of ['operator', 'harnu', 'worker']) {
      const r = await call('mission_add_ac', {
        missionId: id,
        stepId: 'stp-1',
        text: 'Opens in a spreadsheet',
        by: 'session',
        sessionId: claim
      })
      expect(r.isError, claim).toBe(true)
      expect(r.text, claim).toMatch(/^BAD_SESSION_ID:/)
    }
    expect(readAll(repo, 'missions-v4')).toEqual(before)

    // A stranger asks to join; that is the one write it may make.
    const asked = ok(await call('mission_attach', { missionId: id, sessionId: STRANGER }))
    expect(asked.json.requestId).toMatch(/^atr-\d+$/)
  })

  it('T545 C3: a caller names itself as claude:<uuid> or bare, and the record keeps the bare id', async () => {
    const id = ok(await call('mission_create', { ...V4_CREATE, sessionId: `claude:${LEADER}` }))
      .json.id as string
    const before = readAll(repo, 'missions-v4')
    // Stored bare: no mission file holds a qualified Claude id, so none is ever migrated.
    expect(Object.values(before).join('\n')).not.toContain(`claude:${LEADER}`)
    const viaQualified = ok(
      await call('mission_get', { missionId: id, sessionId: `claude:${LEADER}` })
    )
    const viaBare = ok(await call('mission_get', { missionId: id, sessionId: LEADER }))
    expect(viaQualified.json.leads).toBe(LEADER)
    expect(viaBare.json.leads).toBe(LEADER)
    // A provider Harnu has no adapter for is refused, so a typo such as `claud:` is never stored as a
    // leader no session matches. A qualified id is naming, not authentication.
    for (const bad of [
      `claud:${LEADER}`,
      `copilot:${STRANGER}`,
      `claude:not-a-uuid`,
      `claude:synthetic-${LEADER}`,
      'copilot:',
      'copilot:a b'
    ]) {
      const r = await call('mission_get', { missionId: id, sessionId: bad })
      expect(r.isError, bad).toBe(true)
      expect(r.text, bad).toMatch(/^BAD_SESSION_ID:/)
    }
  })

  it('T545 C3: a session link naming a provider Harnu has no adapter for is refused, a bare ref is kept', async () => {
    const id = ok(await call('mission_create', V4_CREATE)).json.id as string
    const before = readAll(repo, 'missions-v4')
    const typo = { kind: 'session', ref: `claud:${STRANGER}` }
    for (const [op, args] of [
      ['mission_link', { missionId: id, stepId: 'stp-1', link: typo }],
      [
        'mission_add_step',
        {
          missionId: id,
          title: 'Write the docs',
          criteria: ['The docs page is published'],
          links: [typo],
          reason: 'Docs were missing'
        }
      ]
    ] as const) {
      const r = await call(op, { ...args, sessionId: LEADER })
      expect(r.isError, op).toBe(true)
      expect(r.text, op).toMatch(/^BAD_SESSION_ID:/)
    }
    expect(readAll(repo, 'missions-v4')).toEqual(before)
    const created = await call('mission_create', {
      ...V4_CREATE,
      steps: [{ ...V4_CREATE.steps[0], links: [{ kind: 'session', ref: `copilot:${STRANGER}` }] }]
    })
    expect(created.isError).toBe(true)
    expect(created.text).toMatch(/^BAD_SESSION_ID:/)
    // A bare ref is not judged here: links were never validated, and a synthetic row id is a valid link.
    ok(
      await call('mission_link', {
        missionId: id,
        stepId: 'stp-1',
        link: { kind: 'session', ref: `synthetic-${STRANGER}` },
        sessionId: LEADER
      })
    )
  })

  it('the facts a verb reads are computed on the server: inputs and siblingRoots in a call are ignored', async () => {
    const id = await createV4()
    // The server reads nothing merged: the step is open, so the close request is refused …
    const refused = await call('mission_request_close', {
      missionId: id,
      sessionId: LEADER,
      // … whatever the call claims about its facts.
      inputs: { 'stp-1': { pr: 'merged' } }
    })
    expect(refused.isError).toBe(true)
    expect(refused.text).toMatch(/^STEPS_OPEN:/)

    // A sibling root holding a newer copy of the mission is not read: the roots come from the folder.
    const home = await readMissionRecord(repo, id)
    expect(home.ok).toBe(true)
    if (!home.ok) return
    const dirOther = path.join(other, '.harnu', 'missions-v4')
    await fs.mkdir(dirOther, { recursive: true })
    const copy = readFileSync(home.file, 'utf8')
      .replace('title: Export the report as CSV', 'title: A copy in a sibling clone')
      .concat('\n### 2099-01-01T00:00:00Z · note\n\nThe newest entry of all.\n')
    await fs.writeFile(path.join(dirOther, path.basename(home.file)), copy)
    const get = ok(
      await call('mission_get', { missionId: id, sessionId: LEADER, siblingRoots: [other] })
    )
    expect(get.json.title).toBe('Export the report as CSV')
  })

  it('the dispatch itself never reads inputs or siblingRoots from its arguments', async () => {
    // The catalog schema drops unknown keys on the way in; this is the second line, one level down:
    // `runV4` is handed the keys anyway and must not read them.
    const id = await createV4()
    const home = await readMissionRecord(repo, id)
    if (!home.ok) throw new Error(home.error)
    const dirOther = path.join(other, '.harnu', 'missions-v4')
    await fs.mkdir(dirOther, { recursive: true })
    await fs.writeFile(
      path.join(dirOther, path.basename(home.file)),
      readFileSync(home.file, 'utf8')
        .replace('title: Export the report as CSV', 'title: A copy in a sibling clone')
        .concat('\n### 2099-01-01T00:00:00Z · note\n\nThe newest entry of all.\n')
    )
    const deps = { inputsFor: async (): Promise<Record<string, StepInput>> => ({}) }
    const actor = { kind: 'session' as const, sessionId: LEADER }

    const close = await runV4(
      'mission_request_close',
      repo,
      actor,
      { missionId: id, inputs: { 'stp-1': { pr: 'merged' } } },
      deps
    )
    expect(close.ok).toBe(false)
    expect(close.ok === false && close.code).toBe('STEPS_OPEN')

    const get = await runV4(
      'mission_get',
      repo,
      actor,
      { missionId: id, siblingRoots: [other] },
      deps
    )
    expect(get.ok && get.title).toBe('Export the report as CSV')
  })

  it('a step added after a close request clears the request, so the operator is not told the session is ready', async () => {
    const id = await createV4()
    setInputs(() => ({ 'stp-1': { pr: 'merged' } }))
    ok(await call('mission_request_close', { missionId: id, sessionId: LEADER }))
    const asked = ok(await call('mission_get', { missionId: id, sessionId: LEADER }))
    const closeItem = (r: Result): Record<string, unknown> | undefined =>
      (r.json.waiting as { items: Array<Record<string, unknown>> }).items.find(
        (i) => i.kind === 'close'
      )
    expect(closeItem(asked)).toMatchObject({ requested: true })

    ok(
      await call('mission_add_step', {
        missionId: id,
        title: 'Document the export',
        criteria: [{ text: 'The README names the export', fact: 'pr-merged' }],
        reason: 'the reviewer asked for docs',
        sessionId: LEADER
      })
    )
    const record = await readMissionRecord(repo, id)
    expect(record.ok && record.record.closeRequested).toBeUndefined()

    // The new step is open, so the operator sees no "close" item at all …
    const open = ok(await call('mission_get', { missionId: id, sessionId: LEADER }))
    expect(closeItem(open)).toBeUndefined()
    // … and when it is done too, the close item is the plain one, not "the session says it is ready".
    setInputs(() => ({ 'stp-1': { pr: 'merged' }, 'stp-2': { pr: 'merged' } }))
    const again = ok(await call('mission_get', { missionId: id, sessionId: LEADER }))
    expect(closeItem(again)).toMatchObject({ requested: false })
  })
})
