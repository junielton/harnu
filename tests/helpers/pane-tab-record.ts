import { vi } from 'vitest'
import { installPaneTabSync } from '../../src/renderer/src/lib/pane-tab-sync'
import type { TabLayout } from '../../src/renderer/src/lib/tab-layout'

/**
 * Tabs shell S-6: a side pane is saved as a tab of its folder's layout (`tab-layouts.json`), no longer in
 * `helpers.json`. These fakes give a store test the layout API and read back what was saved.
 */
export function paneTabRecordApi(saved: Record<string, unknown> = {}): {
  api: Record<string, unknown>
  tabLayoutsSet: ReturnType<typeof vi.fn>
  helpersSet: ReturnType<typeof vi.fn>
} {
  const tabLayoutsSet = vi.fn()
  const helpersSet = vi.fn(async () => {})
  const api = {
    tabLayoutsGet: vi.fn(async (folder: string) => saved[folder] ?? null),
    tabLayoutsSet,
    helpersSet,
    helpersGet: vi.fn(async () => null)
  }
  return { api, tabLayoutsSet, helpersSet }
}

/** Wire the panes to the layouts (call after `setActivePinia`). */
export function installPaneTabs(): void {
  installPaneTabSync()
}

/** The last layout saved for `folder`, or null. */
export function lastSavedLayout(
  tabLayoutsSet: ReturnType<typeof vi.fn>,
  folder: string
): TabLayout | null {
  const calls = tabLayoutsSet.mock.calls.filter((c) => c[0] === folder)
  return (calls.at(-1)?.[1] as TabLayout | undefined) ?? null
}

/** Let the per-folder load and the queued tab writes run. */
export async function settlePaneTabs(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}
