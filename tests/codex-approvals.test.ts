/**
 * T545 F5, task 3.2: the three requests of Codex 0.180.0 that become Inbox rows, and what the row can
 * show of each. `parseEventApproval` is Harnu's own: it decides whether Allow is there.
 */
import { describe, expect, it } from 'vitest'
import {
  callView,
  parseEventApproval,
  toolSummary,
  type PendingApprovalWire
} from '../src/main/approval-parse'
import {
  approvalAnswer,
  approvalEvent,
  createItemChanges,
  type ItemChanges
} from '../src/main/providers/codex/approvals'
import type { CodexServerRequest } from '../src/main/providers/codex/rpc-client'

const CWD = '/work/example-web'
const ids = { threadId: 'thr-1', turnId: 'turn-1', itemId: 'call_9', startedAtMs: 1 }
const ask = (what: string, params: Record<string, unknown>): CodexServerRequest => ({
  id: 0,
  token: 41,
  method: `item/${what}/requestApproval`,
  params: { ...ids, ...params }
})

/** A request as Codex 0.180.0 sent it (recorded with the mock model). */
const command = (over: Record<string, unknown> = {}): CodexServerRequest =>
  ask('commandExecution', {
    kind: 'command',
    environmentId: 'local',
    reason: 'spike needs this',
    command: "/bin/zsh -lc 'touch t1.txt'",
    cwd: CWD,
    commandActions: [{ type: 'unknown', command: 'touch t1.txt' }],
    proposedExecpolicyAmendment: ['touch', 't1.txt'],
    availableDecisions: ['accept', 'cancel'],
    ...over
  })

const none = createItemChanges()
const withChanges = (changes: unknown): ItemChanges => {
  const items = createItemChanges()
  items.note({
    method: 'item/started',
    params: { ...ids, item: { type: 'fileChange', id: 'call_9', changes, status: 'inProgress' } }
  })
  return items
}
const change = (path: string, kind: unknown, diff: string): unknown => ({ path, kind, diff })
const ADD = change(`${CWD}/a.txt`, { type: 'add' }, 'hello\n')

/** The row Harnu opens for it, in a session that runs in {@link CWD}. */
function rowOf(r: CodexServerRequest, items: ItemChanges = none): PendingApprovalWire {
  const e = approvalEvent(r, items)
  if (!e) throw new Error('no event')
  return parseEventApproval(
    {
      provider: 'codex',
      address: 'codex:thr-1',
      ref: { nativeId: 'thr-1' },
      adapterRequestId: e.requestId,
      tool: e.tool,
      input: e.input,
      options: e.options,
      sessionCwd: CWD,
      ...(e.reason !== undefined ? { reason: e.reason } : {})
    },
    { requestId: 'r', createdAtMs: 1 }
  )
}

describe('a command', () => {
  it('is a shell call with its folder, under the request’s token', () => {
    expect(approvalEvent(command(), none)).toEqual({
      type: 'approval.requested',
      requestId: '41',
      tool: 'shell',
      input: { command: "/bin/zsh -lc 'touch t1.txt'", cwd: CWD },
      reason: 'spike needs this',
      options: ['allow-once', 'deny']
    })
    expect(rowOf(command())).toMatchObject({ view: 'whole', answers: ['allow', 'deny'] })
  })

  it.each([
    ['input for a terminal that is open', { kind: 'writeStdin' }, 'kind', 'writeStdin'],
    [
      'a network request',
      { networkApprovalContext: { host: 'example.com', protocol: 'https' } },
      'networkApprovalContext',
      '{"host":"example.com","protocol":"https"}'
    ],
    ['another environment', { environmentId: 'remote-1' }, 'environmentId', 'remote-1'],
    ['a second asking of one command', { approvalId: 'a-1' }, 'approvalId', 'a-1'],
    ['a key Harnu does not know', { runAsRoot: true }, 'runAsRoot', 'true']
  ])('%s needs the full call opened first', (_, over, name, shown) => {
    const row = rowOf(command(over))
    expect(row.view).toBe('part')
    expect(row.toolInput[name]).toBe(shown)
  })

  it('an optional field Codex sends as null is one it does not set', () => {
    const empty = { approvalId: null, networkApprovalContext: null, environmentId: null }
    expect(rowOf(command({ ...empty, kind: undefined, reason: null })).view).toBe('whole')
  })

  it('what plain Allow does not apply is left out', () => {
    const row = rowOf(command({ proposedNetworkPolicyAmendments: [{ host: 'example.com' }] }))
    expect(Object.keys(row.toolInput)).toEqual(['command', 'cwd'])
  })

  it.each([[null], [undefined], [''], ['  '], [['touch', 'x']]])(
    'without a command it can show (%j) it offers no Allow',
    (value) => {
      expect(rowOf(command({ command: value }))).toMatchObject({
        view: 'unreadable',
        answers: ['deny']
      })
    }
  )
})

