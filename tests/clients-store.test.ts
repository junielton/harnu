import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { ClientInfo } from '../src/shared/agent-adapter'
import { ALL_OFF_MANIFEST, capabilityGates } from '../src/shared/capability-gates'
import { useClientsStore } from '../src/renderer/src/stores/clients'

const COPILOT: ClientInfo = {
  provider: 'copilot',
  displayName: 'Copilot CLI',
  experimental: true,
  enabled: true,
  enabledAfterRestart: true,
  installed: true,
  cliVersion: '1.0.124',
  installCommand: null,
  resumeCommand: 'copilot --resume {id}',
  manifest: {
    ...ALL_OFF_MANIFEST,
    provider: 'copilot',
    resume: true,
    answersApprovals: true,
    externalSessions: 'all'
  }
}

let changed: (() => void) | null = null
const setEnabled = vi.fn()
function installApi(infos: ClientInfo[]): void {
  ;(globalThis as unknown as { window: unknown }).window = {
    api: {
      clientsList: vi.fn().mockResolvedValue(infos),
      clientsSetEnabled: setEnabled,
      clientsProbe: vi.fn().mockResolvedValue(undefined),
      onClientsChanged: (cb: () => void) => {
        changed = cb
        return () => {}
      }
    }
  }
}

describe('useClientsStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    changed = null
  })

  it('before anything loads, a bare row keeps the default client features', () => {
    installApi([])
    const store = useClientsStore()
    expect(store.gatesForSession({}).fork.on).toBe(true)
    expect(store.gatesForSession({}).taskStateAfterRestart.on).toBe(true)
  })

  it('a row of a client with no info loaded reads all-off (Review Focus 1)', () => {
    installApi([])
    const store = useClientsStore()
    expect(store.gatesForSession({ provider: 'copilot' })).toEqual(
      capabilityGates(ALL_OFF_MANIFEST)
    )
  })

  it('a client listed but not probed yet reads all-off', async () => {
    installApi([{ ...COPILOT, manifest: null }])
    const store = useClientsStore()
    await store.load()
    expect(store.gatesForSession({ provider: 'copilot' }).approvalInbox.on).toBe(false)
  })

  it('with its info loaded, a copilot row gets copilot gates', async () => {
    installApi([COPILOT])
    const store = useClientsStore()
    await store.load()
    const g = store.gatesForSession({ provider: 'copilot' })
    expect(g.fork.on).toBe(false)
    expect(g.approvalInbox.on).toBe(true)
    expect(store.infoFor('copilot')?.displayName).toBe('Copilot CLI')
  })

  it('enabledClients lists only clients the flag turned on, and a change reloads', async () => {
    installApi([{ ...COPILOT, enabled: false }])
    const store = useClientsStore()
    await store.load()
    expect(store.enabledClients).toEqual([])
    ;(window.api.clientsList as ReturnType<typeof vi.fn>).mockResolvedValue([COPILOT])
    changed?.()
    await vi.waitFor(() => expect(store.enabledClients.map((c) => c.provider)).toEqual(['copilot']))
  })

  it('turning a client on saves it and says a restart applies it (D-6)', async () => {
    installApi([{ ...COPILOT, enabled: false, enabledAfterRestart: false }])
    const store = useClientsStore()
    await store.load()
    expect(store.pendingRestart).toBe(false)
    setEnabled.mockResolvedValueOnce({ ok: true })
    ;(window.api.clientsList as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { ...COPILOT, enabled: false, enabledAfterRestart: true }
    ])
    expect(await store.setEnabled('copilot', true)).toBe(true)
    expect(setEnabled).toHaveBeenCalledWith({ provider: 'copilot', on: true })
    expect(store.pendingRestart).toBe(true)
  })

  it('a refused save reports false and changes nothing', async () => {
    installApi([{ ...COPILOT, enabled: false, enabledAfterRestart: false }])
    const store = useClientsStore()
    await store.load()
    setEnabled.mockResolvedValueOnce({ ok: false, error: 'WRITE_FAILED' })
    expect(await store.setEnabled('copilot', true)).toBe(false)
    expect(store.pendingRestart).toBe(false)
  })
})
