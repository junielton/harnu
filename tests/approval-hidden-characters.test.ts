// @vitest-environment jsdom
/**
 * T545 F5: characters nobody can see in what a client sent. The row shows each as an escape, and a call
 * that has one is opened before Allow. The same for every client: the row is shared.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import ApprovalRow from '../src/renderer/src/components/ApprovalRow.vue'
import {
  parseApprovalBody,
  parseEventApproval,
  type PendingApprovalWire
} from '../src/main/approval-parse'

const OWN = '/work/example-web'
const RLO = '\u202e'
const ZW = '\u200b'

const event = (over: Record<string, unknown> = {}): PendingApprovalWire =>
  parseEventApproval(
    {
      provider: 'codex',
      address: 'codex:t',
      ref: { nativeId: 't' },
      adapterRequestId: '1',
      tool: 'shell',
      input: { command: 'ls', cwd: OWN },
      options: ['allow-once', 'deny'],
      sessionCwd: OWN,
      ...over
    },
    { requestId: 'r', createdAtMs: 1 }
  )
const hook = (provider: string, tool_name: string, tool_input: unknown): PendingApprovalWire =>
  parseApprovalBody(
    { session_id: `${provider}:s`, cwd: OWN, tool_name, tool_input },
    { requestId: 'r', provider, createdAtMs: 1, deadlineMs: 2 }
  )

describe('a call with one needs the full call opened first', () => {
  it.each([
    ['that the font draws blank', { input: { command: 'touch ran.txt\uec03--dry-run', cwd: OWN } }],
    ['in the command', { input: { command: `sh ./${RLO}txt.cod`, cwd: OWN } }],
    ['in the reason', { reason: `to look${ZW}` }],
    ['in the tool’s name', { tool: `shell${ZW}` }],
    ['in the folder', { input: { command: 'ls', cwd: OWN + ZW }, sessionCwd: OWN + ZW }],
    ['in an argument’s name', { input: { [`command${ZW}`]: 'ls', cwd: OWN } }]
  ])('%s', (_, over) => {
    expect(event().view).toBe('whole')
    expect(event(over)).toMatchObject({ view: 'part', answers: ['allow', 'deny'] })
  })

  it.each([
    ['copilot', 'bash', { command: 'ls' }, { command: `ls${ZW}` }],
    ['copilot', 'edit', { path: '/a' }, { path: `/a${RLO}` }],
    ['antigravity', 'run_command', { CommandLine: 'ls' }, { CommandLine: `ls${RLO}` }],
    [
      'antigravity',
      'run_command',
      { CommandLine: 'ls', toolSummary: 'a' },
      { CommandLine: 'ls', toolSummary: `a${ZW}` }
    ]
  ])('of %s too (%s)', (provider, tool, plain, odd) => {
    expect(hook(provider, tool, plain).view).toBe('whole')
    expect(hook(provider, tool, odd).view).toBe('part')
  })

  it('and one Harnu cannot read stays Deny only', () => {
    expect(event({ input: null, reason: ZW })).toMatchObject({
      view: 'unreadable',
      answers: ['deny']
    })
  })

  it('what people write needs nothing more', () => {
    const input = { command: 'echo "olá שלום 👩‍💻"\n\tls', cwd: OWN }
    expect(event({ input, reason: 'déjà vu 👍🏽' }).view).toBe('whole')
  })

  it('the short summary, which a notification can show, has the escape too', () => {
    expect(event({ input: { command: `a${RLO}b`, cwd: OWN } }).summary).toBe('shell(a\\u{202E}b)')
  })
})

describe('the row', () => {
  const mountRow = (
    wire: PendingApprovalWire,
    sessionSummary = 'a session',
    folderAlias = 'example-web'
  ): VueWrapper =>
    mount(ApprovalRow, {
      global: { plugins: [i18n] },
      props: { approval: { ...wire, folderAlias, sessionSummary } }
    })

  beforeEach(() => {
    i18n.global.locale.value = 'en'
    setActivePinia(createPinia())
    ;(window as unknown as { api: unknown }).api = new Proxy(
      {},
      {
        get: (_t, key: string) => (key.startsWith('on') ? () => () => {} : vi.fn(async () => null))
      }
    )
  })

  it('shows every one, closed and open, wherever it is', async () => {
    const wire = event({
      input: { command: `sh ./${RLO}txt.cod`, cwd: `/etc${ZW}`, [`x${ZW}`]: `1${RLO}` },
      reason: `to${ZW} look`
    })
    const w = mountRow(wire, `my${RLO} session`)
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    expect(w.get('[data-approval-command]').text()).toBe('shell(sh ./\\u{202E}txt.cod)')
    expect(w.get('[data-approval-folder]').text()).toContain('Folder: /etc\\u{200B} (')
    expect(w.get('[data-approval-reason]').text()).toBe('codex says: to\\u{200B} look')
    expect(w.get('[data-approval-context]').text()).toContain('my\\u{202E} session')
    const full = w.get('[data-approval-full]')
    expect(full.findAll('dt').map((n) => n.text())).toEqual(['command', 'x\\u{200B}'])
    expect(full.findAll('dd').map((n) => n.text())).toEqual(['sh ./\\u{202E}txt.cod', '1\\u{202E}'])
    expect(w.html()).not.toMatch(/[\u202e\u200b]/)
  })

  it('shows a newline and a space that the name of a file would lose', async () => {
    const input = { files: 'add /a ', 'add /a ': 'x', 'add /b\nc': 'y' }
    const w = mountRow(event({ tool: 'apply_patch', input }))
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    const names = w.findAll('[data-approval-full] dt').map((n) => n.element.textContent)
    expect(names).toEqual(['files', 'add /a\\u{20}', 'add /b\\u{A}c'])
  })

  it('shows one in the tool’s name', () => {
    const w = mountRow(event({ tool: `sh${RLO}ell` }))
    expect(w.get('[data-approval-command]').text()).toBe('sh\\u{202E}ell(command=ls)')
    const bare = mountRow(event({ tool: `sh${RLO}ell`, input: {} }))
    expect(bare.get('[data-approval-command]').text()).toBe('sh\\u{202E}ell')
  })

  it('shows one in the folder’s name, also in what a screen reader says', () => {
    const w = mountRow(event(), 'a session', `exa${RLO}mple`)
    expect(w.get('[data-approval-context]').text()).toContain('exa\\u{202E}mple')
    const spoken = w
      .findAll('[data-approval-actions] button')
      .map((b) => b.attributes('aria-label'))
    expect(spoken).toEqual([
      'Allow shell(ls) in exa\\u{202E}mple',
      'Deny shell(ls) in exa\\u{202E}mple'
    ])
  })

  it('has no Allow until the call is open', async () => {
    const w = mountRow(event({ input: { command: `ls${ZW}`, cwd: OWN } }))
    const labels = (): string[] =>
      w.findAll('[data-approval-actions] button.bg-green-soft').map((b) => b.text())
    expect(labels()).toEqual([])
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    expect(labels()).toEqual(['Allow'])
  })

  it('keeps the lines of a command and of a change', async () => {
    const w = mountRow(event({ tool: 'apply_patch', input: { 'add /a': '+a\n\t+b\n' } }))
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    expect(w.get('[data-approval-full] dd').element.textContent).toContain('+a\n\t+b\n')
  })
})
