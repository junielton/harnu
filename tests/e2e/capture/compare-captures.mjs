// Tabs shell S-12 (AC-46): compare two folders of captures made by `floating-groups.capture.spec.ts`, pixel for pixel.
// Usage: node tests/e2e/capture/compare-captures.mjs <base-dir> <head-dir> [only-substring]
// Prints one line per PNG present in both folders (`same` or the count of differing pixels) and writes
// `<head-dir>/diff/<name>` with the differing pixels in red. Exits 1 when any image differs.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { PNG } = require('playwright-core/lib/utilsBundle')

const [base, head, only = ''] = process.argv.slice(2)
if (!base || !head) {
  console.error('usage: compare-captures.mjs <base-dir> <head-dir> [only-substring]')
  process.exit(2)
}
const names = readdirSync(base).filter(
  (n) => n.endsWith('.png') && n.includes(only) && readdirSync(head).includes(n)
)
let failed = 0
mkdirSync(join(head, 'diff'), { recursive: true })
for (const name of names.sort()) {
  const a = PNG.sync.read(readFileSync(join(base, name)))
  const b = PNG.sync.read(readFileSync(join(head, name)))
  if (a.width !== b.width || a.height !== b.height) {
    console.log(`${name}: size ${a.width}x${a.height} vs ${b.width}x${b.height}`)
    failed++
    continue
  }
  const out = new PNG({ width: a.width, height: a.height })
  let diff = 0
  for (let i = 0; i < a.data.length; i += 4) {
    const same =
      a.data[i] === b.data[i] &&
      a.data[i + 1] === b.data[i + 1] &&
      a.data[i + 2] === b.data[i + 2] &&
      a.data[i + 3] === b.data[i + 3]
    if (!same) diff++
    out.data[i] = same ? Math.round(a.data[i] / 3) : 255
    out.data[i + 1] = same ? Math.round(a.data[i + 1] / 3) : 0
    out.data[i + 2] = same ? Math.round(a.data[i + 2] / 3) : 0
    out.data[i + 3] = 255
  }
  if (diff) {
    failed++
    writeFileSync(join(head, 'diff', name), PNG.sync.write(out))
  }
  console.log(`${name}: ${diff ? `${diff} pixels differ` : 'same'}`)
}
console.log(`${names.length} compared, ${failed} differ`)
process.exit(failed ? 1 : 0)
