// @vitest-environment jsdom
/** T545 F5, task 3.3: the folder and the client's reason on an approval row (design.md §6). */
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
        toolInput: { command: 'ls', cwd: OWN },
        summary: 'shell(ls)',
        view: 'whole',
        createdAtMs: 1,
        deadlineMs: null,
        folderAlias: 'example-web',
        sessionSummary: 'do the thing',
        ...over
      } as never
    }
  })
}

const folder = (w: VueWrapper): string => w.get('[data-approval-folder]').text()
const has = (w: VueWrapper, what: string): boolean => w.find(`[data-approval-${what}]`).exists()

beforeEach(() => {
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    { get: (_t, key: string) => (key.startsWith('on') ? () => () => {} : vi.fn(async () => null)) }
  )
})

describe('the folder line', () => {
  it('names the folder of a command in the session’s own folder', () => {
    expect(folder(mountRow())).toBe(`Folder: ${OWN}`)
  })

  it('says when it is not the session’s own', () => {
    const w = mountRow({ cwd: '/etc', toolInput: { command: 'ls', cwd: '/etc' }, view: 'part' })
    expect(folder(w)).toBe("Folder: /etc (not this session's)")
  })

  it('writes out a newline and a space that the line would lose', () => {
    const cwd = '/etc\n/a  b '
    const w = mountRow({ cwd, toolInput: { command: 'ls', cwd }, view: 'part' })
    expect(folder(w)).toBe("Folder: /etc\\u{A}/a\\u{20}\\u{20}b\\u{20} (not this session's)")
  })

  it('says when the client named none', () => {
    const w = mountRow({ cwd: '', toolInput: { command: 'ls', cwd: '' }, view: 'part' })
    expect(folder(w)).toBe('codex did not say which folder this runs in.')
  })

  it('never calls a folder that is not absolute the session’s own', () => {
    const w = mountRow({ cwd: '.', sessionCwd: '.', toolInput: { command: 'ls', cwd: '.' } })
    expect(folder(w)).toBe("Folder: . (not this session's)")
  })

  it('is the same line once the call is open, and the only place that names it', async () => {
    const w = mountRow({ cwd: '/etc', toolInput: { command: 'ls', cwd: '/etc' }, view: 'part' })
    const closed = folder(w)
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    expect(folder(w)).toBe(closed)
    expect(w.findAll('[data-approval-folder]')).toHaveLength(1)
    expect(w.findAll('[data-approval-full] dt').map((n) => n.text())).toEqual(['command'])
  })

  it('is not there for a call without a folder of its own', () => {
    const w = mountRow({ cwd: '', toolName: 'apply_patch', toolInput: { 'add /x': 'y' } })
    expect(has(w, 'folder')).toBe(false)
  })

  it('is not there for a client that does not name its session’s folder', async () => {
    const w = mountRow({ sessionCwd: undefined, view: 'part' })
    expect(has(w, 'folder')).toBe(false)
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    expect(w.findAll('[data-approval-full] dt').map((n) => n.text())).toEqual(['command', 'cwd'])
  })
})

describe('the reason line', () => {
  it('is the client’s own words, named as such', () => {
    const w = mountRow({ reason: 'needs the network' })
    expect(w.get('[data-approval-reason]').text()).toBe('codex says: needs the network')
  })

  it('is not there without one', () => {
    expect(has(mountRow(), 'reason')).toBe(false)
  })
})
