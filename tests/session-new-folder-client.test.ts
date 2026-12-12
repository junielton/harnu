// @vitest-environment jsdom
/**
 * T545 D4 (D-8): ⌘N starts a session on the folder's default client (the Startup dialog's `client`),
 * while that client is enabled and installed. With only Claude enabled it reads nothing and starts
 * Claude, exactly as before.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import type { ClientInfo } from '../src/shared/agent-adapter'
import { ALL_OFF_MANIFEST } from '../src/shared/capability-gates'

const info = (provider: string, over: Partial<ClientInfo> = {}): ClientInfo => ({
  provider,
  displayName: provider,
  installCommand: null,
  resumeCommand: null,
  experimental: provider !== 'claude',
  enabled: true,
  enabledAfterRestart: true,
  installed: true,
  cliVersion: '1.0.0',
  manifest: { ...ALL_OFF_MANIFEST, provider },
  ...over
})

const getFolder = vi.fn()
async function setup(infos: ClientInfo[], folderCfg: Record<string, unknown>) {
  getFolder.mockReset().mockResolvedValue(folderCfg)
  ;(globalThis as unknown as { window: Window }).window.api = {
    clientsList: vi.fn().mockResolvedValue(infos),
    onClientsChanged: vi.fn().mockReturnValue(() => {}),
    claudeConfigGetFolder: getFolder
  } as unknown as Window['api']
  await useClientsStore().load()
  const store = useSessionsStore()
  store.folders.push({
    path: '/repo/alpha',
    alias: 'alpha',
    expanded: false,
    sessions: []
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  store.selectFolder('/repo/alpha')
  return store
}

const rowOf = (store: ReturnType<typeof useSessionsStore>, id: string | null) =>
  store.folders[0].sessions.find((s) => s.sessionId === id)

describe('newSessionWithFolderDefault', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it("starts the folder's default client", async () => {
    const store = await setup([info('claude'), info('copilot')], { client: 'copilot' })
    const id = await store.newSessionWithFolderDefault()
    expect(rowOf(store, id)?.provider).toBe('copilot')
  })

  it('with only Claude enabled, reads nothing and starts Claude', async () => {
    const store = await setup([info('claude'), info('copilot', { enabled: false })], {
      client: 'copilot'
    })
    const id = await store.newSessionWithFolderDefault()
    expect(getFolder).not.toHaveBeenCalled()
    expect(id).toBeTruthy()
    expect(rowOf(store, id)?.provider).toBeUndefined()
  })

  it('a default client that is not installed falls back to Claude', async () => {
    const store = await setup([info('claude'), info('copilot', { installed: false })], {
      client: 'copilot'
    })
    const id = await store.newSessionWithFolderDefault()
    expect(id).toBeTruthy()
    expect(rowOf(store, id)?.provider).toBeUndefined()
  })
})
