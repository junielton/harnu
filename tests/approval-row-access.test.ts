// @vitest-environment jsdom
/** BUG-37: a call that asks for more access says so in its row, open or closed (design.md §6). */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import ApprovalRow from '../src/renderer/src/components/ApprovalRow.vue'

const OWN = '/work/example-web'

function mountRow(over: Record<string, unknown> = {}): VueWrapper {
  return mount(ApprovalRow, {
    global: { plugins: [i18n] },
    props: {
      approval: {
        requestId: 'r1',
        sessionId: 'codex:t-1',
        provider: 'codex',
        cwd: OWN,
        sessionCwd: OWN,
        toolName: 'shell',
        toolInput: { command: 'ls', cwd: OWN, additionalPermissions: '{}' },
        summary: 'shell(ls)',
        view: 'part',
        answers: ['allow', 'deny'],
        createdAtMs: 1,
        deadlineMs: null,
        folderAlias: 'example-web',
        sessionSummary: 'do the thing',
        ...over
      } as never
    }
  })
}

const lines = (w: VueWrapper): string[] =>
  w.findAll('[data-approval-access] li').map((n) => n.text())
const answers = (w: VueWrapper): string[] =>
  w.findAll('[data-approval-actions] button:not([data-approval-toggle])').map((n) => n.text())
const openIt = (w: VueWrapper): Promise<void> =>
  w.get('[data-approval-toggle]').trigger('click', { detail: 1 })

beforeEach(() => {
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    { get: (_t, key: string) => (key.startsWith('on') ? () => () => {} : vi.fn(async () => null)) }
  )
})

describe('the access a call asks for', () => {
  const access = [
    { kind: 'network' },
    { kind: 'read', path: '/a' },
    { kind: 'write', path: '/b, /c' },
    { kind: 'deny', path: '/a/*.key' }
  ]

  it('is named one on a line, open or closed, and Allow comes with the full call', async () => {
    const w = mountRow({ access })
    const named = [
      'Also asks for network access',
      'Also asks to read /a',
      'Also asks to write to /b, /c',
      'Blocks reading /a/*.key'
    ]
    expect(lines(w)).toEqual(named)
    expect(answers(w)).toEqual(['Deny'])
    await openIt(w)
    expect(lines(w)).toEqual(named)
    expect(answers(w)).toEqual(['Deny', 'Allow'])
  })

  it('writes out a hidden character in a path', () => {
    const w = mountRow({ access: [{ kind: 'write', path: '/a\u202Eb' }] })
    expect(lines(w)).toEqual(['Also asks to write to /a\\u{202E}b'])
  })

  it.each([
    [
      'a newline, which could pass for a line of its own',
      '/a\nAlso asks to read /b',
      '/a\\u{A}Also asks to read /b'
    ],
    ['a tab', '/a\tb', '/a\\u{9}b'],
    ['two spaces', '/a  b', '/a\\u{20}\\u{20}b'],
    ['a space at the end', '/a ', '/a\\u{20}'],
    ['a space at the start, as a pattern can have', ' a/*.key', '\\u{20}a/*.key'],
    ['not a plain space', '/a b', '/a b']
  ])('writes out what a line would lose of a path: %s', (_, path, shown) => {
    // The raw text: the browser collapses what `text()` would trim.
    const li = mountRow({ access: [{ kind: 'write', path }] }).findAll('[data-approval-access] li')
    expect(li.map((n) => n.element.textContent)).toEqual([`Also asks to write to ${shown}`])
  })

  it('that Harnu cannot read says where to answer, and Allow never comes', async () => {
    const w = mountRow({ access: 'unreadable', answers: ['deny'] })
    const says =
      "Harnu can't read all of the access this asks for, so it offers no Allow. Answer it in codex's own terminal."
    expect(w.get('[data-approval-access]').text()).toBe(says)
    await openIt(w)
    expect(answers(w)).toEqual(['Deny'])
  })

  it('of a call that shows nothing at all is told once', () => {
    const w = mountRow({
      access: 'unreadable',
      view: 'unreadable',
      toolInput: {},
      answers: ['deny']
    })
    expect(w.find('[data-approval-access]').exists()).toBe(true)
    expect(w.find('[data-approval-unreadable]').exists()).toBe(false)
  })

  it('has no line when there is none', () => {
    expect(mountRow().find('[data-approval-access]').exists()).toBe(false)
  })
})

describe('a permission that lasts for the turn', () => {
  const asks = { view: 'part', toolName: 'request_permissions', toolInput: { asks: 'network' } }
  const line = (w: VueWrapper) => w.find('[data-approval-turn]')

  it('says so before it is opened, since its Allow looks like the one of a single command', () => {
    const w = mountRow({ ...asks, lastsTurn: true })
    expect(line(w).text()).toBe('If you allow it, codex has this access until the end of the turn.')
  })

  it('a call that is allowed once has no such line', () => {
    expect(line(mountRow()).exists()).toBe(false)
  })
})

describe('a command that may run without the sandbox', () => {
  const plain = { view: 'whole', toolInput: { command: 'ls', cwd: OWN } }
  const line = (w: VueWrapper) => w.find('[data-approval-sandbox]')

  it('says so, with Allow at once', () => {
    const w = mountRow({ ...plain, mayLeaveSandbox: true })
    expect(line(w).text()).toBe("If you allow it, it may run without codex's sandbox.")
    expect(answers(w)).toEqual(['Allow', 'Deny'])
  })

  it('has no such line when Harnu does not know of it', () => {
    expect(line(mountRow(plain)).exists()).toBe(false)
  })
})
