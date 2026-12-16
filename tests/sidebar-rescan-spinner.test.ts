// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h, watch } from 'vue'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useSidebarActions } from '../src/renderer/src/composables/useSidebarActions'
import type { FolderEntry } from '../src/preload'

/**
 * BUG-343 — the header "Rescan folders" icon spins from the start of a rescan until it finishes. The
 * composable runs here against the real sessions store; only `window.api` is faked, so each inner step
 * (main's rescan, then applying its result) can be held open and released by the test.
 */

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: Error) => void
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const DISK = [
  { path: '/repos/alpha', alias: 'alpha', gitBranch: 'main', sessions: [] }
] as unknown as FolderEntry[]

/** One entry per `window.api.rescan()` call, in call order. */
let scans: Deferred<FolderEntry[]>[]
/** The second inner step: applying the result reads the user's projects. */
let userProjectsList: ReturnType<typeof vi.fn>

function installWindow(): void {
  scans = []
  userProjectsList = vi.fn(async () => ({ projects: [], hiddenPaths: [] }))
  ;(window as unknown as { api: unknown }).api = {
    rescan: vi.fn(() => {
      const scan = deferred<FolderEntry[]>()
      scans.push(scan)
      return scan.promise
    }),
    userProjectsList,
    orchestratorListArmed: vi.fn(async () => []),
    getPathForFile: vi.fn(() => null)
  }
}

let host: VueWrapper | null = null

/** The composable, plus every value the spinner flag took while the test ran. */
function setup(): { actions: ReturnType<typeof useSidebarActions>; toggles: boolean[] } {
  let actions!: ReturnType<typeof useSidebarActions>
  const toggles: boolean[] = []
  host = mount(
    defineComponent({
      setup() {
        actions = useSidebarActions()
        watch(actions.rescanning, (on) => toggles.push(on), { flush: 'sync' })
        return () => h('div')
      }
    }),
    { global: { plugins: [i18n] } }
  )
  return { actions, toggles }
}

beforeEach(() => {
  setActivePinia(createPinia())
  installWindow()
  useSessionsStore()
})
afterEach(() => {
  host?.unmount()
  host = null
  vi.restoreAllMocks()
})

describe('rescan spinner (BUG-343)', () => {
  it('turns on once and off once across the inner steps of one rescan', async () => {
    const projects = deferred<{ projects: []; hiddenPaths: [] }>()
    userProjectsList.mockImplementation(() => projects.promise)
    const { actions, toggles } = setup()

    const run = actions.rescan()
    expect(actions.rescanning.value).toBe(true)
    scans[0].resolve(DISK)
    await flushPromises()
    expect(actions.rescanning.value).toBe(true)
    projects.resolve({ projects: [], hiddenPaths: [] })
    await run

    expect(toggles).toEqual([true, false])
  })

  it('keeps spinning while a second rescan is still running after the first one ends', async () => {
    const { actions, toggles } = setup()

    const first = actions.rescan()
    const second = actions.rescan()
    scans[0].resolve(DISK)
    await first
    expect(actions.rescanning.value).toBe(true)

    scans[1].resolve(DISK)
    await second
    expect(toggles).toEqual([true, false])
  })

  it('keeps spinning when a later rescan ends before an earlier one', async () => {
    const { actions, toggles } = setup()

    const first = actions.rescan()
    const second = actions.rescan()
    scans[1].resolve(DISK)
    await second
    expect(actions.rescanning.value).toBe(true)

    scans[0].resolve(DISK)
    await first
    expect(toggles).toEqual([true, false])
  })

  it('stops when the rescan throws', async () => {
    const { actions, toggles } = setup()

    const run = actions.rescan()
    scans[0].reject(new Error('scan cancelled'))
    await run

    expect(toggles).toEqual([true, false])
  })

  it('stops after the last rescan when an overlapping one throws first', async () => {
    const { actions, toggles } = setup()

    const first = actions.rescan()
    const second = actions.rescan()
    scans[0].reject(new Error('scan cancelled'))
    await first
    expect(actions.rescanning.value).toBe(true)

    scans[1].reject(new Error('scan cancelled'))
    await second
    expect(toggles).toEqual([true, false])
  })
})
