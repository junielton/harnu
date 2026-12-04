import { describe, it, expect } from 'vitest'
import { shouldWrap } from '../src/renderer/src/lib/code-editor'

/** Spec D-1: prose wraps, code does not. */
describe('code editor wrap policy', () => {
  it('wraps prose files and leaves code unwrapped', () => {
    for (const p of ['/wt/doc.md', '/wt/NOTES.MD', '/wt/a.markdown', '/wt/a.mdx', '/wt/log.txt']) {
      expect(shouldWrap(p), p).toBe(true)
    }
    for (const p of [
      '/wt/main.ts',
      '/wt/App.vue',
      '/wt/data.json',
      '/wt/Makefile',
      '/wt/a.md.bak'
    ]) {
      expect(shouldWrap(p), p).toBe(false)
    }
  })
})
