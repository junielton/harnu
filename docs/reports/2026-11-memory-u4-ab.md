# Memory search A/B: chapter 5, the link graph and the global layer (2026-12)

Spec: [`docs/specs/2026-11-04-memory-u4-graph-global/spec.md`](../specs/2026-11-04-memory-u4-graph-global/spec.md) (slice S-5, AC-39 and AC-40, D-12). Protocol: [`docs/specs/2026-11-04-memory-benchmark/spec.md`](../specs/2026-11-04-memory-benchmark/spec.md), "A/B protocol".

**The answer.** The search got much better and the links have nothing to do with it. On the frozen benchmark `recall_hit_at_5` went from 0.7826 to 0.9783, and it is the same 0.9783 with links switched off, so the +0.10 that AC-39 asks of the links is **unmet**. Of the 9 questions gained, 8 came with matching words instead of the query as one string: the ranked search, before that change, had reached 0.8043, one question more than the baseline. The search finds what is asked in the entry's words and misses most of what is asked in others: of 40 holdout entries it answers 30 from their original whole questions and 7 from new ones reworded to avoid the entry's own words. A search takes more than twice as long, about 0.5 to 0.66 s instead of 0.23 s. The global layer stays within AC-40's two size limits in every run at `4600ef9e8`: it adds at most 600 characters to the boot handoff and at most 1,010 bytes to the page-less `memory_read` (limit 1,024).

## What was run

- **Corpus:** this repository's memory, one temporary copy per measurement, deleted afterwards. Measured 2026-12-24. The benchmark's copy holds 3,593 Markdown files (47.8 MB, `index.md` 212,327 bytes); its transcript window is 2026-11-24 to 2026-12-23.
- **Head:** `7a342df7b` for the benchmark, `c6cafeea8` for the holdout. The search code is the same in both.
- **Later commits:** `git diff --stat 7a342df7b 4600ef9e8` lists the global layer (`memory-global-core.ts`, `memory-global-store.ts`, `memory-global-words.ts`), its two tabs, their IPC and their strings, the line that joins its block in `handoff-injection.ts`, the global list in `memory-core.ts`, tests and docs. It also lists `memory-duplicate.ts`, the shared helper that compares pages and strips hidden characters, and `memory-runner/proposals.ts`, where the memory runner accepts a proposal. `memory-rank-core.ts` and `memory-store.ts` did not change, the changes to `memory-core.ts` are in `summarizeGlobalPages` and its limits only, and none of those three imports the helper, so no search code changed and the benchmark and holdout numbers stand.
- **Size runs** (the global layer, below): `4600ef9e8` against `bb208d350`.
- **Run again by a second session** at `7c30b46cb`, on a copy of 3,597 files (`index.md` 212,543 bytes): the benchmark, the holdout, the size runs and the index timing, with every recall figure the same (`memory_read_default_bytes` 7,857 at head, the memory having grown). It did not run the stemming trials.

## The spec's benchmark

```
node scripts/memory-bench.mjs --repo <repo> --memory <copy> --since 2026-11-24 --until 2026-12-23 \
  --questions tests/fixtures/memory-bench/questions.harnu.json --json [--no-graph]
```

46 frozen questions. "Before" is the last commit before chapter 5.

| Metric                      | main `dc158dbdc` | before `bb208d350` | head `7a342df7b` | head, `--no-graph` |
| --------------------------- | ---------------- | ------------------ | ---------------- | ------------------ |
| `recall_hit_at_5`           | 0.7826           | 0.7826             | 0.9783           | 0.9783             |
| `recall_hit_at_5_strict`    | 0.7826           | 0.7826             | 0.9565           | 0.9565             |
| `recall_hit_at_5_verbatim`  | 0                | 0                  | 0.9783           | 0.9783             |
| `memory_read_default_bytes` | 375,443          | 7,847              | 7,847            | 7,847              |
| `capture_coverage`          | 0.8841           | 0.8841             | 0.8841           | 0.8841             |
| `decision_yield`            | 2.5172           | 2.5172             | 2.5172           | 2.5172             |
| `orphan_loss`               | 0.0714           | 0.0714             | 0.0714           | 0.0714             |
| `boot_handoff_chars`        | not captured     | not captured       | not captured     | not captured       |

- Every other metric the tool prints is equal in all four runs. Capture, yield and loss measure the period, not the code: the four runs read the same transcripts and memory.
- The benchmark at `dc158dbdc` and `bb208d350` carries its own copy of the plain search. At head it calls the app's `queryMemory`.
- It reads the repository's pages only, so the `global` field of `memory_read` (32 bytes with an empty global root) is not in the 7,847.
- The whole run took 19 s before and 56 s after.

