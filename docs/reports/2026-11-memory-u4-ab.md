# Memory search A/B: chapter 5, the link graph and the global layer (2026-12)

Spec: [`docs/specs/2026-11-04-memory-u4-graph-global/spec.md`](../specs/2026-11-04-memory-u4-graph-global/spec.md) (slice S-5, AC-39 and AC-40, D-12). Protocol: [`docs/specs/2026-11-04-memory-benchmark/spec.md`](../specs/2026-11-04-memory-benchmark/spec.md), "A/B protocol".

**The answer.** The search got much better and the links have nothing to do with it. On the frozen benchmark `recall_hit_at_5` went from 0.7826 to 0.9783, and it is the same 0.9783 with links switched off, so the +0.10 that AC-39 asks of the links is **unmet**. Almost all of the gain comes from matching words instead of the query as one string: the ranked search, before that change, had reached 0.8043, one question more than the baseline. A search takes more than twice as long, about 0.5 to 0.66 s instead of 0.23 s. The global layer stays within AC-40's size limits with titles of ordinary length, but **not in the worst cases**: with 120-character titles the page-less `memory_read` grows by 1,235 bytes (limit 1,024), and with a boot block filled to its cap the handoff grows by 602 characters (limit 600).

## What was run

- **Corpus:** this repository's memory, one temporary copy per measurement, deleted afterwards. Measured 2026-12-24. The benchmark's copy holds 3,593 Markdown files (47.8 MB, `index.md` 212,327 bytes); its transcript window is 2026-11-24 to 2026-12-23.
- **Head:** `7a342df7b` for the benchmark, `c6cafeea8` for the holdout. The search code is the same in both.
- **Later commits:** up to `db318cca8` (the base of this report), `git diff --stat 7a342df7b db318cca8` lists the global layer's privacy check (`memory-global-core.ts`, `memory-global-store.ts`, `memory-global-words.ts`), its test and one user doc. No search file changed.
- **Size runs** (the global layer, below): `db318cca8` against `bb208d350`.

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

The frozen queries were chosen when the spec was written, each one a span of its question, and they favour the old search. The holdout is 40 entries drawn at random (20 decisions, 14 cards, 6 digests), none of them a gold of the frozen set. Its questions were written by a session that had not seen the search, and they were not used to choose any rule. Each has a `query` of 2 to 5 words and a `question`, a whole sentence. **Right** means a returned line inside the gold decision entry, or the gold page in the first five.

| Search (40 questions each) | Right, query | Right, question | Page in first five, query | Page in first five, question | Median ms  |
| -------------------------- | ------------ | --------------- | ------------------------- | ---------------------------- | ---------- |
| Old, `d4fb66710`           | 0            | 0               | 0                         | 0                            | 216 to 246 |
| New, without links         | 34           | 30              | 35                        | 32                           | 496 to 649 |
| New, with links            | 34           | 30              | 35                        | 32                           | 505 to 661 |

The old search needs the query to stand in the text word for word: 38 of the 40 queries returned nothing. An agent that retries with single words would do better than 0.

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

## Links (AC-39): unmet

- **Half one, +0.10 over `--no-graph`: unmet.** 0.9783 against 0.9783.
- **Half two, at least the pre-chapter baseline: met.** 0.9783 against 0.7826.
- **Why links add nothing here.** Without them the benchmark already finds 45 of 46, so one answer was left to win and +0.10 needed five. On the holdout there was room, with 6 queries and 10 questions still wrong, and links won none of them: over 172 asks (frozen and holdout, both forms) 0 answers won and 0 lost, with linked pages taking 10 of the 860 places in the first five.

The misses that remain are mostly cards and digests with near twins on the same subject, not missing words.

**At the merge of the ranked search (D-12).** `cf0a76b26`, ranked results with one hop of links, before the search by words: same command, window and questions, on a fresh copy of the memory (`index.md` 212,443 bytes). `recall_hit_at_5` 0.8043, strict 0.8043, verbatim 0, the same with `--no-graph`; `memory_read_default_bytes` 7,852. So ranking alone won one question of 46 over the 0.7826 baseline, and the search by words (up to `b0da2ec69`) won the rest.

## Size cost of the global layer (AC-40)

**Met with titles of ordinary length, unmet in the two worst cases.** Against the pre-chapter run no benchmark metric is worse. The two sizes the global layer adds to were measured on an invented repository with a fake `HOME`, through the app's own `memory_read` handler and `SessionStart` answerer, with five accepted global pages against an empty global root. Differences are against `bb208d350`.

| Run                              | `boot_handoff_chars` | Difference (limit 600) | `memory_read` bytes | Difference (limit 1,024) |
| -------------------------------- | -------------------- | ---------------------- | ------------------- | ------------------------ |
| Before the chapter               | 319                  |                        | 499                 |                          |
| Head, empty global root          | 319                  | +0                     | 531                 | +32                      |
| Five pages, ordinary titles      | 913                  | +594                   | 1,266               | +767                     |
| Five pages, 120-character titles | 850                  | +531                   | 1,734               | **+1,235**               |
| Five pages, block filled to 600  | 921                  | **+602**               | 1,274               | +775                     |

- **Ordinary titles: within both limits.**
- **Longest titles (120 characters, gotcha pages): `memory_read` is 211 bytes over.** It lists five titles uncut up to 120 characters, each with its page id. The boot block cuts a title at 80 characters and stops before 600, so only 3 of the 5 are named there.
- **Full block: the handoff is 2 characters over.** The block itself holds to 600; the blank line that joins it to the handoff is not counted in it. The fifth run was added to show this.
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

  // Title lengths for which the boot block comes to exactly its 600-character cap.
  const slug = (t) =>
    t
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 60)
      .replace(/-$/, '')
  const size = (titles) =>
    now.buildGlobalHandoffBlock(
      titles.map((title) => ({ page: `global/rules/${slug(title)}`, title }))
    ).length
  let fill
  for (let a = 44; a <= 75 && !fill; a++)
    for (let b = 44; b <= 75 && !fill; b++)
      if (size(cut([a, a, a, b, b])) === 600) fill = cut([a, a, a, b, b])
  await accept('full', 'rule', fill)
  await measure('block filled to 600', now)
  process.exit(0)
}
main().catch((err) => {
  console.error(err)
  process.exit(1)
})
```

## The link index

`rebuildLinkIndex` on the real memory, reads and write included: 166, 133, 119, 124 and 129 ms (five runs, warm disk, three other sessions working on the machine). 3,565 pages in the index, `links.json` 1,298,977 bytes. The script that timed it is not in the repository. It bundles `src/main/mcp/memory-store.ts` with esbuild, with the stubs of `scripts/memory-bench.mjs`, and five times removes `<copy>/.index`, calls `rebuildLinkIndex(<copy>, Date.now())` and takes `performance.now()` around the call.

## What was tried and dropped

**Light stemming**, tried by rewriting the words of the copy and of the queries. Plurals only: 0 answers won, 5 lost of 172. Plurals, `-ing`, `-ed` and `-e`: 5 won, 5 lost. Not worth adding.

## What was not measured

- Whether a session answers better with this: the live eval of the benchmark spec was not run.
- The protocol's flow metrics, which need a window of use after the build is installed.
- Questions in Portuguese.
- Any other repository.
- Titles in letters that take more than one byte, which would make `memory_read` larger still.
