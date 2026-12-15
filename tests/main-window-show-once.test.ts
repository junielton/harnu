import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// BUG-3: `ready-to-show` is emitted again after boot while browser panes load pages. A listener
// attached with `on` called `show()` each time, and on macOS `show()` activates the app, taking the
// keyboard from whatever app the operator was typing in. The window must be shown only at boot.
describe('main window show on ready-to-show (BUG-3)', () => {
  const src = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')

  it('shows the window only once, on the first ready-to-show', () => {
    expect(src).toMatch(/mainWindow\.once\(\s*'ready-to-show'/)
    expect(src).not.toMatch(/mainWindow\.on\(\s*'ready-to-show'/)
  })
})
