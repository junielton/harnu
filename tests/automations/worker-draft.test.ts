/**
 * Automations P6 S-8 — what `workers:start` keeps of a draft sent by the window.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/nope', isPackaged: false, on: vi.fn(), getAppPath: () => '/nope' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] }
}))

import { draftOf } from '../../src/main/automations/jobs-ipc'

describe('the draft of workers:start', () => {
  const sent = { goal: 'Do it', folder: '/org/proj/www', finish: { kind: 'confirm' }, wakes: [] }

  it('keeps an explicit "no brief" with the session it came from', () => {
    const draft = draftOf({ ...sent, noBrief: true, sourceSessionId: 'op-1' })
    expect(draft).toMatchObject({ noBrief: true, sourceSessionId: 'op-1' })
  })

  it('takes nothing but true for it', () => {
    expect(draftOf({ ...sent, noBrief: 'yes' })).not.toHaveProperty('noBrief')
  })
})