## The holdout

The frozen queries were chosen when the spec was written, each one a span of its question, and they favour the old search: it is right on 36 of the 46 in the benchmark and on 0 of the 40 below. The holdout is 40 entries drawn at random (20 decisions, 14 cards, 6 digests), none of them a gold of the frozen set. Its questions were written by a session that had not seen the search. One rule was rejected on it: light stemming was tried and left out on 172 asks, 80 of them the holdout's. No rule was added because of it. Each has a `query` of 2 to 5 words and a `question`, a whole sentence. **Right** means a returned line inside the gold decision entry, or the gold page in the first five.

| Search (40 questions each) | Right, query | Right, question | Page in first five, query | Page in first five, question | Median ms  |
| -------------------------- | ------------ | --------------- | ------------------------- | ---------------------------- | ---------- |
| Old, `d4fb66710`           | 0            | 0               | 0                         | 0                            | 216 to 246 |
| New, without links         | 34           | 30              | 35                        | 32                           | 496 to 649 |
| New, with links            | 34           | 30              | 35                        | 32                           | 505 to 661 |

**The holdout is kinder than it reads.** Its queries use the words of their entries: 142 of the 148 query words stand in the gold entry, and 34 of the 40 queries have all of their words there. That 34 counts queries by their words, not right answers, although the first table's `query` column also reads 34. That column is the score of someone who knows the entry's words.

"Page in first five" counts the whole `decisions.md` as the page for the 20 decision entries.

The old search needs the query to stand in the text word for word: 38 of the 40 queries returned nothing. Retrying the old search with single words was not measured.

```
node run5.mjs <checkout with node_modules> <checkout to measure> <tag> <plain|nolinks|links> <scratch>
```

`run5.mjs` calls `queryMemory` of the measured checkout on the copy in `<scratch>` and prints counts only. It is not in the repository, and neither are its questions, which are written from the memory. The new runs use the short index chapter 3 writes (5,407 bytes); with the 212 KB index the frozen numbers differ by at most one.

The same script also asks the frozen set, and reads 3 lower than the benchmark there, the same with and without links:

| Frozen set, this script (46 questions) | Right, query | Right, question | Page in first five, query | Page in first five, question |
| -------------------------------------- | ------------ | --------------- | ------------------------- | ---------------------------- |
| Old                                    | 33           | 0               | 33                        | 0                            |
| New, with or without links             | 41           | 42              | 42                        | 42                           |

The reason is the script, not the search. It takes a gold given as a decision entry id (`e-…`) for a page name, and 3 frozen questions have no other gold, so it can never score them. The counts line up with the benchmark's once those 3 are added (old `query` 36 is its 0.7826, new `query` 44 its strict 0.9565, new `question` 45 its verbatim 0.9783), but the script was not fixed and run again. The holdout has no gold of that form (0 of 40, checked), so its counts stand.

**The same 40 entries, reworded.** Another session wrote 40 new questions for them, each with the same answer, reworded to avoid the entry's own words and keeping no tool or file name, all written before any run. It asked them on the search code of `24e793e91`, on a copy of 3,593 Markdown files. The second session above did not run them. The result was the same with links on and off.

| New search, 40 whole questions | Right | Page in first five | Right, 20 decisions | Right, 20 cards and digests |
| ------------------------------ | ----- | ------------------ | ------------------- | --------------------------- |
| Original questions             | 30    | 32                 | 17                  | 13                          |
| Reworded                       | 7     | 19                 | 6                   | 1                           |

## Links (AC-39): unmet

- **Half one, +0.10 over `--no-graph`: unmet.** 0.9783 against 0.9783.
- **Half two, at least the pre-chapter baseline: met.** 0.9783 against 0.7826.
- **Why links add nothing here.** Without them the benchmark already finds 45 of 46, so one answer was left to win and +0.10 needed five. On the holdout there was room, with 6 queries and 10 questions still wrong, and links won none of them: over 172 asks (frozen and holdout, both forms) 0 answers won and 0 lost, with linked pages taking 10 of the 860 places in the first five.

Of the 16 holdout misses (6 `query`, 10 `question`), 14 have at least one asked word that is nowhere in the gold entry, and cards and digests are 10 of the 16.

