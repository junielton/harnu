// @vitest-environment jsdom
/**
 * A create that succeeds with warnings must be seen (spec docs/specs/2026-12-30-artifacts, S-7:
 * "kept with a warning"): the real dialog, its real store and its real toasts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'
import NewWorktreeDialog from '../src/renderer/src/components/NewWorktreeDialog.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { i18n } from '@renderer/i18n'

const PREVIEW = {
  targetPath: '/repo/project-wave-2',
  baseRef: 'HEAD',
  mode: 'new-branch',
  seed: { copy: [], link: [] },
  commands: [],
  warnings: []
}

const NOT_BLOCKED =
  'Keep artifacts local: publishing is not blocked in /repo/project-wave-2 (its Claude Code settings could not be written).'

let mounted: ReturnType<typeof mount>[] = []
let created: { path: string; warnings: string[] }

beforeEach(() => {
  setActivePinia(createPinia())
  const api = {
    worktreeBranches: vi.fn(async () => []),
    worktreePlan: vi.fn(async () => PREVIEW),
    worktreeInheritOffer: vi.fn(async () => false),
    onWorktreeProgress: vi.fn(() => () => {}),
    worktreeCreate: vi.fn(async () => created)
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(t: Record<string, unknown>, k: string) {
      return k in t ? t[k] : () => () => {}
    }
  })
})

afterEach(() => {
  mounted.forEach((w) => w.unmount())
  mounted = []
  document.body.innerHTML = ''
})

async function createOne(warnings: string[]): Promise<ReturnType<typeof useUiStore>> {
  created = { path: PREVIEW.targetPath, warnings }
  const ui = useUiStore()
  ui.newWorktreePath = '/repo/project'
  mounted.push(mount(NewWorktreeDialog, { global: { plugins: [i18n] }, attachTo: document.body }))
  ui.dialog = 'newWorktree'
  await nextTick()
  const input = document.querySelector('input') as HTMLInputElement
  input.value = 'wave-2'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  const button = (): HTMLButtonElement =>
    [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Create worktree')
    ) as HTMLButtonElement
  // The plan is debounced: the button enables once the preview is in.
  await vi.waitFor(() => expect(button().disabled).toBe(false), { timeout: 3000 })
  button().click()
  await flushPromises()
  return ui
}

describe('NewWorktreeDialog — warnings of a create', () => {
  it('shows them in a warning toast that stays', async () => {
    const ui = await createOne(['base is behind its remote', NOT_BLOCKED])

    expect(ui.dialog).toBeNull()
    expect(ui.toasts).toHaveLength(1)
    expect(ui.toasts[0]).toMatchObject({
      kind: 'warning',
      title: 'Worktree created with warnings',
      timeoutMs: 0
    })
    expect(ui.toasts[0].description).toContain('base is behind its remote')
    expect(ui.toasts[0].description).toContain(NOT_BLOCKED)
  })

  it('keeps the plain success toast when there are none', async () => {
    const ui = await createOne([])

    expect(ui.toasts).toHaveLength(1)
    expect(ui.toasts[0]).toMatchObject({ kind: 'success', title: 'Worktree created' })
    expect(ui.toasts[0].description).toBeUndefined()
  })
})
