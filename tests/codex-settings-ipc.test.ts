/**
 * T545 F8: the Config tab's calls for a client that reads its own file. Harnu asks the client only
 * while it is on, and refuses every write: Codex's own writer changes more than the edited key (D-8).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  enabled: true,
  readConfig: vi.fn(),
  writer: vi.fn()
}))
vi.mock('electron', () => ({ app: { getPath: () => '/ud' }, ipcMain: { handle: () => {} } }))
vi.mock('../src/main/client-config-writer', () => ({
  readClientConfig: h.writer,
  patchClientConfig: h.writer
}))
vi.mock('../src/main/adapter-registry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/adapter-registry')>()),
  adapterFor: () => ({ readConfig: h.readConfig }),
  probeManifest: async () => {},
  clientInfos: () => [
    {
      provider: 'codex',
      enabled: h.enabled,
      manifest: { cliVersion: '0.180.0', withinTestedRange: true }
    }
  ]
}))

import { patchClientSettings, readClientSettings } from '../src/main/claude-settings-ipc'

beforeEach(() => {
  h.enabled = true
  h.writer.mockReset()
  h.readConfig.mockReset().mockResolvedValue({
    path: '/scratch/codex/config.toml',
    settings: { model: 'm' },
    corrupt: false
  })
})

describe('Codex’s settings', () => {
  it('are what Codex says, read only inside the tested range too', async () => {
    expect(await readClientSettings('codex')).toEqual({
      path: '/scratch/codex/config.toml',
      settings: { model: 'm' },
      exists: true,
      corrupt: false,
      readOnly: true
    })
    expect(h.writer).not.toHaveBeenCalled()
  })

  it('a file Codex cannot load keeps the path Harnu expects', async () => {
    h.readConfig.mockResolvedValue({ path: undefined, settings: {}, corrupt: true })
    const read = await readClientSettings('codex')
    expect(read.path).toMatch(/config\.toml$/)
    expect(read.corrupt).toBe(true)
  })

  it('with Codex off, no Codex is asked', async () => {
    h.enabled = false
    await expect(readClientSettings('codex')).rejects.toThrow()
    expect(h.readConfig).not.toHaveBeenCalled()
  })

  it('a write is refused before any writer sees the file', async () => {
    const answer = await patchClientSettings('codex', { set: { model: 'other' } })
    expect(answer.ok).toBe(false)
    expect(h.writer).not.toHaveBeenCalled()
  })
})
