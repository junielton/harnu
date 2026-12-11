// @vitest-environment jsdom
/**
 * Everything the Automations window sends over `automations:*` crosses Electron IPC, which
 * structured-clones its arguments and refuses a Vue proxy ("Object could not be cloned"). The
 * other store tests mock `window.api`, so a reactive draft sailed through them; these stubs clone
 * what they receive the way `ipcRenderer.invoke` does.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import { draftToSave, type AutomationDraft } from '../../src/renderer/src/lib/automation-form'
import type { AutomationView } from '../../src/preload'

/** Throws like Electron's IPC when the argument holds a proxy. */
function ipcClone<T>(arg: T): T {
  return structuredClone(arg)
}

function draft(): AutomationDraft {
  return reactive({
    name: ' PR review ',
    enabled: true,
    subject: 'upkeep',
    triggers: [
      { kind: 'interval', everyMinutes: 30, days: [1, 2] },
      { kind: 'times', days: [1], at: ['09:00'] }
    ],
    conditions: [{ kind: 'hours', from: '08:00', to: '18:00' }],
    prompt: 'Check the build.',
    otherDo: { kind: 'skill', skill: 'harnu:status' },
    folders: ['/work/api-gateway'],
    mode: 'observe',
    model: 'sonnet',
    effort: 'high',
    timeoutSeconds: 1200,
    carryLastResult: false,
    allowNetwork: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'failure'
  }) as unknown as AutomationDraft
}

let api: Record<string, ReturnType<typeof vi.fn>>

beforeEach(() => {
  setActivePinia(createPinia())
  const saved = { id: 'new', enabled: true } as unknown as AutomationView
  api = {
    automationsSave: vi.fn(async (d: unknown) => (ipcClone(d), saved)),
    automationsSetEnabled: vi.fn(async (...a: unknown[]) => (ipcClone(a), saved)),
    automationsNeedsAct: vi.fn(async (a: unknown) => (ipcClone(a), { ok: true })),
    automationsDelete: vi.fn(async (...a: unknown[]) => ipcClone(a)),
    automationsStopRun: vi.fn(async (...a: unknown[]) => ipcClone(a)),
    automationsRunNow: vi.fn(async (...a: unknown[]) => ipcClone(a)),
    automationsRuns: vi.fn(async (...a: unknown[]) => (ipcClone(a), [])),
    automationsProjectRuns: vi.fn(async (...a: unknown[]) => (ipcClone(a), [])),
    dialogOpenDirectory: vi.fn(async () => ({ path: '/work/picked' }))
  }
  ;(window as unknown as { api: unknown }).api = api
})

describe('automations:* arguments are plain data', () => {
  it('save: a reactive draft reaches automationsSave structured-cloneable', async () => {
    const store = useAutomationsStore()
    await store.save(draftToSave(draft()))
    expect(api.automationsSave).toHaveBeenCalledTimes(1)
    const sent = api.automationsSave.mock.calls[0][0]
    expect(() => structuredClone(sent)).not.toThrow()
    expect(sent.name).toBe('PR review')
    expect(sent.triggers).toEqual([
      { kind: 'interval', everyMinutes: 30, days: [1, 2] },
      { kind: 'times', days: [1], at: ['09:00'] }
    ])
    expect(sent.do).toEqual({ kind: 'skill', skill: 'harnu:status' })
  })

  it('the other invokes carry only plain arguments', async () => {
    const store = useAutomationsStore()
    await store.setEnabled('pr', false)
    await store.runNow('pr')
    await store.stopRun('pr', '/work/api-gateway')
    await store.automationRuns('pr')
    await store.projectRuns('/work/api-gateway')
    await store.needsAct(reactive({ id: 'row-1', text: { params: {} } }) as never, 'chooseFolder')
    await store.needsAct(reactive({ id: 'row-1', text: { params: {} } }) as never, 'retry' as never)
    expect(api.automationsNeedsAct).toHaveBeenCalledTimes(2)
  })
})
