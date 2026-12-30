// A .mjs script, like those under scripts/, so it cannot carry TypeScript return types.
/* eslint-disable @typescript-eslint/explicit-function-return-type */
// The runner's own main(), with the adapter's search() also counted way by way: a result file keeps,
// for each subset of the second track, only the better of the joined call and the merged calls.
// Counts only, written beside the result as `<out>-ways.json`: per `right.*` subset, how many questions
// each way answers, how many either does, and how many searches brought a quote. From the
// repository root:
//
//   nice -n 19 taskset -c 0,1 node docs/reports/memory-parity/baseline/ways.mjs --tool ... --out ...

import { writeFileSync } from 'node:fs'
import * as path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const script = (name) => import(pathToFileURL(path.resolve('scripts', `${name}.mjs`)).href)
const argv = process.argv.slice(2)
const out = argv[argv.indexOf('--out') + 1]
if (!argv.includes('--out') || !out || !argv.includes('--set')) {
  throw new Error('--set and --out are required: the counts go beside the result')
}

const { loadSet, holds } = await script('memory-bench-corpus')

const seen = new Map()
const keyOf = (text, also) => JSON.stringify([text, also ?? null])
const load = async (tool) => {
  const adapter = await script(`memory-bench-${tool.replaceAll('-', '')}`)
  const create = async (context) => {
    const made = await adapter.create(context)
    const search = made.search.bind(made)
    made.search = async (text, also) => {
      const answer = await search(text, also)
      seen.set(keyOf(text, also), answer)
      return answer
    }
    return made
  }
  return { ...adapter, create }
}

const { main } = await script('memory-bench-parity')
await main(argv, { load })

// The same rule as memory-bench-score.mjs: one of the first five units, or quotes, holds it all.
const found = (way, tokens) =>
  [way.units, way.quotes].some((list) =>
    list.slice(0, 5).some((t) => tokens.every((token) => holds(t, token)))
  )

const setName = argv[argv.indexOf('--set') + 1]
const set = await loadSet(path.resolve('tests/fixtures/memory-bench/parity', setName))
const also = new Map(set.phrasings.map((p) => [p.question, p.also]))
const pages = new Set(set.pages.map((p) => p.id))
const plain = set.questions.filter(
  (q) => q.ask === 'search' && q.expect !== 'absent' && (q.tags ?? []).every((t) => t === 'cross')
)
// The runner's own subsets: `right.reworded.*` counts page and session questions together.
const ofPage = (form) => (q) => pages.has(q.gold) && q.form === form
const ofSession = (form) => (q) => !pages.has(q.gold) && q.form === form
const rewordedIn = (lang) => (q) => q.form === 'reworded' && q.lang === lang
const subsets = {
  'right.pages.plain': ofPage('plain'),
  'right.pages.reworded': ofPage('reworded'),
  'right.sessions.plain': ofSession('plain'),
  'right.sessions.reworded': ofSession('reworded'),
  'right.reworded.en': rewordedIn('en'),
  'right.reworded.pt': rewordedIn('pt')
}
const counts = {}
for (const [key, counted] of Object.entries(subsets)) {
  const mine = plain.filter(counted)
  const c = { of: mine.length, asWritten: 0, joined: 0, merged: 0, either: 0, both: 0 }
  for (const q of mine) {
    const first = seen.get(keyOf(q.text))
    const second = seen.get(keyOf(q.text, also.get(q.id) ?? []))
    if (!first || !second) throw new Error(`no search was seen for one question of ${key}`)
    const joined = found(second, q.answer)
    const merged = found(second.others[0], q.answer)
    c.asWritten += found(first, q.answer)
    c.joined += joined
    c.merged += merged
    c.either += joined || merged
    c.both += joined && merged
  }
  counts[key] = c
}
const answers = [...seen.entries()]
const asked = answers.filter(([key]) => JSON.parse(key)[1] === null).map(([, a]) => a)
const agents = answers.filter(([key]) => JSON.parse(key)[1] !== null).map(([, a]) => a)
const quoted = (list) => list.filter((a) => a.quotes.length > 0).length
counts.searchesWithAQuote = {
  asWritten: `${quoted(asked)}/${asked.length}`,
  joined: `${quoted(agents)}/${agents.length}`,
  merged: `${quoted(agents.map((a) => a.others[0]))}/${agents.length}`
}
const file = out.replace(/\.json$/, '-ways.json')
writeFileSync(file, `${JSON.stringify(counts, null, 2)}\n`)
process.stdout.write(`${JSON.stringify(counts)}\n`)
