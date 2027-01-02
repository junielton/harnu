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
    availableDecisions: [
      'accept',
      { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['touch', 't1.txt'] } },
      'cancel'
    ],
    ...over
  })

/** A command that asks for more access, as the experimental protocol sends it (evals/t545-codex/modes.mjs). */
const wider = (additionalPermissions: unknown, over: Record<string, unknown> = {}) =>
  command({ additionalPermissions, availableDecisions: ['accept', 'cancel'], ...over })
const files = (entries: unknown, more: object = {}): object => ({
  network: null,
  fileSystem: { read: null, write: null, entries, ...more }
})
const at = (path: string): object => ({ type: 'path', path })
const special = (kind: string, more: object = {}): object => ({
  type: 'special',
  value: { kind, ...more }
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
      ...(e.reason !== undefined ? { reason: e.reason } : {}),
      ...(e.access !== undefined ? { access: e.access } : {}),
      ...(e.mayLeaveSandbox !== undefined ? { mayLeaveSandbox: e.mayLeaveSandbox } : {}),
      ...(e.lastsTurn !== undefined ? { lastsTurn: e.lastsTurn } : {})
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
      mayLeaveSandbox: true,
      options: ['allow-once', 'deny']
    })
    expect(rowOf(command())).toMatchObject({ view: 'whole', answers: ['allow', 'deny'] })
  })

  it.each([
    ['input for a terminal that is open', { kind: 'writeStdin' }, 'kind', 'writeStdin'],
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

describe('a command that asks for more access', () => {
  const NETWORK = { network: { enabled: true }, fileSystem: null }
  const FOLDER = files([{ access: 'write', path: at('/out') }], { write: ['/out'] })

  it.each([
    ['the network', NETWORK, [{ kind: 'network' }]],
    ['a folder to write', FOLDER, [{ kind: 'write', path: '/out' }]],
    [
      'the older form, without entries',
      { fileSystem: { read: ['/a'], write: ['/b'] } },
      [
        { kind: 'read', path: '/a' },
        { kind: 'write', path: '/b' }
      ]
    ],
    [
      'the whole disk, and one kind of file kept from it',
      files(
        [
          { access: 'write', path: special('root') },
          { access: 'deny', path: { type: 'glob_pattern', pattern: '/a/**/*.key' } }
        ],
        { globScanMaxDepth: 3 }
      ),
      [
        { kind: 'write', path: '/' },
        { kind: 'deny', path: '/a/**/*.key' }
      ]
    ],
    [
      'folders Codex names',
      files([
        { access: 'read', path: special('minimal') },
        { access: 'write', path: special('project_roots', { subpath: 'docs' }) },
        { access: 'write', path: special('project_roots', { subpath: null }) },
        { access: 'write', path: special('tmpdir') },
        { access: 'write', path: special('slash_tmp') }
      ]),
      [
        { kind: 'read', path: ':minimal' },
        { kind: 'write', path: ':workspace_roots/docs' },
        { kind: 'write', path: ':workspace_roots' },
        { kind: 'write', path: ':tmpdir' },
        { kind: 'write', path: '/tmp' }
      ]
    ]
  ])('names %s, and Allow waits for the full call', (_, permissions, access) => {
    const row = rowOf(wider(permissions))
    expect(row).toMatchObject({ access, view: 'part', answers: ['allow', 'deny'] })
    expect(JSON.parse(row.toolInput.additionalPermissions)).toEqual(permissions)
    expect(toolSummary(row.toolName, row.toolInput)).toBe("shell(/bin/zsh -lc 'touch t1.txt')")
  })

  it.each([
    ['it is not an object', 'all'],
    ['it asks for nothing', {}],
    ['all of it is null', { network: null, fileSystem: null }],
    ['the network is only refused', { network: { enabled: false } }],
    ['it has a permission Harnu does not know', { ...NETWORK, camera: true }],
    ['the network is not an object', { network: true }],
    ['the network has a key Harnu does not know', { network: { enabled: true, hosts: ['x'] } }],
    ['the network is neither on nor off', { network: { enabled: 'yes' } }],
    ['the files are not an object', { ...NETWORK, fileSystem: '/' }],
    ['the files have a key Harnu does not know', files([], { write: ['/out'], follow: true })],
    ['the entries are not a list', files({ access: 'write', path: at('/out') })],
    ['an entry is not an object', files(['/out'])],
    ['an entry has a key Harnu does not know', files([{ access: 'read', path: at('/a'), x: 1 }])],
    ['an entry has another access', files([{ access: 'execute', path: at('/out') }])],
    ['an entry has another kind of path', files([{ access: 'read', path: { type: 'host' } }])],
    [
      'a path has a key Harnu does not know',
      files([{ access: 'read', path: { ...at('/a'), x: 1 } }])
    ],
    ['a path is empty', files([{ access: 'write', path: at('') }])],
    ['a path is not absolute', files([{ access: 'write', path: at('out') }])],
    [
      'one entry of several cannot be read',
      files([
        { access: 'write', path: at('/out') },
        { access: 'write', path: special('home') }
      ])
    ],
    [
      'one folder of several in the older form cannot be read',
      { ...NETWORK, fileSystem: { read: null, write: ['/out', 'etc'] } }
    ],
    ['a glob has no text', files([{ access: 'deny', path: { type: 'glob_pattern' } }])],
    [
      'Codex does not know the folder either',
      files([{ access: 'write', path: special('unknown', { path: ':new' }) }])
    ],
    ['a special folder is new', files([{ access: 'write', path: special('home') }])],
    [
      'a special folder has a key Harnu does not know',
      files([{ access: 'write', path: special('root', { x: 1 }) }])
    ],
    [
      'the older form names a folder the entries do not',
      files([{ access: 'write', path: at('/out') }], { write: ['/out', '/etc'] })
    ],
    [
      'the older form names it for another access',
      files([{ access: 'read', path: at('/out') }], { write: ['/out'] })
    ],
    ['the older form is not a list', { fileSystem: { read: null, write: '/out' } }],
    [
      'the depth is not a number',
      files([{ access: 'read', path: at('/a') }], { globScanMaxDepth: 'x' })
    ]
  ])('offers no Allow when %s', (_, permissions) => {
    const row = rowOf(wider(permissions))
    expect(row).toMatchObject({ access: 'unreadable', view: 'part', answers: ['deny'] })
  })

  it('offers no Allow when Codex left out what more it asks', () => {
    // The stable protocol, 0.180.0: the rule is proposed, and no decision applies it.
    expect(rowOf(command({ availableDecisions: ['accept', 'cancel'] }))).toMatchObject({
      access: 'unreadable',
      view: 'part',
      answers: ['deny']
    })
  })

  it.each([
    ['a plain one', {}],
    [
      'one with no rule to propose',
      { proposedExecpolicyAmendment: null, availableDecisions: ['accept', 'cancel'] }
    ],
    ['one whose decisions Codex does not say', { availableDecisions: null }],
    ['one that says it asks for nothing more', { additionalPermissions: null }]
  ])('%s is as before', (_, over) => {
    const row = rowOf(command(over))
    expect(row).not.toHaveProperty('access')
    expect(row).toMatchObject({ view: 'whole', answers: ['allow', 'deny'] })
  })

  it('another decision with a rule in it does not stand for the one that applies the proposed rule', () => {
    const host = { network_policy_amendment: { host: 'example.com', action: 'allow' } }
    const availableDecisions = ['accept', { applyNetworkPolicyAmendment: host }, 'cancel']
    expect(rowOf(command({ availableDecisions }))).toMatchObject({
      access: 'unreadable',
      answers: ['deny']
    })
  })
})

/**
 * Codex asks about one network host without the command that wants it (0.180.0,
 * `app-server/src/bespoke_event_handling.rs`), so there is nothing Allow could stand beside.
 */
describe('a request for one network host', () => {
  const amendment = { host: 'example.com', action: 'allow' }
  const host = command({
    reason: 'Network access to example.com requires approval',
    networkApprovalContext: { host: 'example.com', protocol: 'https' },
    command: null,
    cwd: null,
    commandActions: null,
    proposedExecpolicyAmendment: null,
    proposedNetworkPolicyAmendments: [amendment],
    availableDecisions: [
      'accept',
      'acceptForSession',
      { applyNetworkPolicyAmendment: { network_policy_amendment: amendment } },
      'cancel'
    ]
  })

  it('has Deny only, with Codex’s reason, and says nothing of the sandbox', () => {
    const row = rowOf(host)
    expect(row).toMatchObject({
      view: 'unreadable',
      answers: ['deny'],
      reason: 'Network access to example.com requires approval'
    })
    expect(row).not.toHaveProperty('access')
    expect(row).not.toHaveProperty('mayLeaveSandbox')
  })
})

/** Codex's request has no field for it (0.180.0): evals/t545-codex/approvals.mjs, `sandbox`. */
describe('whether an allowed command may run without the sandbox', () => {
  const NETWORK = { network: { enabled: true } }

  it.each([
    ['a plain command, which may have asked for it', {}],
    ['one that a rule asks about', { proposedExecpolicyAmendment: null, reason: 'by policy' }],
    ['a second asking, after the sandbox stopped it', { approvalId: 'sandbox-retry:1' }],
    ['input for a terminal, which may run outside it', { kind: 'writeStdin' }],
    [
      'input for a terminal that was given more access',
      { kind: 'writeStdin', additionalPermissions: NETWORK }
    ]
  ])('%s: the row says so', (_, over) => {
    expect(rowOf(command(over)).mayLeaveSandbox).toBe(true)
  })

  it('leaves Allow where it was', () => {
    expect(rowOf(command())).toMatchObject({ view: 'whole', answers: ['allow', 'deny'] })
  })

  it.each([
    ['a command that asks for more access stays in it', wider(NETWORK)],
    ['one whose access Harnu cannot read has no Allow', wider({ camera: true })],
    ['one without a command has no Allow', command({ command: null })],
    ['a permission request runs nothing', ask('permissions', { permissions: NETWORK, cwd: CWD })]
  ])('%s: the row does not say it', (_, request) => {
    expect(rowOf(request)).not.toHaveProperty('mayLeaveSandbox')
  })

  it('a file change does not say it either', () => {
    expect(rowOf(ask('fileChange', {}), withChanges([ADD]))).not.toHaveProperty('mayLeaveSandbox')
  })
})

describe('how long an Allow lasts', () => {
  const NETWORK = { network: { enabled: true } }
  const permissions = (asked: unknown): CodexServerRequest =>
    ask('permissions', { permissions: asked, cwd: CWD })

  it('a permission request says that it is for the whole turn', () => {
    expect(rowOf(permissions(NETWORK)).lastsTurn).toBe(true)
  })

  it('one with no Allow does not', () => {
    expect(rowOf(permissions({ camera: true }))).not.toHaveProperty('lastsTurn')
  })

  it('a command and a file change are allowed once', () => {
    expect(rowOf(command())).not.toHaveProperty('lastsTurn')
    expect(rowOf(wider(NETWORK))).not.toHaveProperty('lastsTurn')
    expect(rowOf(ask('fileChange', {}), withChanges([ADD]))).not.toHaveProperty('lastsTurn')
  })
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

  it('names each thing asked for on the row, before it is opened', () => {
    expect(rowOf(request()).access).toEqual([{ kind: 'network' }, { kind: 'write', path: '/etc' }])
  })

  it('needs opening also when it asks for one thing, in the session’s own folder', () => {
    const row = rowOf(request({ permissions: { network: { enabled: true } } }))
    expect(Object.keys(row.toolInput)).toEqual(['asks', 'cwd', 'network'])
    expect(row).toMatchObject({ cwd: CWD, sessionCwd: CWD, view: 'part' })
  })

  it.each([
    ['network', { network: { enabled: true } }, ['allow', 'deny']],
    ['network, fileSystem', PERMISSIONS, ['allow', 'deny']],
    // BUG-37: a permission Harnu does not know is never one it can allow.
    ['0', { 0: true }, ['deny']],
    ['0, network', { network: { enabled: true }, 0: true }, ['deny']],
    ['asks', { asks: '' }, ['deny']],
    ['cwd', { cwd: '' }, ['deny']]
  ])('its line says what is asked (%s), and it needs opening', (line, permissions, answers) => {
    for (const over of [
      {},
      { cwd: '' },
      { cwd: null },
      { cwd: '/etc' },
      { 0: 'x', asks: 'none' }
    ]) {
      const row = rowOf(request({ permissions, ...over }))
      expect(toolSummary(row.toolName, row.toolInput)).toBe(`request_permissions(${line})`)
      expect(row).toMatchObject({ view: 'part', answers })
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

  it('shows a permission Harnu does not know, and offers no Allow for it', () => {
    const row = rowOf(request({ permissions: { camera: true } }))
    expect(row.toolInput.camera).toBe('true')
    expect(row).toMatchObject({ access: 'unreadable', answers: ['deny'] })
  })

  it.each([[undefined], [null], [{}], [{ network: null }], ['all']])(
    'offers no Allow when it says nothing (%j)',
    (permissions) => {
      expect(rowOf(request({ permissions }))).toMatchObject({
        access: 'unreadable',
        answers: ['deny']
      })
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
