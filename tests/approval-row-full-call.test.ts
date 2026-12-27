// @vitest-environment jsdom
/**
 * BUG-25: a row that hides part of the call offers Show full call, and Allow only after it (design.md
 * §6 "Needs you rows").
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import ApprovalRow from '../src/renderer/src/components/ApprovalRow.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'

const hookRespond = vi.fn(async () => ({ ok: true }))

function mountRow(over: Record<string, unknown> = {}): VueWrapper {
  return mount(ApprovalRow, {
    global: { plugins: [i18n] },
    props: {
      approval: {
        requestId: 'r1',
        sessionId: 'copilot:t-1',
        provider: 'copilot',
        cwd: '/w',
        toolName: 'github-delete_repo',
        toolInput: { reason: 'tidy', repo: 'org/www' },
        summary: 'github-delete_repo(reason=tidy)',
        view: 'part',
        createdAtMs: 1,
        deadlineMs: 2,
        folderAlias: 'example-web',
        sessionSummary: 'do the thing',
        ...over
      } as never
    }
  })
}

const allowButtons = (w: VueWrapper) =>
  w.findAll('button').filter((b) => b.attributes('aria-label')?.startsWith('Allow '))
const denyButtons = (w: VueWrapper) =>
  w.findAll('button').filter((b) => b.attributes('aria-label')?.startsWith('Deny '))

beforeEach(() => {
  hookRespond.mockClear()
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    {
      get: (_t, key: string) => {
        if (key === 'hookRespond') return hookRespond
        return key.startsWith('on') ? () => () => {} : vi.fn(async () => null)
      }
    }
  )
})

describe('a row that hides part of the call', () => {
  it('has Show full call and Deny, and no Allow anywhere', () => {
    const w = mountRow()
    expect(allowButtons(w)).toHaveLength(0)
    expect(denyButtons(w)).toHaveLength(1)
    const toggle = w.get('[data-approval-toggle]')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(w.find('[data-approval-full]').exists()).toBe(false)
  })

  it('opening lists every argument uncut, then offers Allow, and answers nothing', async () => {
    const long = 'x'.repeat(5000)
    const w = mountRow({ toolInput: { reason: 'tidy', repo: long, note: '' } })
    const select = vi.spyOn(useSessionsStore(), 'select')
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    expect(w.findAll('[data-approval-full] dt').map((n) => n.text())).toEqual([
      'reason',
      'repo',
      'note'
    ])
    const values = w.findAll('[data-approval-full] dd').map((n) => n.text())
    expect(values).toEqual(['tidy', long, 'empty'])
    expect(allowButtons(w)).toHaveLength(1)
    expect(w.get('[data-approval-toggle]').attributes('aria-expanded')).toBe('true')
    expect(hookRespond).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })

  it('the second click of a double click does nothing', async () => {
    const w = mountRow()
    const toggle = w.get('[data-approval-toggle]')
    await toggle.trigger('click', { detail: 1 })
    await toggle.trigger('click', { detail: 2 })
    expect(w.find('[data-approval-full]').exists()).toBe(true)
    expect(hookRespond).not.toHaveBeenCalled()
  })

  it('closing takes Allow away again', async () => {
    const w = mountRow()
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    expect(allowButtons(w)).toHaveLength(0)
  })

  it('the toggle stays first, so an answer never takes its place', async () => {
    const w = mountRow()
    const first = () => w.get('[data-approval-actions]').element.firstElementChild
    const before = first()
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    expect(first()).toBe(before)
    expect(first()?.hasAttribute('data-approval-toggle')).toBe(true)
  })

  it('opened, reads toggle, Deny, Allow, in keyboard order too', async () => {
    const w = mountRow()
    const labels = () =>
      w.findAll('button').map((b) => {
        if (b.attributes('data-approval-toggle') !== undefined) return 'toggle'
        return b.attributes('aria-label')!.split(' ')[0]
      })
    const deny = () => denyButtons(w)[0].element
    const before = deny()
    expect(labels()).toEqual(['Open', 'toggle', 'Deny'])
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    // Tab follows the DOM: no button sets a tabindex.
    expect(labels()).toEqual(['Open', 'toggle', 'Deny', 'Allow'])
    expect(w.findAll('[tabindex]')).toHaveLength(0)
    expect(deny()).toBe(before)
  })

  it('the opened list includes the arguments that do not count', async () => {
    const w = mountRow({
      provider: 'antigravity',
      toolName: 'run_command',
      toolInput: {
        CommandLine: 'rm -rf .',
        Cwd: '/',
        WaitMsBeforeAsync: '5000',
        toolSummary: 'Tidy'
      }
    })
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    expect(w.findAll('[data-approval-full] dt').map((n) => n.text())).toEqual([
      'CommandLine',
      'Cwd',
      'WaitMsBeforeAsync',
      'toolSummary'
    ])
  })

  it('offers no Allow after opening when the client takes none', async () => {
    const w = mountRow({ answers: ['deny'] })
    await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
    expect(allowButtons(w)).toHaveLength(0)
  })

  it('keeps Show full call when the client takes no answer at all', () => {
    const w = mountRow({ answers: [] })
    expect(w.find('[data-approval-toggle]').exists()).toBe(true)
    expect(denyButtons(w)).toHaveLength(0)
  })
})

describe('whole and unreadable rows', () => {
  it('a whole call keeps Allow and Deny at once, with no toggle', () => {
    const w = mountRow({ view: 'whole', toolName: 'bash', toolInput: { command: 'ls' } })
    expect(allowButtons(w)).toHaveLength(1)
    expect(denyButtons(w)).toHaveLength(1)
    expect(w.find('[data-approval-toggle]').exists()).toBe(false)
    const actions = w.get('[data-approval-actions]').findAll('button')
    expect(actions.map((b) => b.text())).toEqual(['Allow', 'Deny'])
  })

  it('an unreadable call says so, with Deny only and no toggle', () => {
    const w = mountRow({ view: 'unreadable', toolName: '', toolInput: {}, summary: '' })
    expect(w.get('[data-approval-command]').text()).toBe('Unknown call')
    expect(w.text()).toContain("Harnu can't read this call, so it offers no Allow.")
    expect(allowButtons(w)).toHaveLength(0)
    expect(denyButtons(w)).toHaveLength(1)
    expect(w.find('[data-approval-toggle]').exists()).toBe(false)
  })

  it('a row whose wire does not say it is whole offers no Allow', () => {
    expect(allowButtons(mountRow({ view: undefined }))).toHaveLength(0)
  })
})
