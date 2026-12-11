// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'

/**
 * Clean a worktree when its PR merges, S-3 (AC-12): Settings → Cleanup shows the per-repo
 * "Clean up worktrees when their PR merges or closes" switch, off by default, its value survives
 * a restart (it lives in user-projects.json), and every new string exists in both locales.
 */

const h = vi.hoisted(() => ({ userDataDir: '' }))
vi.mock('electron', () => ({
  app: { getPath: (): string => h.userDataDir },
  ipcMain: { handle: (): void => {} }
}))

import CleanupSettingsPane from '../src/renderer/src/components/CleanupSettingsPane.vue'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import { defaultGcPrefs } from '../src/main/gc/gc-prefs'
import type { GcSnapshot } from '../src/main/gc/gc-wire'
import {
  getUserProjectCleanOnPrMerge,
  readUserProjects,
  setUserProjectCleanOnPrMerge
} from '../src/main/user-projects'
import { cloneGuardedApi } from './helpers/containers-api'
import { realTmpdir } from './helpers/tmp'
import { NOW, bundle } from './gc-fixtures'

const REPO_A = '/ws/org/proj/www'
const REPO_B = '/ws/org/api-gateway'

beforeEach(async () => {
  setActivePinia(createPinia())
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-prmerge-'))
})
afterEach(async () => {
  await fs.rm(h.userDataDir, { recursive: true, force: true })
})

function stubApi(): { set: ReturnType<typeof vi.fn> } {
  const a = bundle('/ws/trees/PROJ-231-wave-1', 'ready')
  const b = bundle('/ws/trees/api-1', 'ready')
  const snapshot: GcSnapshot = {
    scannedAt: NOW,
    bundles: [a, { ...b, item: { ...b.item, repoPath: REPO_B } }],
    orphanVolumes: [],
    docker: { buildCacheReclaimableBytes: null, danglingImages: null },
    prefs: defaultGcPrefs(),
    lastCycle: null,
    nextCycleAt: null
  } as unknown as GcSnapshot
  // Backed by the real store, so the pane round-trips through user-projects.json.
  const set = vi.fn(async (repo: string, enabled: boolean) => {
    await setUserProjectCleanOnPrMerge(repo, enabled)
    return getUserProjectCleanOnPrMerge(repo)
  })
  ;(window as unknown as { api: unknown }).api = cloneGuardedApi({
    gcPrefs: vi.fn(async () => defaultGcPrefs()),
    gcSetPrefs: vi.fn(async (p: unknown) => p),
    gcSnapshot: vi.fn(async () => snapshot),
    gcJobs: vi.fn(async () => []),
    gcCleanOnPrMerge: vi.fn(async (repos: string[]) => {
      const out: Record<string, boolean> = {}
      for (const r of repos) out[r] = await getUserProjectCleanOnPrMerge(r)
      return out
    }),
    gcSetCleanOnPrMerge: set,
    onGcProgress: () => () => {},
    onGcDone: () => () => {},
    onGcCycle: () => () => {},
    onGcDockerWatch: () => () => {},
    reaperPrefs: vi.fn(async () => ({
      version: 1,
      autoScan: true,
      intervalMs: 3_600_000,
      notifyOnHarvestable: true,
      neverDeleteRemote: false,
      protectedBranches: ['main'],
      minAgeDays: 0,
      dehydrateIdleDays: 7
    })),
    reaperSetPrefs: vi.fn(async (p: unknown) => p)
  })
  return { set }
}

async function mountPane() {
  const w = mount(CleanupSettingsPane, { global: { plugins: [i18n] } })
  await flushPromises()
  await flushPromises()
  return w
}

describe('release on merge switch (S-3)', () => {
  it('toggle, persist and i18n', async () => {
    const { set } = stubApi()
    const w = await mountPane()
    const section = w.get('[data-testid="cleanup-settings-pr-merge"]')
    expect(section.text()).toContain(en.cleanup.gc.settings.prMerge.label)
    expect(section.text()).toContain('Clean up worktrees when their PR merges or closes')

    // One switch per repo the scan knows, every one off by default.
    const toggles = () => w.findAll('[data-testid="gc-pr-merge"]')
    expect(toggles()).toHaveLength(2)
    for (const t of toggles()) expect(t.attributes('aria-checked')).toBe('false')

    // Switching one on writes that repo only.
    const order = [REPO_B, REPO_A] // sorted: api-gateway before proj
    await toggles()[1]!.trigger('click')
    expect(set).toHaveBeenCalledWith(order[1], true)
    await set.mock.results[0]!.value // the real disk write
    await flushPromises()
    expect(toggles()[1]!.attributes('aria-checked')).toBe('true')
    expect(toggles()[0]!.attributes('aria-checked')).toBe('false')

    // A restart: a fresh store and a fresh pane read the value back from disk.
    expect((await readUserProjects()).projects.find((p) => p.path === REPO_A)?.cleanOnPrMerge).toBe(
      true
    )
    w.unmount()
    setActivePinia(createPinia())
    stubApi()
    const again = await mountPane()
    await vi.waitFor(() => {
      const on = again.findAll('[data-testid="gc-pr-merge"]')[1]
      expect(on?.attributes('aria-checked')).toBe('true')
    })
    const after = again.findAll('[data-testid="gc-pr-merge"]')
    expect(after[0]!.attributes('aria-checked')).toBe('false')
    // A worktree of the repo resolves to its main checkout's value.
    expect(await getUserProjectCleanOnPrMerge(REPO_B)).toBe(false)

    // Every new string exists in both locales, non-empty.
    const keys = Object.keys(en.cleanup.gc.settings.prMerge)
    expect(Object.keys(ptBR.cleanup.gc.settings.prMerge).sort()).toEqual([...keys].sort())
    for (const k of keys) {
      const pt = (ptBR.cleanup.gc.settings.prMerge as Record<string, string>)[k]
      expect(pt, k).toBeTruthy()
    }
  })
})
