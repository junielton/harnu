// Writes `phrasings.jsonl` for the memory parity benchmark (spec
// docs/specs/2026-12-29-memory-parity-proof/spec.md, S-2): five other ways to search each question.
// Run once per set, and commit the file: no benchmark run calls a model.
//
//   node scripts/memory-bench-phrasings.mjs <set or overlay folder> [--force]
//
// A call gives the model one question's text and nothing else: it runs `claude` from an empty
// temporary folder, with no tools, no settings, no hooks, no MCP server and no saved transcript,
// under the login the machine already has. A rerun asks only about the questions still missing and
// those whose text changed since their line was written (read from git: outside a repository, delete
// the line yourself). A line is replaced when its new answer arrives, and none is removed.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const MODEL = 'claude-haiku-5-5'
const AT_ONCE = 4
const TRIES = 3
const TIMEOUT_MS = 120_000

const INSTRUCTIONS = [
  'You turn one question into search queries for a search over a software team’s notes.',
  'The user message is the question. Do not answer it.',
  'Give five queries. Each one is a different way to search for the note that would answer it:',
  'other words, keywords, likely technical terms.',
  'Write at least two of the five in English and at least two in Portuguese.'
].join(' ')

/** The reply's shape, enforced by the command: without it the model often sends seven strings. */
const SCHEMA = {
  type: 'object',
  properties: { also: { type: 'array', items: { type: 'string' }, minItems: 5, maxItems: 5 } },
  required: ['also'],
  additionalProperties: false
}

const ARGS = [
  '--print',
  ...['--model', MODEL],
  ...['--system-prompt', INSTRUCTIONS],
  ...['--tools', ''],
  ...['--setting-sources', ''],
  '--safe-mode',
  '--strict-mcp-config',
  '--disable-slash-commands',
  '--no-session-persistence',
  ...['--output-format', 'json'],
  ...['--json-schema', JSON.stringify(SCHEMA)]
]

/** The environment without what the calling session or the app around it added. */
function cleanEnv() {
  const login = /^CLAUDE_(CONFIG_DIR|CODE_OAUTH_TOKEN|CODE_USE_\w+)$/
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => login.test(name) || !/^(CLAUDE|HARNU_|CAPY_)/.test(name)
    )
  )
}

function ask(text, cwd) {
  return new Promise((done, fail) => {
    const child = spawn('claude', ARGS, { cwd, env: cleanEnv(), timeout: TIMEOUT_MS })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (err += chunk))
    child.on('error', fail)
    child.on('close', (code) => {
      if (code === 0) done(out)
      else fail(new Error(`claude ended with ${code}: ${(err || out).trim().slice(0, 500)}`))
    })
    child.stdin.end(text)
  })
}

/** The five strings in a reply, or null. */
function phrasingsIn(reply) {
  try {
    const list = JSON.parse(reply).structured_output.also
    const texts = list.map((s) => s.trim()).filter(Boolean)
    return list.length === 5 && new Set(texts).size === 5 ? list : null
  } catch {
    return null
  }
}

const readLines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line))
    : []

/**
 * The ids whose question has another text than in the commit that last wrote their phrasing line.
 * A line not yet committed is taken as fresh.
 */
function changedSince(dir, questions) {
  const git = (...args) => {
    const run = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
    return run.status === 0 ? run.stdout : ''
  }
  const byCommit = new Map()
  const textsAt = (commit) => {
    if (!byCommit.has(commit)) {
      const file = git('show', `${commit}:./questions.jsonl`)
      const lines = file.split('\n').filter((line) => line.trim() !== '')
      byCommit.set(commit, new Map(lines.map((l) => JSON.parse(l)).map((q) => [q.id, q.text])))
    }
    return byCommit.get(commit)
  }
  const now = new Map(questions.map((q) => [q.id, q.text]))
  const changed = new Set()
  let commit = ''
  // In this format a header line starts with the commit and the file's own line follows a tab.
  for (const line of git('blame', '--porcelain', '--', 'phrasings.jsonl').split('\n')) {
    commit = /^[0-9a-f]{40,}(?= )/.exec(line)?.[0] ?? commit
    if (!line.startsWith('\t{') || /^0+$/.test(commit)) continue
    const id = JSON.parse(line.slice(1)).question
    const then = textsAt(commit).get(id)
    if (now.has(id) && then !== undefined && then !== now.get(id)) changed.add(id)
  }
  return changed
}

async function main([dir, flag]) {
  if (!dir) throw new Error('usage: memory-bench-phrasings.mjs <set folder> [--force]')
  const out = join(resolve(dir), 'phrasings.jsonl')
  const questions = readLines(join(resolve(dir), 'questions.jsonl')).filter(
    (q) => q.ask === 'search'
  )
  const done = new Map(readLines(out).map((p) => [p.question, p.also]))
  const changed = changedSince(resolve(dir), questions)
  const save = () => {
    // The questions' order, then any line the set has for another folder's question.
    const ids = new Set([...questions.map((q) => q.id), ...done.keys()])
    const lines = [...ids]
      .filter((id) => done.has(id))
      .map((id) => JSON.stringify({ question: id, also: done.get(id) }))
    writeFileSync(out, lines.join('\n') + '\n')
  }

  const queue = questions.filter((q) => flag === '--force' || !done.has(q.id) || changed.has(q.id))
  console.log(`${queue.length} of ${questions.length} questions to ask ${MODEL}`)
  const cwd = mkdtempSync(join(tmpdir(), 'phrasings-'))
  let failed = null
  const unanswered = []
  const worker = async () => {
    for (let q = queue.shift(); q && !failed; q = queue.shift()) {
      let also = null
      for (let i = 0; i < TRIES && !also; i++) also = phrasingsIn(await ask(q.text, cwd))
      if (!also) unanswered.push(q.id)
      else {
        done.set(q.id, also)
        save()
      }
    }
  }
  try {
    // The first failed command (no login, a refused run) stops every worker. A reply without
    // five strings only leaves its question for the next run.
    await Promise.allSettled(
      Array.from({ length: AT_ONCE }, () => worker().catch((e) => (failed ??= e)))
    )
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
  if (failed) throw failed
  if (unanswered.length > 0) {
    throw new Error(`no five strings after ${TRIES} tries, run again: ${unanswered.join(', ')}`)
  }
  console.log(`${done.size} questions have phrasings`)
}

main(process.argv.slice(2)).catch((e) => {
  console.error(e.message)
  process.exit(1)
})