describe('a file change', () => {
  const request = (over: Record<string, unknown> = {}): CodexServerRequest =>
    ask('fileChange', { reason: 'outside the sandbox', ...over })

  it('shows every file, its kind and its whole diff, once opened', () => {
    const long = '+line\n'.repeat(5_000)
    const row = rowOf(
      request(),
      withChanges([
        ADD,
        change(`${CWD}/b.ts`, { type: 'update', move_path: null }, long),
        change(`${CWD}/c.ts`, { type: 'update', move_path: `${CWD}/d.ts` }, '@@'),
        change(`${CWD}/e.ts`, { type: 'delete' }, 'bye')
      ])
    )
    expect(row).toMatchObject({
      toolName: 'apply_patch',
      view: 'part',
      reason: 'outside the sandbox',
      answers: ['allow', 'deny'],
      toolInput: {
        [`add ${CWD}/a.txt`]: 'hello\n',
        [`update ${CWD}/b.ts`]: long,
        [`update ${CWD}/c.ts → ${CWD}/d.ts`]: '@@',
        [`delete ${CWD}/e.ts`]: 'bye'
      }
    })
  })

  it('its line names the files and holds none of their text', () => {
    const row = rowOf(
      request({ grantRoot: '/etc' }),
      withChanges([
        change('/x/a.ts', { type: 'add' }, 'secret text'),
        change('/x/b.ts', { type: 'delete' }, 'bye'),
        change('/x/c.ts', { type: 'update', move_path: '/x/d.ts' }, '@@')
      ])
    )
    const line = 'add /x/a.ts, delete /x/b.ts, update /x/c.ts → /x/d.ts'
    expect(toolSummary(row.toolName, row.toolInput, Infinity)).toBe(`apply_patch(${line})`)
    expect(row.toolInput['add /x/a.ts']).toBe('secret text')
    expect(row).toMatchObject({ view: 'part', answers: ['allow', 'deny'] })
  })

  it('needs opening whatever it holds', () => {
    expect(callView('codex', 'apply_patch', { files: 'add /x' })).toBe('part')
    expect(callView('codex', 'apply_patch', { files: 'add /x', cwd: CWD }, CWD)).toBe('part')
  })

  it('one file is still not all on the line: it needs opening', () => {
    expect(rowOf(request(), withChanges([ADD])).view).toBe('part')
  })

  it('two changes of one file are both there', () => {
    const row = rowOf(request(), withChanges([ADD, change(`${CWD}/a.txt`, { type: 'add' }, 'x')]))
    const twice = `add ${CWD}/a.txt, add ${CWD}/a.txt`
    expect(Object.values(row.toolInput)).toEqual([twice, 'hello\n', 'x'])
  })

  it('shows the folder it asks to write in from now on, and what Harnu does not know', () => {
    const row = rowOf(request({ grantRoot: '/etc', until: 'forever' }), withChanges([ADD]))
    expect(row.toolInput).toMatchObject({ grantRoot: '/etc', until: 'forever' })
  })

  it('shows what Harnu does not know inside one change', () => {
    const odd = {
      path: '/x',
      kind: { type: 'update', move_path: null, mode: '0777' },
      diff: '@@',
      sudo: true,
      note: null
    }
    const { toolInput } = rowOf(request(), withChanges([ADD, odd]))
    expect(toolInput).toEqual({
      files: `add ${CWD}/a.txt, update /x`,
      [`add ${CWD}/a.txt`]: 'hello\n',
      'update /x': '@@',
      'update /x: kind.mode': '0777',
      'update /x: sudo': 'true'
    })
  })

  it('no name hides another', () => {
    const { toolInput } = rowOf(
      request({ [`add ${CWD}/a.txt`]: 'top', files: 'none' }),
      withChanges([ADD, { ...(ADD as object), sudo: 1 }, { ...(ADD as object), sudo: 2 }])
    )
    const name = `add ${CWD}/a.txt`
    expect(toolInput.files).toBe([name, name, name].join(', '))
    expect(Object.values(toolInput).sort()).toEqual([
      '1',
      '2',
      toolInput.files,
      'hello\n',
      'hello\n',
      'hello\n',
      'none',
      'top'
    ])
  })

  it.each([
    ['no item was seen', none],
    ['its list is empty', withChanges([])],
    ['it is not a list', withChanges({ a: 1 })],
    ['one has no diff', withChanges([ADD, { path: '/x', kind: { type: 'add' } }])],
    ['one has a kind Harnu does not know', withChanges([ADD, change('/x', { type: 'link' }, '')])],
    ['they are over 256 KiB', withChanges([change('/x', { type: 'add' }, 'x'.repeat(256 * 1024))])]
  ])('offers no Allow when %s', (_, items) => {
    expect(rowOf(request({ grantRoot: '/etc' }), items)).toMatchObject({
      view: 'unreadable',
      answers: ['deny']
    })
  })

  it('shows changes just under the limit', () => {
    const items = withChanges([change('/x', { type: 'add' }, 'x'.repeat(255 * 1024))])
    expect(rowOf(request(), items).answers).toEqual(['allow', 'deny'])
  })
})