**At the merge of the ranked search (D-12).** `cf0a76b26`, ranked results with one hop of links, before the search by words: same command, window and questions, on a fresh copy of the memory (`index.md` 212,443 bytes). `recall_hit_at_5` 0.8043, strict 0.8043, verbatim 0, the same with `--no-graph`; `memory_read_default_bytes` 7,852. So ranking alone won one question of 46 over the 0.7826 baseline, and the search by words (up to `b0da2ec69`) won the other 8. A second session ran `b83903f7d`, before the search by words, and got 0.8043 too.

## Size cost of the global layer (AC-40)

**Met.** Against the pre-chapter run no benchmark metric is worse. The two sizes the global layer adds to were measured on an invented repository with a fake `HOME`, through the app's own `memory_read` handler and `SessionStart` answerer, with five accepted global pages against an empty global root. Differences are against `bb208d350`.

| Run                                           | `boot_handoff_chars` | Difference (limit 600) | `memory_read` bytes | Difference (limit 1,024) |
| --------------------------------------------- | -------------------- | ---------------------- | ------------------- | ------------------------ |
| Before the chapter                            | 319                  |                        | 499                 |                          |
| Head, empty global root                       | 319                  | +0                     | 531                 | +32                      |
| Five pages, ordinary titles                   | 913                  | +594                   | 1,266               | +767                     |
| Five pages, 120-character titles              | 850                  | +531                   | 1,509               | +1,010                   |
| Five pages, 120 characters, half of them wide | 847                  | +528                   | 1,505               | +1,006                   |
| Five pages, block filled to its limit         | 919                  | +600                   | 1,272               | +773                     |

