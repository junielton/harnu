/**
 * An invented memory of realistic shape for the 46 benchmark questions: a long `decisions.md`,
 * cards, digests, typed pages, `hot.md` and `index.md`, with each gold place of
 * `questions.harnu.json` holding the text `invented-46.json` gives it. Same call, same bytes.
 */
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

export interface BenchQuestion {
  question: string
  query: string
  expect: string[]
}

export interface InventedSizes {
  /** Entries of `decisions.md` that answer no question. */
  entries: number
  cards: number
  digests: number
  typed: number
  /** Sentences of an entry of `decisions.md` that answers no question; 3 when not said. */
  entrySentences?: number
}

/**
 * The shape of a memory in real use: a `decisions.md` of about half a megabyte, an `index.md` of
 * about 200 KB and 1,300 cards of one vocabulary.
 */
export const INVENTED_REAL: InventedSizes = {
  entries: 700,
  cards: 1300,
  digests: 2000,
  typed: 150,
  entrySentences: 9
}

/** Small enough for a test run, large enough that every page shares words with others. */
export const INVENTED_SMALL: InventedSizes = { entries: 200, cards: 150, digests: 300, typed: 40 }

const TOPICS = (
  'session terminal folder mission card page memory canvas footer worker scheduler pane ' +
  'worktree branch merge test panel dialog button toolbar sidebar status line prompt hook ' +
  'skill agent tool server port cache index link entry decision rule digest rollup boot ' +
  'resume poll quit restore scrollbar column width icon editor browser docker volume stack ' +
  'cleanup opinion gate ledger chapter step campaign record report format name product ' +
  'language mockup language setting release build shard coverage token spawn save echo tool ' +
  'rename click pin variant component pulse popover registry retry reading line heal writer ' +
  'shelf link URL quota meter observe network secret allowlist frontmatter hook command file'
).split(' ')

const VERBS = (
  'opens closes reads writes waits keeps drops shows hides counts blocks retries starts stops ' +
  'moves copies checks refuses accepts paints loads saves merges splits sorts'
).split(' ')

/** A small linear generator: the fixture is the same on every machine. */
function random(seed: number): (n: number) => number {
  let state = seed >>> 0
  return (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 4294967296) * n)
  }
}

const day = (i: number): string =>
  new Date(Date.UTC(2026, 6, 1) + i * 86_400_000).toISOString().slice(0, 10)

const hex = (i: number): string => ((i * 2654435761) >>> 0).toString(16).padStart(8, '0')

function sentence(pick: (n: number) => number): string {
  const t = (): string => TOPICS[pick(TOPICS.length)]
  return `The ${t()} ${VERBS[pick(VERBS.length)]} the ${t()} when the ${t()} of a ${t()} changes.`
}

const paragraph = (pick: (n: number) => number, sentences: number): string =>
  Array.from({ length: sentences }, () => sentence(pick)).join(' ')

const stamp = (i: number): string => `> provenance: author=agent · at=${day(i % 170)} · branch=main`

const words = (stem: string): string => stem.replace(/^(T\d+|BUG-\d+)-/, '').replace(/-/g, ' ')

/** Page id → content. */
export function inventedPages(
  questions: readonly BenchQuestion[],
  gold: readonly string[],
  sizes: InventedSizes = INVENTED_SMALL
): Record<string, string> {
  const pick = random(46)
  const pages: Record<string, string> = {}
  const entries: string[] = []
  let entry = 0
  const addEntry = (heading: string, body: string, id = `e-${hex(++entry)}`): void => {
    entries.push(
      `## ${day(entries.length % 170)} · ${heading}\n\n${body}\n\n> entry: ${id} · valid_from=${day(1)}\n${stamp(entries.length)}\n`
    )
  }

  // A gold place holds its question's text; a card named beside an entry says it too.
  const goldEntries: [string, string, string | undefined][] = []
  const ids = new Set<string>()
  questions.forEach((q, i) => {
    const text = gold[i]
    for (const id of q.expect) {
      if (id.startsWith('decisions#')) {
        goldEntries.push([id.slice('decisions#'.length), text, undefined])
      } else if (/^e-[0-9a-f]{8}$/.test(id)) {
        if (!ids.has(id)) goldEntries.push([`Choice ${i + 1}`, text, id])
        ids.add(id)
      } else if (id.startsWith('roadmap/')) {
        const stem = id.slice('roadmap/'.length)
        const card = stem
          .split('-')
          .slice(0, stem.startsWith('BUG') ? 2 : 1)
          .join('-')
        pages[id] =
          `---\nid: ${card}\ntitle: ${words(stem)}\nstatus: done\n---\n\n## Summary\n\n${text}\n\n## Notes\n\n${paragraph(pick, 3)}\n`
      } else if (id === 'hot') {
        pages.hot = `# Hot — where we left off\n\n${text}\n\n${paragraph(pick, 4)}\n`
      }
    }
  })
  const spread = Math.max(1, Math.floor(sizes.entries / Math.max(1, goldEntries.length)))
  let placedGold = 0
  for (let i = 0; i < sizes.entries; i++) {
    addEntry(
      `${words(TOPICS[pick(TOPICS.length)])} ${TOPICS[pick(TOPICS.length)]}`,
      paragraph(pick, sizes.entrySentences ?? 3)
    )
    if (i % spread === 0 && placedGold < goldEntries.length) {
      const [heading, body, id] = goldEntries[placedGold++]
      addEntry(heading, body, id)
    }
  }
  for (const [heading, body, id] of goldEntries.slice(placedGold)) addEntry(heading, body, id)
  pages.decisions = `# Decisions (append-only)\n\n${entries.join('\n')}`

  for (let i = 0; i < sizes.cards; i++) {
    const a = TOPICS[pick(TOPICS.length)]
    const b = TOPICS[pick(TOPICS.length)]
    pages[`roadmap/T${100 + i}-${a}-${b}`] =
      `---\nid: T${100 + i}\ntitle: ${a} ${b}\nstatus: backlog\n---\n\n## Summary\n\n${paragraph(pick, 4)}\n`
  }
  for (let i = 0; i < sizes.digests; i++) {
    const lines = Array.from({ length: 4 + pick(12) }, () => `- ${sentence(pick)}`).join('\n')
    pages[`sessions/${day(i % 170)}-${hex(i + 1000)}`] = `# Session ${day(i % 170)}\n\n${lines}\n`
  }
  for (let i = 0; i < sizes.typed; i++) {
    const kind = ['decision', 'gotcha', 'rule', 'concept'][i % 4]
    const a = TOPICS[pick(TOPICS.length)]
    const b = TOPICS[pick(TOPICS.length)]
    pages[`pages/${kind}-${a}-${b}-${i}`] =
      `---\nid: e-${hex(i + 5000)}\nkind: ${kind}\ntitle: The ${a} and the ${b}\nvalid_from: ${day(i)}\nauthor: agent\n---\n\n# The ${a} and the ${b}\n\n${paragraph(pick, 3)}\n\n${stamp(i)}\n`
  }
  pages.hot ??= '# Hot\n'
  pages.index = `# Index\n\n${Object.keys(pages)
    .sort()
    .map((id) => `- [[${id}]] ${words(id.slice(id.lastIndexOf('/') + 1))}`)
    .join('\n')}\n`
  return pages
}

export async function writeInventedMemory(
  memoryDir: string,
  pages: Record<string, string>
): Promise<void> {
  for (const [page, content] of Object.entries(pages)) {
    const file = path.join(memoryDir, `${page}.md`)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
  }
}
