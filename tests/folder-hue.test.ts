import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { FOLDER_HUES, folderHue, folderInitial } from '../src/renderer/src/lib/folder-hue'

describe('folder-hue (shared lib, T591 AC-3)', () => {
  it('is the rule the Automations screen uses: it never defines a second one', () => {
    const view = readFileSync('src/renderer/src/lib/automations-view.ts', 'utf8')
    expect(view).toMatch(/import \{ folderHue, type FolderHue \} from '\.\/folder-hue'/)
    expect(view).not.toMatch(/function folderHue\b/)
  })

  it('keeps the FNV-1a pin: the empty path lands on magenta', () => {
    expect(folderHue('')).toBe('magenta')
  })

  it('is stable per path and always inside the six-slot pool', () => {
    for (const p of ['/a/b', '/home/x/harnu', '~/Workspace/org/www']) {
      expect(folderHue(p)).toBe(folderHue(p))
      expect(FOLDER_HUES).toContain(folderHue(p))
    }
  })

  it('uses the first character, uppercased, for the avatar', () => {
    expect(folderInitial('harnu')).toBe('H')
    expect(folderInitial('  org/www')).toBe('O')
    expect(folderInitial('')).toBe('·')
  })
})
