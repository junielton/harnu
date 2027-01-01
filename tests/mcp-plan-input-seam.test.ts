import { describe, it, expect } from 'vitest'
import { buildPlanInput, strField } from '../src/main/mcp/plan-input'
import { parseToolInput } from '../src/main/mcp/validate'
import { planToolCall } from '../src/main/mcp/plan-tool-call'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { type Policy } from '../src/main/mcp/permission-core'

/**
 * BUG-14 — the seam `buildPlanInput → parseToolInput` was never exercised
 * end-to-end: the grant-branch tests fed `planToolCall` well-formed input
 * directly, while the shell's `buildPlanInput` returned `{}` for
 * `plan_mission` — so the T10 structural gate denied EVERY live mission-grant
 * call (`BAD_ARGS: … received undefined` ×5) before the single human confirm
 * could ever appear.
 *
 * These tests pin the seam CONTRACT for every catalog op: a well-formed
 * catalog-shaped call must survive the translation and parse OK. A field
 * `buildPlanInput` drops is a structurally dead verb — for every agent, with
 * any arguments — which is exactly the class of bug that shipped.
 */

const FIXED_NOW = 1_700_000_000_000
const ALLOWED = '/home/u/repo'

/** Well-formed CATALOG-shaped args per op (what the MCP tool advertises). */
const CATALOG_ARGS: Record<string, Record<string, unknown>> = {
  get_fleet: {},
  get_approval: { approvalId: 'appr-1' },
  get_session: { sessionId: 'sess-1' },
  message_session: { sessionId: 'sess-1', message: 'ping' },
  list_worktrees: { folder: ALLOWED },
  create_session: { folder: ALLOWED, prePrompt: 'hi' },
  create_worktree: { folder: ALLOWED, branch: 'test/agumon' },
  spawn_terminal: { folder: ALLOWED },
  // T564 U1: the browser verbs. open and list carry a folder; navigate and close carry only a paneId (the
  // shell resolves the gate folder from the pane registry).
  browser_open: { folder: ALLOWED, url: 'http://localhost:5173/' },
  browser_list: { folder: ALLOWED },
  browser_navigate: { paneId: 'bp-1', url: 'http://localhost:5173/' },
  browser_close: { paneId: 'bp-1' },
  // T570 (U3): the reading verbs carry only a paneId plus their own arguments.
  browser_snapshot: { paneId: 'bp-1', selector: 'main', interactiveOnly: true, maxNodes: 300 },
  browser_screenshot: { paneId: 'bp-1', ref: 's1e2', format: 'jpeg', quality: 70, maxDim: 1000 },
  browser_console: { paneId: 'bp-1', mode: 'tail', lines: 50, levels: ['error'] },
  browser_network: { paneId: 'bp-1', action: 'start', maxMinutes: 5, bodies: true },
  browser_wait_for: { paneId: 'bp-1', selector: '#done', timeoutMs: 5000 },
  // T571 (U4): the acting verbs carry only a paneId plus their own arguments.
  browser_eval: {
    paneId: 'bp-1',
    expression: 'document.title',
    awaitPromise: true,
    timeoutMs: 5000
  },
  browser_click: {
    paneId: 'bp-1',
    ref: 's1e2',
    button: 'left',
    clickCount: 2,
    offset: { x: 3, y: 4 }
  },
  browser_type: { paneId: 'bp-1', ref: 's1e3', text: 'hello', delayMs: 10, submit: true },
  browser_fill: { paneId: 'bp-1', fields: [{ ref: 's1e3', value: 'a@b.c' }] },
  browser_press: { paneId: 'bp-1', keys: ['Ctrl+A', 'Enter'] },
  browser_emulate: {
    paneId: 'bp-1',
    device: 'phone-m',
    colorScheme: 'dark',
    reducedMotion: true,
    touch: true
  },
  browser_upload: { paneId: 'bp-1', ref: 's1e4', paths: ['fixtures/a.png', 'fixtures/b.png'] },
  browser_download: {
    paneId: 'bp-1',
    url: 'https://example.com/a.zip',
    name: 'a.zip',
    timeoutMs: 5000
  },
  // T569 U2: the live-panel verbs carry only a paneId too.
  browser_set_data: { paneId: 'bp-1', data: { count: 3 } },
  browser_patch: { paneId: 'bp-1', selector: '#n', mode: 'inner', html: '3' },
  // Guided walks (S-2): each carries its `folder` (the gate anchor) and the rest rides through untouched.
  walk_open: {
    folder: ALLOWED,
    sessionId: 'sess-1',
    script: {
      title: 'Search box',
      purpose: 'check',
      source: { kind: 'feature', text: 'A search box.' },
      checks: []
    }
  },
  walk_extend: {
    folder: ALLOWED,
    walkId: 'wlk-5d2e91ab',
    checkId: 'c1',
    more: 'It is the whole feature.',
    extra: [{ text: 'Narrow the window.', see: 'Nothing is clipped.' }],
    expectRev: 2
  },
  walk_report: {
    folder: ALLOWED,
    walkId: 'wlk-5d2e91ab',
    runId: 'run-81c0ffee',
    checkId: 'c1',
    kind: 'check',
    result: 'pass',
    evidence: 'Two rows came back.'
  },
  walk_get: { folder: ALLOWED, source: { kind: 'pr', number: 101, title: 'Search', author: 'a' } },
  adopt_folder: { folder: ALLOWED },
  remove_folder: { folder: ALLOWED },
  plan_mission: {
    goal: 'fan-out 3 disposable worktrees',
    folders: [ALLOWED],
    verbs: ['create_worktree', 'create_session'],
    budget: 8,
    ttlMinutes: 30
  },
  memory_read: { folder: ALLOWED, page: 'hot' },
  memory_append: { folder: ALLOWED, page: 'decisions', entry: 'chose grep over embeddings for v1' },
  memory_query: { folder: ALLOWED, query: 'retomada' },
  memory_promote: { folder: ALLOWED, page: 'pages/rule-retry-once', note: 'seen twice' },
  open_file: { folder: ALLOWED, path: `${ALLOWED}/report.md` },
  draw_canvas: {
    folder: ALLOWED,
    path: `${ALLOWED}/.harnu/out/canvas/board.harnucanvas.json`,
    ops: [{ op: 'add_node', shape: 'box', x: 0, y: 0, label: 'Reader' }],
    images: [`${ALLOWED}/shot.png`],
    open: true
  },
  view_canvas: {
    folder: ALLOWED,
    path: `${ALLOWED}/.harnu/out/canvas/board.harnucanvas.json`,
    ids: ['n-7f3a']
  },
  notify: { folder: ALLOWED, title: 'Migration finished', kind: 'success', sessionId: 'sess-1' },
  speak: { folder: ALLOWED, text: 'The migration finished, zero conflicts.', sessionId: 'sess-1' },
  create_card: { folder: ALLOWED, title: 'Investigate flaky test', kind: 'bug' },
  update_card: { folder: ALLOWED, slug: 'investigate-flaky-test', set: { priority: 'alta' } },
  move_card: { folder: ALLOWED, slug: 'investigate-flaky-test', to: 'ready' },
  archive_card: { folder: ALLOWED, slug: 'investigate-flaky-test' },
  // T655: addressed by session id, never a folder (a blocked one is refused per id).
  archive_session: { sessionIds: ['sess-1', 'sess-2'], unarchive: true },
  // T661: addressed by absolute path, never a gate folder (a blocked one is refused per path).
  hide_folder: { folders: ['/repos/alpha', '/repos/beta'], unhide: true },
  // Your move (U3): anchored on `folder`; `options` is an array the translator must pass through.
  your_move: {
    folder: ALLOWED,
    sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    kind: 'decide',
    ask: 'Ship PROJ-231 behind the flag or all at once?',
    blocks: 'PROJ-231 stays unmerged',
    options: ['Behind the flag', 'All at once'],
    recommended: 'Behind the flag',
    cardId: 'card-1'
  },
  delete_card: { folder: ALLOWED, slug: 'investigate-flaky-test' },
  submit_manifest: {
    folder: ALLOWED,
    cards: [{ slug: 'investigate-flaky-test', substrate: 'worktree', model: 'sonnet' }],
    note: 'batch 1'
  },
  create_worker: {
    folder: ALLOWED,
    name: 'PR watcher',
    prompt: 'Check gh pr list and notify on anything red.',
    everyMinutes: 30,
    mode: 'observe'
  },
  list_workers: { folder: ALLOWED },
  // Automations P6: finish_worker names no folder; the server anchors it on the job's.
  start_worker: {
    folder: ALLOWED,
    goal: 'Get PR 412 merged',
    finish: { kind: 'pr', repo: 'org/repo', number: 412 },
    wakes: [{ kind: 'pr', on: 'check-red' }],
    limits: { days: 3 },
    brief: 'Keep the diff small.'
  },
  finish_worker: { folder: ALLOWED, workerId: 'wk-00000001', summary: 'Done.' },
  list_containers: { folder: ALLOWED },
  // T474: both filters optional; `folder` gates, `ownerSessionId` is a pure filter.
  list_terminals: { folder: ALLOWED, ownerSessionId: 'sess-1' },
  // T474 B3: `folder` is the terminal's own folder, resolved by the server from the registry.
  read_terminal: { folder: ALLOWED, terminalId: 'h-1', mode: 'since', since: 'm1', maxChars: 500 },
  send_terminal: { folder: ALLOWED, terminalId: 'h-1', input: 'ls', keys: ['Enter'], paste: false },
  // T445: the cleanup read and the release both gate on the `folder` arg.
  list_cleanup: { folder: ALLOWED },
  // T614: a global read, no folder to carry.
  github_budget: {},
  release_worktree: { folder: ALLOWED },
  // T329: stacks are addressed by id; there is no folder to carry.
  stop_containers: { stacks: ['wave-1'], force: true },
  start_containers: { stacks: ['wave-1'] },
  remove_containers: { stack: 'wave-1', removeVolumes: true },
  // T316: same reasoning as message_session/orchestrator_arm's fixtures below —
  // no caller-supplied `folder`, the gate anchor is resolved server-side from
  // the worker's own `id`.
  update_worker: { id: 'worker-1', set: { everyMinutes: 45 } },
  delete_worker: { id: 'worker-1' },
  // Automations P3 S-6: create carries its projects; the rest address the automation by id.
  create_automation: {
    name: 'Morning plan',
    prompt: 'Plan my morning.',
    folders: [ALLOWED],
    triggers: [{ kind: 'times', days: [1, 2, 3, 4, 5], at: ['08:30'] }],
    conditions: [{ kind: 'hours', from: '07:00', to: '10:00' }],
    mode: 'observe'
  },
  list_automations: { folder: ALLOWED },
  update_automation: { id: 'automation-1', set: { ifMissed: 'skip' } },
  delete_automation: { id: 'automation-1' },
  // T309: same shape as message_session's fixture above — no caller-supplied
  // `folder`, since the gate anchor is resolved server-side from the TARGET
  // session (ADR-0013).
  orchestrator_arm: { sessionId: 'sess-1' },
  orchestrator_disarm: { sessionId: 'sess-1' },
  // T358 S3: the gate folder IS the catalog `folder` arg, like the board verbs.
  mission_create: {
    folder: ALLOWED,
    title: 'Ship the verb catalog',
    doneWhen: 'The verb catalog is merged and every verb answers',
    steps: [
      {
        title: 'Wire the handlers',
        criteria: [{ text: 'Another session checked every handler' }]
      }
    ],
    sessionId: '11111111-2222-4333-8444-555555555555'
  },
  mission_get: { folder: ALLOWED, missionId: 'mnt-0000abcd' },
  mission_list: { folder: ALLOWED },
  mission_add_step: {
    folder: ALLOWED,
    missionId: 'mnt-0000abcd',
    title: 'Wire the handlers',
    criteria: [{ text: 'Another session checked every handler' }],
    afterStepId: 'stp-1',
    reason: 'split out of stp-1'
  },
  mission_update_step: {
    folder: ALLOWED,
    missionId: 'mnt-0000abcd',
    stepId: 'stp-3',
    set: { proof: 'claimed' }
  },
  mission_log: { folder: ALLOWED, missionId: 'mnt-0000abcd', stepId: 'stp-3', note: 'child done' },
  // T358 S4
  mission_set_blocker: {
    folder: ALLOWED,
    missionId: 'mnt-0000abcd',
    stepId: 'stp-3',
    reason: 'CI red',
    unblocks: 'green gates',
    owner: 'agent'
  },
  mission_clear_blocker: { folder: ALLOWED, missionId: 'mnt-0000abcd', blockerId: 'blk-1' },
  mission_request_close: {
    folder: ALLOWED,
    missionId: 'mnt-0000abcd',
    sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  },
  // Missions v4 S-24: the six verbs that exist in v4 alone.
  mission_add_milestone: {
    folder: ALLOWED,
    missionId: 'mnt-0000abcd',
    sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    title: 'A test set we can trust'
  },
  mission_add_ac: {
    folder: ALLOWED,
    missionId: 'mnt-0000abcd',
    sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    stepId: 'stp-1',
    text: 'Every test file has a score',
    by: 'session'
  },
  mission_link: {
    folder: ALLOWED,
    missionId: 'mnt-0000abcd',
    sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    stepId: 'stp-1',
    link: { kind: 'pr', ref: '12' }
  },
  mission_set_done_when: {
    folder: ALLOWED,
    missionId: 'mnt-0000abcd',
    sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    doneWhen: 'A score report opens for every candidate',
    reason: 'The first Done when missed the report'
  },
  mission_settle_ac: {
    folder: ALLOWED,
    missionId: 'mnt-0000abcd',
    sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    stepId: 'stp-1',
    criterionId: 'ac-1',
    evidence: 'Opened the report and read every score'
  },
  mission_attach: {
    folder: ALLOWED,
    missionId: 'mnt-0000abcd',
    sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  },
  // Campaign ch.5a (T597).
  rebase_stack: { folder: ALLOWED, missionId: 'mnt-0000abcd', onto: 'origin/main' }
}