describe('the changes of an item', () => {
  const started = (threadId: string, itemId: string, text: string) => ({
    method: 'item/started',
    params: {
      threadId,
      turnId: 'turn-1',
      item: { type: 'fileChange', id: itemId, changes: [change('/x', { type: 'add' }, text)] }
    }
  })
  const textOf = (items: ItemChanges, threadId: string, itemId = 'call_9'): unknown =>
    items.of(threadId, itemId)?.[0].diff

  it('are kept per thread: two threads can use one item id', () => {
    const items = createItemChanges()
    items.note(started('thr-1', 'call_9', 'mine'))
    items.note(started('thr-2', 'call_9', 'other'))
    expect([textOf(items, 'thr-1'), textOf(items, 'thr-2')]).toEqual(['mine', 'other'])
  })

  it('follow what Codex says changed', () => {
    const items = createItemChanges()
    items.note(started('thr-1', 'call_9', 'old'))
    items.note({
      method: 'item/fileChange/patchUpdated',
      params: { ...ids, changes: [change('/x', { type: 'add' }, 'new')] }
    })
    expect(textOf(items, 'thr-1')).toBe('new')
  })

  it('that can no longer be shown take the ones before with them', () => {
    const items = createItemChanges()
    items.note(started('thr-1', 'call_9', 'old'))
    items.note({
      method: 'item/fileChange/patchUpdated',
      params: { ...ids, changes: [change('/x', { type: 'link' }, 'new')] }
    })
    expect(items.of('thr-1', 'call_9')).toBeNull()
  })

  it.each([
    ['its end', { method: 'item/completed', params: { ...ids, item: { id: 'call_9' } } }],
    ['the end of its turn', { method: 'turn/completed', params: { ...ids, turn: {} } }]
  ])('are forgotten at %s', (_, n) => {
    const items = createItemChanges()
    items.note(started('thr-1', 'call_9', 'mine'))
    items.note(started('thr-2', 'call_9', 'other'))
    items.note(n)
    expect(items.of('thr-1', 'call_9')).toBeNull()
    expect(textOf(items, 'thr-2')).toBe('other')
  })
})

