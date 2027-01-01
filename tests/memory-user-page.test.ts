/**
 * Memory chapter 6, first-use spec S-6 (AC-20): the user page opens with a first read that fits one
 * screen, and every link into it from the user guide lands somewhere.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = join(__dirname, '..', 'docs', 'user')
const PAGE = readFileSync(join(DIR, 'project-memory.md'), 'utf8')

/** The anchor GitHub gives a heading. */
const slug = (heading: string): string =>
  heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\- ]+/gu, '')
    .replace(/ /g, '-')

/** Outside fenced blocks, where a `#` line is not a heading. */
const prose = PAGE.replace(/^```[\s\S]*?^```$/gm, '')

const anchors = new Set([
  ...[...prose.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1])),
  ...[...prose.matchAll(/<a id="([^"]+)"><\/a>/g)].map((m) => m[1])
])

/** The "Start here" section, from its heading to the next section or the anchor before it. */
function firstRead(): string[] {
  const lines = prose.split('\n')
  const start = lines.findIndex((l) => l.startsWith('## '))
  const end = lines.findIndex((l, i) => i > start && /^(## |<a id=)/.test(l))
  const section = lines.slice(start, end)
  while (section.at(-1) === '') section.pop()
  return section
}

describe('docs/user/project-memory.md', () => {
  it('the page starts with a short first read', () => {
    const section = firstRead()
    expect(section[0]).toBe('## Start here')
    expect(section.length).toBeLessThanOrEqual(40)
    // What it names is on the screen: the labels come from the app's own strings.
    const en = readFileSync(
      join(__dirname, '..', 'src', 'renderer', 'src', 'i18n', 'en.json'),
      'utf8'
    )
    const named = [...section.join('\n').matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1])
    for (const label of [
      'Project memory',
      'Import older sessions',
      'Import',
      'Turn on…',
      'review',
      'Restore previous',
      'Stop writing session summaries'
    ]) {
      expect(
        named.some((n) => n.includes(label)),
        `the first read names ${label}`
      ).toBe(true)
      expect(en, `${label} is a string of the app`).toContain(label)
    }

    const broken: string[] = []
    for (const file of readdirSync(DIR).filter((f) => f.endsWith('.md'))) {
      const text = readFileSync(join(DIR, file), 'utf8')
      const links = [...text.matchAll(/\]\(project-memory\.md#([^)]+)\)/g)]
      if (file === 'project-memory.md') links.push(...text.matchAll(/\]\(#([^)]+)\)/g))
      for (const [, anchor] of links) if (!anchors.has(anchor)) broken.push(`${file}#${anchor}`)
    }
    expect(broken).toEqual([])
  })
})