/** Mirrors the shell: the gate folder is plucked from the catalog `folder` arg. */
const gateFolderOf = (args: Record<string, unknown>): string | undefined => strField(args, 'folder')

describe('buildPlanInput → parseToolInput seam (BUG-14 regression net)', () => {
  it.each(MCP_TOOLS.map((t) => [t.op] as const))(
    '%s: a well-formed catalog call survives the translation and parses OK',
    (op) => {
      const args = CATALOG_ARGS[op]
      expect(args, `missing catalog fixture for op ${op}`).toBeDefined()
      const input = buildPlanInput(op, args, gateFolderOf(args))
      const parsed = parseToolInput(op, input)
      expect(parsed.ok, parsed.ok ? undefined : `BAD_ARGS: ${parsed.detail}`).toBe(true)
    }
  )

  it('plan_mission: the five grant fields pass through VERBATIM', () => {
    const input = buildPlanInput('plan_mission', CATALOG_ARGS.plan_mission, undefined)
    expect(input).toEqual({
      goal: 'fan-out 3 disposable worktrees',
      folders: [ALLOWED],
      verbs: ['create_worktree', 'create_session'],
      budget: 8,
      ttlMinutes: 30
    })
  })

  it('plan_mission: NO folder key is smuggled in (no single gate folder by design)', () => {
    const input = buildPlanInput('plan_mission', CATALOG_ARGS.plan_mission, ALLOWED)
    expect(input).not.toHaveProperty('folder')
  })

  it('plan_mission: absent fields stay absent (zod names the gap, not `undefined` spam)', () => {
    const input = buildPlanInput('plan_mission', { goal: 'g' }, undefined)
    expect(Object.keys(input)).toEqual(['goal'])
  })

  // Canvas map S-3: `layout` alone is a whole call, so dropping it here makes the verb refuse it.
  it('draw_canvas: `layout` passes through, with ops and without them', () => {
    for (const args of [
      { folder: ALLOWED, layout: 'down' },
      { folder: ALLOWED, layout: 'rows', ops: [{ op: 'clear' }] }
    ]) {
      const input = buildPlanInput('draw_canvas', args, ALLOWED)
      expect(input.layout).toBe(args.layout)
      expect(parseToolInput('draw_canvas', input).ok).toBe(true)
    }
  })

  // BUG-79: `translateUpdateCard` carried `set`/`appendBody` through but
  // silently dropped `replaceBody` — a catalog call using ONLY that field
  // translated to a T10 gate input with none of set/appendBody/replaceBody
  // present, so `parseUpdateCard`'s refine denied it with BAD_ARGS before
  // `update_card`'s handler ever ran. The per-op loop above only exercises
  // ONE well-formed shape per op (`set`, for update_card) — these three cases
  // pin each single-field call shape individually, exactly the granularity a
  // future arg-list edit could regress without the loop above catching it.
  describe('update_card: each single-field call shape survives the seam (BUG-79 regression net)', () => {
    const slugArgs = { folder: ALLOWED, slug: 'investigate-flaky-test' }

    it('set only', () => {
      const args = { ...slugArgs, set: { priority: 'high' } }
      const input = buildPlanInput('update_card', args, gateFolderOf(args))
      expect(parseToolInput('update_card', input).ok).toBe(true)
      expect(input.set).toEqual({ priority: 'high' })
    })

    it('appendBody only', () => {
      const args = { ...slugArgs, appendBody: 'a progress note' }
      const input = buildPlanInput('update_card', args, gateFolderOf(args))
      expect(parseToolInput('update_card', input).ok).toBe(true)
      expect(input.appendBody).toBe('a progress note')
    })

    it('replaceBody only', () => {
      const args = { ...slugArgs, replaceBody: '## Goal\n\nRewritten.' }
      const input = buildPlanInput('update_card', args, gateFolderOf(args))
      const parsed = parseToolInput('update_card', input)
      expect(parsed.ok, parsed.ok ? undefined : `BAD_ARGS: ${parsed.detail}`).toBe(true)
      expect(input.replaceBody).toBe('## Goal\n\nRewritten.')
    })
  })
})