describe('a permission request', () => {
  const PERMISSIONS = {
    network: { enabled: true },
    fileSystem: { entries: [{ access: 'write', path: { type: 'path', path: '/etc' } }] }
  }
  const request = (over: Record<string, unknown> = {}): CodexServerRequest =>
    ask('permissions', { cwd: CWD, environmentId: 'local', permissions: PERMISSIONS, ...over })

  it('shows the folder and everything asked for, and always needs opening', () => {
    const row = rowOf(request())
    expect(row).toMatchObject({ toolName: 'request_permissions', view: 'part' })
    expect(row.toolInput.cwd).toBe(CWD)
    expect(JSON.parse(row.toolInput.network)).toEqual(PERMISSIONS.network)
    expect(JSON.parse(row.toolInput.fileSystem)).toEqual(PERMISSIONS.fileSystem)
    expect(rowOf(request({ permissions: { network: { enabled: true } } })).view).toBe('part')
  })

  it('needs opening also when it asks for one thing, in the session’s own folder', () => {
    const row = rowOf(request({ permissions: { network: { enabled: true } } }))
    expect(Object.keys(row.toolInput)).toEqual(['asks', 'cwd', 'network'])
    expect(row).toMatchObject({ cwd: CWD, sessionCwd: CWD, view: 'part' })
  })

  it.each([
    ['network', { network: { enabled: true } }],
    ['network, fileSystem', PERMISSIONS],
    ['0', { 0: true }],
    ['0, network', { network: { enabled: true }, 0: true }],
    ['asks', { asks: '' }],
    ['cwd', { cwd: '' }]
  ])('its line says what is asked (%s), and it needs opening', (line, permissions) => {
    for (const over of [
      {},
      { cwd: '' },
      { cwd: null },
      { cwd: '/etc' },
      { 0: 'x', asks: 'none' }
    ]) {
      const row = rowOf(request({ permissions, ...over }))
      expect(toolSummary(row.toolName, row.toolInput)).toBe(`request_permissions(${line})`)
      expect(row).toMatchObject({ view: 'part', answers: ['allow', 'deny'] })
    }
  })

  it('needs opening whatever it holds', () => {
    for (const input of [{ asks: 'network', cwd: CWD }, { cwd: CWD }, { asks: 'network' }, {}]) {
      expect(callView('codex', 'request_permissions', input, CWD)).toBe('part')
      expect(callView('codex', 'request_permissions', input)).toBe('part')
    }
  })

  it('shows a key Harnu does not know, also one named like a permission or the folder', () => {
    const { toolInput } = rowOf(
      request({ until: 'forever', network: 'all', permissions: { ...PERMISSIONS, cwd: '/etc' } })
    )
    expect(toolInput).toMatchObject({ cwd: CWD, until: 'forever' })
    expect(Object.values(toolInput)).toEqual(expect.arrayContaining(['all', '"/etc"']))
    expect(JSON.parse(toolInput.network)).toEqual(PERMISSIONS.network)
  })

  it('shows a permission Harnu does not know', () => {
    expect(rowOf(request({ permissions: { camera: true } })).toolInput.camera).toBe('true')
  })

  it.each([[undefined], [null], [{}], [{ network: null }], ['all']])(
    'offers no Allow when it says nothing (%j)',
    (permissions) => {
      expect(rowOf(request({ permissions })).answers).toEqual(['deny'])
    }
  )
})

describe('every other request', () => {
  it.each([
    'item/tool/requestUserInput',
    'mcpServer/elicitation/request',
    'item/tool/call',
    'account/chatgptAuthTokens/refresh',
    'attestation/generate',
    'applyPatchApproval',
    'execCommandApproval',
    'item/somethingNew/requestApproval'
  ])('%s opens no row', (method) => {
    expect(approvalEvent({ id: 0, token: 1, method, params: ids }, none)).toBeNull()
  })

  it('nor does one whose params are not an object', () => {
    expect(approvalEvent({ ...command(), params: null }, none)).toBeNull()
  })
})

describe('the answer', () => {
  it.each([
    ['a command', command()],
    ['a file change', ask('fileChange', {})]
  ])('to %s is a decision, for this once', (_, r) => {
    expect(approvalAnswer(r, 'allow-once')).toEqual({ decision: 'accept' })
    expect(approvalAnswer(r, 'deny')).toEqual({ decision: 'decline' })
  })

  it('is never more than this once', () => {
    expect(() => approvalAnswer(command(), 'allow-always')).toThrow()
  })

  it('to a permission request is what it asked for, or nothing, for this turn', () => {
    const permissions = { network: { enabled: true } }
    const r = ask('permissions', { permissions })
    expect(approvalAnswer(r, 'allow-once')).toEqual({ permissions, scope: 'turn' })
    expect(approvalAnswer(r, 'deny')).toEqual({ permissions: {}, scope: 'turn' })
  })
})
