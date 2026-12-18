/**
 * Plain output by the megabyte, to push a stream past a buffer (spec 2026-12-09 typing path, S-5a):
 * numbered lines, some coloured, some long enough to wrap, some with wide characters.
 *
 * Run it in a terminal (`node tests/fixtures/pad-output.mjs`), or import `output` for the bytes.
 */
import { fileURLToPath } from 'node:url'

const ESC = '\x1b'

/** At least `bytes` of lines, and no more than one line over. */
export function output({ bytes = 1.5 * 1024 * 1024 } = {}) {
  const lines = []
  let size = 0
  for (let i = 0; size < bytes; i++) {
    const colour = i % 7 === 0 ? `${ESC}[3${1 + (i % 6)}m` : ''
    const wide = i % 11 === 0 ? ' 漢字かな' : ''
    const width = i % 13 === 0 ? 180 : 60
    const line = `\r\n${colour}pad ${i}${wide} ${'abcdefghij'.repeat(width / 10)}${ESC}[0m`
    lines.push(line)
    size += Buffer.byteLength(line)
  }
  return lines.join('')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(output())