describe('plan_mission through planToolCall with SHELL-built input (the live path)', () => {
  const policy = (over: Partial<Policy> = {}): Policy => ({
    serverEnabled: true,
    allowFolders: [ALLOWED],
    knownRoots: [ALLOWED],
    ...over
  })

  const liveInput = (): Record<string, unknown> =>
    buildPlanInput('plan_mission', CATALOG_ARGS.plan_mission, undefined)

  it('reaches the ONE human confirm (the exemption), not a BAD_ARGS deny', () => {
    const result = planToolCall({
      tool: 'plan_mission',
      input: liveInput(),
      policy: policy(),
      now: FIXED_NOW
    })
    expect(result.verdict).toBe('confirm')
    expect(result.shouldConfirm).toBe(true)
    expect(result.auditRecord.result).not.toMatch(/^BAD_ARGS/)
  })

  it('still fail-closed: SERVER_DISABLED wins over everything', () => {
    const result = planToolCall({
      tool: 'plan_mission',
      input: liveInput(),
      policy: policy({ serverEnabled: false }),
      now: FIXED_NOW
    })
    expect(result.verdict).toBe('deny')
    expect(result.auditRecord.result).toBe('SERVER_DISABLED')
  })

  it('still structurally gated: a malformed grant (budget over cap) is BAD_ARGS-denied', () => {
    const input = buildPlanInput(
      'plan_mission',
      { ...CATALOG_ARGS.plan_mission, budget: 10_000 },
      undefined
    )
    const result = planToolCall({
      tool: 'plan_mission',
      input,
      policy: policy(),
      now: FIXED_NOW
    })
    expect(result.verdict).toBe('deny')
    expect(result.auditRecord.result).toMatch(/^BAD_ARGS/)
  })
})

