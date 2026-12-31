/**
 * T545 D3: the board's Dispatch of a card on another client. The launch skips the routing table (the
 * client uses its own model and effort) and names the client; a card with no client is unchanged. The
 * plan refuses a client that is off before any grant unit is reserved.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({ enabled: [] as string[] }))
vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/experimental-clients', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isClientEnabled: (p: string): boolean => h.enabled.includes(p)
}))

import { cardDispatchLaunch, otherClientOf } from '../src/renderer/src/lib/card-dispatch-client'
import { createCardFile, planDispatchWithClient } from '../src/main/roadmap-ipc'
import { MANIFEST_BOOT_LABELS } from '../src/main/roadmap-core'
import { realTmpdir } from './helpers/tmp'

const routing = { model: 'sonnet', effort: 'high' }

describe('cardDispatchLaunch', () => {
  it('a card with no client takes the routing table, as before', () => {
    expect(cardDispatchLaunch({}, routing)).toEqual({
      bootOverride: routing,
      note: 'dispatched-with: sonnet·high'
    })
    expect(cardDispatchLaunch({ provider: 'claude' }, routing)).toEqual({
      bootOverride: routing,
      note: 'dispatched-with: sonnet·high'
    })
  })
  it("another client's card launches with its own defaults and names the client", () => {
    expect(cardDispatchLaunch({ provider: 'copilot' }, routing)).toEqual({
      provider: 'copilot',
      note: 'dispatched-with: copilot · default'
    })
  })
})

describe('cardDispatchLaunch with a stamped client model (D-5)', () => {
  it('launches with the model and effort the manifest wrote on the card', () => {
    expect(
      cardDispatchLaunch(
        { provider: 'copilot', clientModel: 'gpt-5-mini', clientEffort: 'high' },
        routing
      )
    ).toEqual({
      provider: 'copilot',
      bootOverride: { model: 'gpt-5-mini', effort: 'high' },
      note: 'dispatched-with: copilot · gpt-5-mini·high'
    })
    expect(cardDispatchLaunch({ provider: 'copilot', clientEffort: 'low' }, routing)).toEqual({
      provider: 'copilot',
      bootOverride: { effort: 'low' },
      note: 'dispatched-with: copilot · default·low'
    })
  })
})

describe('otherClientOf (the confirm hides the routing pickers for another client)', () => {
  it('names another client, and nothing for the default client or none', () => {
    expect(otherClientOf({ provider: 'copilot' })).toBe('copilot')
    expect(otherClientOf({ provider: 'claude' })).toBeNull()
    expect(otherClientOf({})).toBeNull()
  })
})

describe('planDispatchWithClient', () => {
  let folder: string
  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-card-client-'))
    h.enabled = []
  })
  afterEach(async () => {
    await fs.rm(folder, { recursive: true, force: true })
  })

  it.each(['copilot', 'codex'])('refuses a card whose client (%s) is off', async (client) => {
    await createCardFile(
      folder,
      'fix-login',
      `---\nid: fix-login\ntitle: Fix\nstatus: ready\nprovider: ${client}\n---\nDo it.`
    )
    const plan = await planDispatchWithClient(folder, 'fix-login', MANIFEST_BOOT_LABELS)
    expect(plan).toMatchObject({ ok: false, code: 'client-refused' })
    expect(plan.ok === false && 'message' in plan && plan.message).toContain(
      `CLIENT_DISABLED: card "fix-login" asks for ${client}, which is off`
    )
  })

  it('a card with no client plans as before', async () => {
    await createCardFile(
      folder,
      'fix-login',
      '---\nid: fix-login\ntitle: Fix\nstatus: ready\n---\nDo it.'
    )
    const plan = await planDispatchWithClient(folder, 'fix-login', MANIFEST_BOOT_LABELS)
    expect(plan.ok).toBe(true)
  })
})