- **What long titles cost:** with five 120-character titles the start block names 3 of the 5 pages. `memory_read` lists all five.
- **First measurement, at `db318cca8`:** +1,235 bytes with 120-character titles and +602 characters with a filled block; a second session later ran the wide titles there and got +1,830 bytes. `c7015651c` made the list shorten its titles together and the block count the blank line in front of it, which left `memory_read` 11 bytes over (+1,035: the list at its 1,024, 10 for the `global` key and 1 for a digit of the answer's own size field). `24e793e91` lowered the cap to leave room for it.
- Measured from the run with an empty global root instead (AC-40 also words it that way), the largest growth of `memory_read` is +978.
- The benchmark protocol's own tolerance on `memory_read` (2 %) is tighter than AC-40's allowance: 767 bytes on this repository's 7,847 is 9.8 %, which the protocol alone would count as a regression.

The script, run from this checkout with `bb208d350` extracted beside it:

```
git archive bb208d350 src resources package.json | tar -x -C <before>
env -i PATH="$PATH" HOME=<work>/home/base node measure.cjs . <before> <work>
```

```js
// node measure.cjs <head checkout> <bb208d350 sources> <empty work dir>
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const [head, before, work] = process.argv.slice(2).map((p) => path.resolve(p))
const esbuild = require(path.join(head, 'node_modules/esbuild'))
process.env.USERDATA = path.join(work, 'userdata')

// Electron and the native modules are never run here, so plain Node can load the app's modules.
const stub = {
  name: 'stub',
  setup(b) {
    const filter = /^electron$|^node-pty$|^fsevents$|\?raw$/
    b.onResolve({ filter }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({
      contents: a.path.endsWith('?raw')
        ? 'module.exports = ""'
        : 'module.exports = { app: { getPath: () => process.env.USERDATA } }'
    }))
  }
}
async function load(root, name, files) {
  const outfile = path.join(work, `${name}.cjs`)
  await esbuild.build({
    stdin: {
      contents: files.map((f) => `export * from './src/main/${f}'`).join('\n'),
      resolveDir: root
    },
    ...{ bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'error' },
    define: { 'import.meta.env': '{}' },
    nodePaths: [path.join(head, 'node_modules')],
    plugins: [stub]
  })
  return require(outfile)
}
const git = (dir) => {
  fs.mkdirSync(path.join(dir, '.harnu', 'memory', 'pages'), { recursive: true })
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'])
  return path.join(dir, '.harnu', 'memory')
}
const home = (name) => (process.env.HOME = path.join(work, 'home', name))

const TITLES = [
  'Retry a failed upload once before reporting it',
  'Close the file handle before renaming the file',
  'Read the clock once and pass the value along',
  'A timeout is not proof that the write failed',
  'Check the exit code before parsing the output'
]
const TAIL =
  ' and keep the same order in every place that reads it so a later change stays easy to follow for the next reader'
const cut = (lengths) => TITLES.map((t, i) => (t + TAIL).slice(0, lengths[i]))

async function main() {
  home('base')
  const files = ['mcp/tool-handlers', 'handoff-injection']
  const extra = ['mcp/memory-global-store', 'mcp/memory-global-core', 'mcp/memory-pages-core']
  extra.push('mcp/memory-core')
  const now = await load(head, 'head', [...files, ...extra])
  const old = await load(before, 'before', files)

  const repo = path.join(work, 'sample-repo') // every run reads this one
  const memory = git(repo)
  fs.writeFileSync(path.join(memory, 'hot.md'), '# Where we left off\n\nThe upload screen works.\n')
  fs.writeFileSync(
    path.join(memory, 'decisions.md'),
    '# Decisions\n\n## 2026-01-05 · Uploads resume\n\nA broken upload starts where it stopped.\n'
  )

  // Five accepted global pages under the current HOME, through the app's promote and accept.
  async function accept(name, kind, titles) {
    home(name)
    const checkout = path.join(work, 'sources', name, 'sample-source')
    const memoryDir = git(checkout)
    const root = now.globalRoot()
    const at = new Date('2026-01-06')
    for (const [i, title] of titles.entries()) {
      const id = `e-0000000${i}`
      const fields = { id, kind, title, valid_from: '2026-01-05', author: 'agent', evidence: [] }
      fs.writeFileSync(
        path.join(memoryDir, 'pages', `${kind}-p${i}.md`),
        now.renderTypedPage(fields, 'Do the safe thing first, then report it.\n')
      )
      const page = `pages/${kind}-p${i}`
      const input = { checkout, memoryDir, page, proposedBy: 'agent', now: at }
      const filed = await now.proposeGlobalPage(root, input)
      const done = filed.ok && (await now.acceptProposal(root, filed.proposalId, { now: at }))
      if (!done || !done.ok) throw new Error(JSON.stringify(done || filed))
    }
  }

  async function measure(label, app) {
    const tool = app.WIRED_TOOLS.find((t) => t.op === 'memory_read')
    const read = (await tool.handler({ folder: repo }, { denyFolders: [] })).content[0].text
    const start = { source: 'startup', cwd: repo, session_id: '0', transcript_path: '' }
    const { context } = await app.createSessionStartInjection()(start)
    const bytes = Buffer.byteLength(read)
    console.log(label, '| boot', [...context].length, '| memory_read', bytes)
  }

  home('empty')
  await measure('before the chapter', old)
  await measure('head, empty global root', now)
  await accept('ordinary', 'rule', TITLES)
  await measure('ordinary titles', now)
  await accept('longest', 'gotcha', cut([120, 120, 120, 120, 120]))
  await measure('120-character titles', now)

  // 120 characters, half of them three bytes long, ahead of words that give a full-length page id.
  const wide = TITLES.map((t) => `${'漢字の教訓'.repeat(12)} ${t}${TAIL}`.slice(0, 120))
  await accept('wide', 'gotcha', wide)
  await measure('120 wide characters', now)

  // Title lengths for which the boot block and its joiner come to exactly the 600-character limit.
  const size = (titles) =>
    now.buildGlobalHandoffBlock(
      titles.map((title) => ({ page: `global/rules/${now.globalSlug(title)}`, title }))
    ).length
  let fill
  for (let a = 44; a <= 75 && !fill; a++)
    for (let b = 44; b <= 75 && !fill; b++)
      if (size(cut([a, a, a, b, b])) === 598) fill = cut([a, a, a, b, b])
  await accept('full', 'rule', fill)
  await measure('block filled to its limit', now)

  process.exit(0)
}
main().catch((err) => {
  console.error(err)
  process.exit(1)
})
```

## The link index

`rebuildLinkIndex` on a copy of this repository's memory at `7c30b46cb`, timed by the second session: 153, 122, 127, 123 and 126 ms (five runs). 3,569 pages in the index, `links.json` 1,296,130 bytes. The second session's own script timed it and is not in the repository. It bundles `src/main/mcp/memory-store.ts` with esbuild, with the stubs of `scripts/memory-bench.mjs`, and then, five times on the benchmark's copy, removes `<copy>/.index` and takes `performance.now()` around `rebuildLinkIndex(<copy>, Date.now())`.

## What was tried and dropped

**Light stemming**, tried by rewriting the words of the copy and of the queries. Plurals only: 0 answers won, 5 lost of 172. Plurals, `-ing`, `-ed` and `-e`: 5 won, 5 lost. Not worth adding. These numbers are the leader's: no second session ran them.

## What was not measured

- Whether a session answers better with this: the live eval of the benchmark spec was not run.
- The protocol's flow metrics, which need a window of use after the build is installed.
- Questions in Portuguese.
- Any other repository.