/**
 * U2 S-1 (F-2): `page: 'cards'`, `'sessions'` and `'learning'` are reserved list views with their own
 * arguments (`status` for cards, `limit` and `cursor` for all three). The handler always supported
 * them, but the live gate refused both pages as BAD_ARGS and the translator dropped the three
 * arguments, so an agent's real call never reached the handler. These tests go through the same
 * path the server takes: `buildPlanInput` → `planToolCall` (which runs `parseToolInput`).
 */
describe('memory_read list views through the live gate (U2 S-1)', () => {
  const policy = (): Policy => ({
    serverEnabled: true,
    allowFolders: [ALLOWED],
    knownRoots: [ALLOWED]
  })
  const plan = (args: Record<string, unknown>) =>
    planToolCall({
      tool: 'memory_read',
      input: buildPlanInput('memory_read', { folder: ALLOWED, ...args }, ALLOWED),
      policy: policy(),
      now: FIXED_NOW
    })

  it.each([
    [{ page: 'cards' }],
    [{ page: 'sessions' }],
    [{ page: 'cards', status: 'ready', limit: 200, cursor: 'Y2FyZHM6NTA' }],
    [{ page: 'cards', limit: 1 }],
    [{ page: 'sessions', limit: 50, cursor: 'c2Vzc2lvbnM6NTA' }],
    [{ page: 'learning' }],
    [{ page: 'learning', limit: 20, cursor: 'bGVhcm5pbmc6MjA' }]
  ])('%o is allowed and dispatched', (args) => {
    const r = plan(args)
    expect(r.auditRecord.result).not.toMatch(/^BAD_ARGS/)
    expect(r.verdict).toBe('allow')
    expect(r.shouldDispatch).toBe(true)
  })

  it('the translator forwards status, limit and cursor to the gate', () => {
    const input = buildPlanInput(
      'memory_read',
      { folder: ALLOWED, page: 'cards', status: 'ready', limit: 20, cursor: 'abc' },
      ALLOWED
    )
    expect(input).toEqual({
      folder: ALLOWED,
      page: 'cards',
      status: 'ready',
      limit: 20,
      cursor: 'abc'
    })
    const parsed = parseToolInput('memory_read', input)
    expect(parsed).toEqual({ ok: true, value: input })
  })

  it.each([
    ['limit 0', { page: 'cards', limit: 0 }],
    ['limit over 200', { page: 'sessions', limit: 201 }],
    ['a fractional limit', { page: 'cards', limit: 2.5 }],
    ['a string limit', { page: 'cards', limit: '50' }],
    ['an empty cursor', { page: 'cards', cursor: '' }],
    ['a non-string cursor', { page: 'sessions', cursor: 7 }],
    ['an empty status', { page: 'cards', status: '' }],
    ['status on the sessions view', { page: 'sessions', status: 'ready' }],
    ['status on the learning view', { page: 'learning', status: 'ready' }],
    ['status without a list view', { page: 'hot', status: 'ready' }],
    ['limit without a list view', { page: 'decisions', limit: 10 }],
    ['cursor without a page', { cursor: 'abc' }]
  ])('%s is refused BAD_ARGS', (_label, args) => {
    const r = plan(args)
    expect(r.verdict).toBe('deny')
    expect(r.shouldDispatch).toBe(false)
    expect(r.auditRecord.result).toMatch(/^BAD_ARGS/)
  })

  it.each([['card'], ['Cards'], ['session'], ['timeline'], ['../cards']])(
    'an unknown page %s is still refused BAD_ARGS',
    (page) => {
      const r = plan({ page })
      expect(r.verdict).toBe('deny')
      expect(r.auditRecord.result).toMatch(/^BAD_ARGS/)
    }
  )

  it('the existing pages still pass the gate unchanged', () => {
    for (const page of ['hot', 'decisions', 'index', 'roadmap/T1-x', 'sessions/2026-11-01-x']) {
      const r = plan({ page })
      expect(r.auditRecord.result, page).not.toMatch(/^BAD_ARGS/)
      expect(r.verdict, page).toBe('allow')
    }
  })
})
