/**
 * T545 D5 (plan Task 9, D-7): Copilot CLI's config descriptor. The tab edits only keys Harnu knows
 * the type of, never `hooks`, and the file is the one `COPILOT_HOME` points at.
 */
import { describe, it, expect } from 'vitest'
import { join } from 'node:path'
import { copilotConfigDescriptor } from '../src/main/providers/copilot/config-descriptor'
import { COPILOT_CLIENT_STATICS } from '../src/main/providers/copilot/adapter'

const d = copilotConfigDescriptor({}, '/home/user')

describe("Copilot CLI's config descriptor", () => {
  it('reads $COPILOT_HOME/settings.json, else ~/.copilot/settings.json', () => {
    expect(d.files).toEqual([
      { id: 'settings', path: join('/home/user', '.copilot', 'settings.json'), format: 'json' }
    ])
    expect(
      copilotConfigDescriptor({ COPILOT_HOME: '/scratch/cp' }, '/home/user').files[0].path
    ).toBe(join('/scratch/cp', 'settings.json'))
  })

  it('makes every known key writable and nothing else', () => {
    expect([...d.writable].sort()).toEqual(d.known.map((k) => k.path).sort())
  })

  it('never edits hooks, and Harnu owns no key in this file', () => {
    expect(d.known.some((k) => k.path === 'hooks' || k.path.startsWith('hooks.'))).toBe(false)
    expect(d.writable.some((w) => w === 'hooks' || w.startsWith('hooks.'))).toBe(false)
    expect(d.ownedKeys).toEqual([])
  })

  it('lists the keys of the plan, each in a declared group', () => {
    expect(d.known.map((k) => k.path)).toEqual([
      'model',
      'effortLevel',
      'defaultPermissionMode',
      'includeCoAuthoredBy',
      'memory',
      'autoUpdate',
      'theme',
      'banner',
      'renderMarkdown',
      'beep',
      'notifications'
    ])
    for (const k of d.known) expect(d.groups).toContain(k.group)
  })

  it('rides on the client statics', () => {
    expect(COPILOT_CLIENT_STATICS.settings?.config?.files[0].format).toBe('json')
  })
})
