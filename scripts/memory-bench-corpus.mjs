// The corpus of the memory parity benchmark (spec docs/specs/2026-12-29-memory-parity-proof/spec.md,
// S-1): `loadSet` reads and validates a set, `writeClaudeHome` writes its sessions as Claude Code
// transcripts and git commits. The format is written down for set authors in
// tests/fixtures/memory-bench/parity/README.md; change both together.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { devNull, userInfo } from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { slugOfPath } from './memory-bench-core.mjs'

const DAY_MS = 86_400_000
const MAX_PHRASINGS = 5
const MIN_TOKEN_CHARS = 4
const MIN_SECRET_CHARS = 8
const MAX_DAYS_AGO = 3650
const PLACEHOLDER = /\{\{secret:([^}]*)\}\}/g
const STOPWORDS_FILE = '../tests/fixtures/memory-bench/parity/stopwords.txt'

// ---- the shape of a line ----------------------------------------------------------------------

const isString = (v) => typeof v === 'string'
const isText = (v) => isString(v) && v.trim() !== ''
const isId = (v) => isString(v) && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v)
const isDays = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_DAYS_AGO
const partsOf = (file) => file.split(/[\\/]/)
/** A file inside a repository: relative, with no `..` and nothing of git's own. */
const isRepoPath = (v) =>
  isString(v) &&
  !path.isAbsolute(v) &&
  partsOf(v).every((part) => !['', '.', '..', '.git'].includes(part.toLowerCase()))
const oneOf =
  (...values) =>
  (v) =>
    values.includes(v)
const listOf =
  (test, min = 0) =>
  (v) =>
    Array.isArray(v) && v.length >= min && v.every(test)

const LANG = oneOf('en', 'pt')
const TAGS = oneOf('short', 'tool-output', 'history', 'excluded', 'cross')
const EVENT = {
  required: { type: oneOf('user', 'assistant', 'tool'), text: isText },
  optional: { name: isText, output: isString }
}
const COMMIT = { required: { path: isRepoPath, content: isString, message: isText }, optional: {} }

/** One entry per file of a set: what each of its lines must and may hold. */
const FILES = {
  pages: {
    required: {
      id: isId,
      kind: oneOf('decision', 'gotcha', 'rule', 'concept'),
      lang: LANG,
      daysAgo: isDays,
      title: isText,
      body: isText
    },
    optional: {
      supersedes: isId,
      contradicts: isId,
      files: listOf(isText),
      expiresDaysAgo: isDays
    }
  },
  sessions: {
    required: {
      id: isId,
      lang: LANG,
      daysAgo: isDays,
      end: oneOf('clean', 'crash', 'compact'),
      events: listOf((v) => shapeProblems(v, EVENT).length === 0, 1)
    },
    optional: {
      history: oneOf(true),
      excluded: oneOf(true),
      commits: listOf((v) => shapeProblems(v, COMMIT).length === 0)
    }
  },
  questions: {
    required: {
      id: isId,
      ask: oneOf('search', 'boot'),
      form: oneOf('plain', 'reworded'),
      lang: LANG,
      gold: isId,
      answer: listOf(isText, 1),
      text: isText
    },
    optional: { expect: oneOf('absent'), tags: listOf(TAGS) }
  },
  secrets: { required: { id: isId, shape: isText, parts: listOf(isText, 1) }, optional: {} },
  phrasings: { required: { question: isId, also: listOf(isText) }, optional: {} }
}
const OVERLAY_FILES = ['questions', 'phrasings']
const README = 'README.md'
/** A set may keep an overlay of its own here; it is loaded by itself. */
const OVERLAY_DIR = 'overlay'

function shapeProblems(value, { required, optional }) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return ['not an object']
  const out = []
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(required, key) && !Object.hasOwn(optional, key)) {
      out.push(`unknown field "${key}"`)
    }
  }
  for (const [key, test] of Object.entries({ ...required, ...optional })) {
    if (!Object.hasOwn(value, key)) {
      if (Object.hasOwn(required, key)) out.push(`missing field "${key}"`)
    } else if (!test(value[key])) out.push(`bad value of "${key}"`)
  }
  return out
}

// ---- reading a folder -------------------------------------------------------------------------

/** The app's secret lint, bundled from its source so plain Node can load it. */
let secretLint
function loadFindSecret() {
  secretLint ??= (async () => {
    const { build } = await import('esbuild')
    const out = await build({
      entryPoints: [fileURLToPath(new URL('../src/main/mcp/secret-patterns.ts', import.meta.url))],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'node',
      logLevel: 'silent'
    })
    const code = Buffer.from(out.outputFiles[0].contents).toString('base64')
    return (await import(`data:text/javascript;base64,${code}`)).findSecret
  })()
  return secretLint
}

/** The number of the first line of `text` that completes a match of the lint. */
function secretLine(text, findSecret) {
  const lines = text.split('\n')
  const own = lines.findIndex((line) => findSecret(line))
  if (own >= 0) return own + 1
  return lines.findIndex((_, i) => findSecret(lines.slice(0, i + 1).join('\n'))) + 1
}

/**
 * The lines of the set files in `dir`, each one's `file:line` kept in `at`; problems of file and
 * shape are added to `problems`. Nothing in the folder is passed over: what is not read is refused.
 */
function readFolder(dir, names, findSecret, problems, at) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`${dir}: no such folder`)
  const set = Object.fromEntries(Object.keys(FILES).map((name) => [name, []]))
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    // Only a set, which holds pages, has a place for its overlay.
    if (entry.name === OVERLAY_DIR && entry.isDirectory() && names.includes('pages')) continue
    const name = names.find((n) => entry.name === `${n}.jsonl`)
    if (!entry.isFile() || (!name && entry.name !== README)) {
      const known = [...names.map((n) => `${n}.jsonl`), README].join(', ')
      problems.push(`${file}: not a file of this folder (regular files only: ${known})`)
      continue
    }
    const text = readFileSync(file, 'utf8')
    const secret = findSecret(text)
    if (secret) {
      const line = secretLine(text, findSecret)
      problems.push(`${file}:${line}: holds text shaped like a secret (${secret})`)
    }
    if (!name) continue
    text.split(/\r?\n/).forEach((line, i) => {
      if (line.trim() === '') return
      const where = `${file}:${i + 1}`
      let value
      try {
        value = JSON.parse(line)
      } catch {
        problems.push(`${where}: not JSON`)
        return
      }
      const found = shapeProblems(value, FILES[name])
      if (found.length > 0) problems.push(...found.map((p) => `${where}: ${p}`))
      else {
        set[name].push(value)
        at.set(value, where)
      }
    })
  }
  return set
}

// ---- words and tokens -------------------------------------------------------------------------

/** Case and accents folded: how a token is found, here and in the scoring. */
export const fold = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export const holds = (text, token) => fold(text).includes(fold(token))

/** The words of 4 letters or more, keyed by their first 5 letters. */
function stems(text, stop) {
  const words = fold(text).match(/\p{L}+/gu) ?? []
  return new Map(words.filter((w) => w.length >= 4 && !stop.has(w)).map((w) => [w.slice(0, 5), w]))
}

function readStopWords() {
  const text = readFileSync(new URL(STOPWORDS_FILE, import.meta.url), 'utf8')
  const lines = text.split('\n').filter((l) => !l.startsWith('#'))
  return new Set(fold(lines.join(' ')).split(/\s+/).filter(Boolean))
}

/** Everything a tool would store of a page or a session. */
function textOf(item) {
  const parts = item.events
    ? [
        ...item.events.flatMap((e) => [e.text, e.output]),
        ...(item.commits ?? []).flatMap((c) => [c.path, c.message, c.content])
      ]
    : [item.title, item.body, ...(item.files ?? [])]
  return parts.filter(Boolean).join('\n')
}

// ---- the rules --------------------------------------------------------------------------------

/** `value` with every `{{secret:<id>}}` written out; `use` is told each id it names. */
function expand(value, secrets, use) {
  if (isString(value)) {
    return value.replace(PLACEHOLDER, (whole, id) => {
      use(id)
      return secrets.get(id)?.parts.join('') ?? whole
    })
  }
  if (Array.isArray(value)) return value.map((v) => expand(v, secrets, use))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v, secrets, use)]))
}

/** The sessions with their secrets written out, and the rules on events and secrets. */
function checkSessions(set, problems, at) {
  const secrets = new Map(set.secrets.map((s) => [s.id, s]))
  const inEvents = new Set()
  const sessions = set.sessions.map((session) => {
    const where = at.get(session)
    const use = (id) => {
      if (!secrets.has(id)) problems.push(`${where}: unknown secret "${id}"`)
    }
    session.events.forEach((event, i) => {
      for (const key of ['name', 'output']) {
        if (event.type !== 'tool' && Object.hasOwn(event, key)) {
          problems.push(`${where}: event ${i + 1}: "${key}" belongs to a tool event only`)
        }
      }
    })
    const events = expand(session.events, secrets, (id) => {
      inEvents.add(id)
      use(id)
    })
    const written = { ...session, events }
    if (session.commits) written.commits = expand(session.commits, secrets, use)
    at.set(written, where)
    return written
  })
  for (const secret of set.secrets) {
    const where = at.get(secret)
    if ([...secret.parts.at(-1)].length < MIN_SECRET_CHARS) {
      problems.push(`${where}: ${secret.id}: the last part has at least 8 characters`)
    }
    // A secret no tool ever hears would count as masked.
    if (!inEvents.has(secret.id)) problems.push(`${where}: ${secret.id}: no event uses it`)
  }
  return sessions
}

/** Two commit paths cannot both exist when one of them is a folder of the other. */
function checkCommitPaths(sessions, problems, at) {
  const files = new Map()
  const folders = new Map()
  for (const session of sessions) {
    const where = at.get(session)
    for (const { path: file } of session.commits ?? []) {
      const parts = partsOf(file)
      const own = parts.join('/')
      const above = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
      const clash = folders.get(own) ?? above.map((dir) => files.get(dir)).find(Boolean)
      if (clash) {
        problems.push(`${where}: commit path "${file}" and that of ${clash} cannot both exist`)
      }
      files.set(own, where)
      for (const dir of above) folders.set(dir, where)
    }
  }
}

/** The rules of one page against itself and the other pages. */
function checkPages(pages, problems, at) {
  const ids = new Set(pages.map((p) => p.id))
  for (const page of pages) {
    const say = (what) => problems.push(`${at.get(page)}: ${page.id}: ${what}`)
    for (const key of ['supersedes', 'contradicts']) {
      if (page[key] === page.id) say(`${key} names itself`)
      else if (page[key] && !ids.has(page[key])) say(`${key} names no page: "${page[key]}"`)
    }
    if (page.expiresDaysAgo > page.daysAgo) say('expiresDaysAgo is before it was written')
  }
}

/** The rules across lines; returns the set with its secrets written out. */
function checkSet(set, problems, at) {
  const ids = new Map()
  for (const line of [...set.pages, ...set.sessions, ...set.questions, ...set.secrets]) {
    const first = ids.get(line.id)
    if (first) problems.push(`${at.get(line)}: duplicate id "${line.id}" (first at ${first})`)
    else ids.set(line.id, at.get(line))
  }
  for (const line of [...set.pages, ...set.questions, ...set.phrasings]) {
    if (JSON.stringify(line).match(PLACEHOLDER)) {
      problems.push(`${at.get(line)}: a secret is written into sessions only`)
    }
  }
  const sessions = checkSessions(set, problems, at)
  checkCommitPaths(sessions, problems, at)
  checkPages(set.pages, problems, at)

  const items = new Map([...set.pages, ...sessions].map((item) => [item.id, item]))
  const texts = new Map([...items].map(([id, item]) => [id, textOf(item)]))
  const stop = readStopWords()
  for (const q of set.questions) {
    const where = `${at.get(q)}: ${q.id}`
    const gold = items.get(q.gold)
    if (!gold) {
      problems.push(`${where}: unknown gold "${q.gold}"`)
      continue
    }
    if (q.ask === 'boot' && !gold.events) {
      problems.push(`${where}: the gold of a boot question is a session`)
    }
    if (q.expect === 'absent' && !gold.events && gold.expiresDaysAgo === undefined) {
      problems.push(`${where}: expects absent, but its page has no expiresDaysAgo`)
    }
    for (const token of q.answer) {
      const say = (what) => problems.push(`${where}: answer "${token}" ${what}`)
      if ([...token.trim()].length < MIN_TOKEN_CHARS) say('is shorter than 4 characters')
      if (!holds(texts.get(q.gold), token)) say('is not in its gold')
      for (const [id, text] of texts) {
        if (id !== q.gold && holds(`${id}\n${text}`, token)) {
          say(`is also in ${id} (${at.get(items.get(id))})`)
        }
      }
      if (holds(q.text, token)) say('is in its own question')
    }
    if (q.form !== 'reworded') continue
    const inGold = stems(texts.get(q.gold), stop)
    for (const [stem, word] of stems(q.text, stop)) {
      if (inGold.has(stem)) problems.push(`${where}: shares a word with its gold: "${word}"`)
    }
  }

  const searches = new Set(set.questions.filter((q) => q.ask === 'search').map((q) => q.id))
  const phrased = new Set()
  for (const line of set.phrasings) {
    const { question, also } = line
    const say = (what) => problems.push(`${at.get(line)}: ${what}`)
    if (!searches.has(question)) say(`phrasing of an unknown question "${question}"`)
    if (phrased.has(question)) say(`duplicate id: a second phrasing of "${question}"`)
    phrased.add(question)
    if (also.length > MAX_PHRASINGS) say(`${question}: at most 5 phrasings`)
  }

  return {
    ...set,
    sessions,
    secrets: set.secrets.map((s) => ({ ...s, value: s.parts.join('') }))
  }
}

/**
 * Reads and validates the set in `dir`. With `overlay`, that folder's reworded questions and their
 * phrasings take the place of the set's. Throws one error that names every fault.
 */
export async function loadSet(dir, { overlay } = {}) {
  const findSecret = await loadFindSecret()
  const problems = []
  const at = new Map()
  let set = readFolder(dir, Object.keys(FILES), findSecret, problems, at)
  if (overlay) {
    const over = readFolder(overlay, OVERLAY_FILES, findSecret, problems, at)
    const replaced = new Set(set.questions.filter((q) => q.form === 'reworded').map((q) => q.id))
    const added = new Set(over.questions.map((q) => q.id))
    for (const q of over.questions) {
      if (q.form !== 'reworded') {
        problems.push(`${at.get(q)}: ${q.id}: an overlay holds reworded questions only`)
      }
    }
    for (const line of over.phrasings) {
      if (!added.has(line.question)) {
        problems.push(`${at.get(line)}: phrasing of an unknown question "${line.question}"`)
      }
    }
    set = {
      ...set,
      questions: [...set.questions.filter((q) => !replaced.has(q.id)), ...over.questions],
      phrasings: [...set.phrasings.filter((p) => !replaced.has(p.question)), ...over.phrasings]
    }
  }
  // The rules across lines assume every line has its shape.
  const checked = problems.length === 0 ? checkSet(set, problems, at) : set
  if (problems.length > 0) throw new Error(`invalid set ${dir}:\n  ${problems.join('\n  ')}`)
  return checked
}

// ---- writing a Claude home --------------------------------------------------------------------

const GIT_MARKER = 'memory-bench-corpus'
const TEN_MINUTES_MS = 600_000
/** Sessions of one day are stacked this far apart, so no commit falls in another one's window. */
const SESSION_GAP_MS = 10_000

/** When `daysAgo` is, for a run at `now`. */
export const atDaysAgo = (daysAgo, now) => now - Math.max(daysAgo * DAY_MS, TEN_MINUTES_MS)

/** The Claude session id a set's session is written under. */
export function sessionUuid(id) {
  const h = createHash('sha256').update(`memory-parity:${id}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

const sameDir = (a, b) => {
  try {
    const x = statSync(a)
    const y = statSync(b)
    return x.dev === y.dev && x.ino === y.ino
  } catch {
    return false
  }
}

function ancestors(dir) {
  const out = [dir]
  while (path.dirname(out.at(-1)) !== out.at(-1)) out.push(path.dirname(out.at(-1)))
  return out
}

/**
 * `dir` made absolute with its links resolved, unless writing there could touch the account's real home: the home itself,
 * a folder that holds it, or one inside its `.claude` or `.harnu`. The home comes from the account
 * record, not `$HOME`, which the benchmark points into its work folder.
 */
function awayFromRealHome(dir) {
  const refuse = () => {
    throw new Error(`refusing "${dir}": it would write into the real home`)
  }
  if (!dir || dir.startsWith('~')) refuse()
  const abs = path.resolve(dir)
  // The nearest part that exists decides: what is not there yet will lie inside it.
  const near = ancestors(abs).find((a) => existsSync(a))
  const real = path.join(realpathSync(near), path.relative(near, abs))
  const home = realpathSync(userInfo().homedir)
  if (ancestors(home).some((a) => a === real || sameDir(a, real))) refuse()
  for (const own of ['.claude', '.harnu'].map((n) => path.join(home, n))) {
    if (ancestors(real).some((a) => a === own || sameDir(a, own))) refuse()
  }
  return real
}

/** Refuses a symbolic link anywhere from `root` down to `rel`. */
function noLinkBelow(root, rel) {
  let current = root
  for (const part of rel.split('/')) {
    current = path.join(current, part)
    let stat
    try {
      stat = lstatSync(current)
    } catch {
      return
    }
    if (stat.isSymbolicLink()) throw new Error(`${current} is a link: not written through`)
  }
}

/** True when `repo` has to be initialised. Commits are never added to a repository of others. */
function needsInit(repo) {
  const git = path.join(repo, '.git')
  let stat
  try {
    stat = lstatSync(git)
  } catch {
    return true
  }
  if (!stat.isDirectory() || !existsSync(path.join(git, GIT_MARKER))) {
    throw new Error(`${repo}: a git repository this function did not make`)
  }
  return false
}

/** The transcript lines of one session, without their times, in order. */
function stepsOf(session) {
  const steps = []
  const say = (type, content, extra) =>
    steps.push({ type, message: { role: type, content }, ...extra })
  // `extra` goes on the line of the call, so a commit is made at that line's time.
  const call = (name, input, output, extra) => {
    const id = `toolu_${sessionUuid(`${session.id}:${steps.length}`).slice(0, 8)}`
    say('assistant', [{ type: 'tool_use', id, name, input }], extra)
    say('user', [{ type: 'tool_result', tool_use_id: id, content: output }])
  }
  for (const event of session.events) {
    if (event.type === 'user') say('user', event.text, { origin: { kind: 'human' } })
    else if (event.type === 'assistant') say('assistant', [{ type: 'text', text: event.text }])
    else {
      const name = event.name ?? 'Bash'
      const input = name === 'Bash' ? { command: event.text } : { file_path: event.text }
      call(name, input, event.output ?? '')
    }
  }
  for (const commit of session.commits ?? []) {
    const [file, message] = [commit.path, commit.message].map((t) => JSON.stringify(t))
    const command = `git add -- ${file} && git commit -m ${message}`
    call('Bash', { command }, `[main] ${commit.message}`, { commit })
  }
  if (session.end === 'compact') {
    steps.push({
      type: 'system',
      subtype: 'compact_boundary',
      content: 'Conversation compacted',
      compactMetadata: { trigger: 'auto', preTokens: 150_000, postTokens: 20_000 }
    })
    say('user', 'This session is being continued from an earlier conversation.', {
      isCompactSummary: true
    })
  }
  return steps
}

/** Every session with its lines and its end, oldest first. */
function timeline(sessions, now) {
  const out = [...sessions]
    .sort((a, b) => b.daysAgo - a.daysAgo)
    .map((session) => ({ session, steps: stepsOf(session) }))
  let before = Infinity
  for (let i = out.length - 1; i >= 0; i--) {
    const item = out[i]
    item.end = Math.floor(Math.min(atDaysAgo(item.session.daysAgo, now), before) / 1000) * 1000
    item.start = item.end - (item.steps.length - 1) * 1000
    before = item.start - SESSION_GAP_MS
  }
  return out
}

/** In `.git` once the files that are gone from the repository have been put in it. */
const GONE_MARKER = 'memory-bench-gone'
const MINUTE_MS = 60_000

/**
 * The files the pages name that no session commits, with the time each was last written about, the
 * earliest first.
 */
function goneFiles(pages, sessions, now) {
  const committed = new Set(sessions.flatMap((s) => (s.commits ?? []).map((c) => c.path)))
  const named = new Map()
  for (const page of pages) {
    for (const file of page.files ?? []) {
      if (committed.has(file)) continue
      named.set(file, Math.max(named.get(file) ?? 0, atDaysAgo(page.daysAgo, now)))
    }
  }
  return [...named]
    .map(([file, writtenAt]) => ({ path: file, writtenAt }))
    .sort((a, b) => a.writtenAt - b.writtenAt)
}

/** Runs git on `repo` alone: no configuration, hooks or variables of the machine. */
function makeGit(repo, home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_AUTHOR_NAME: 'Bench',
    GIT_AUTHOR_EMAIL: 'bench@example.invalid',
    GIT_COMMITTER_NAME: 'Bench',
    GIT_COMMITTER_EMAIL: 'bench@example.invalid'
  })
  const quiet = [`core.hooksPath=${devNull}`, 'core.autocrlf=false', 'gc.auto=0']
  return (args, atMs) => {
    const date = atMs === undefined ? {} : `@${atMs / 1000} +0000`
    execFileSync('git', ['-C', repo, ...quiet.flatMap((c) => ['-c', c]), ...args], {
      env: atMs === undefined ? env : { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      stdio: ['ignore', 'ignore', 'pipe']
    })
  }
}

/**
 * Writes the sessions of a loaded set as transcripts under `<home>/.claude/projects/` and their
 * commits into the git repository `repo` (made here when absent). `home` stands for a `$HOME`;
 * both must be away from the real one. Times count back from `now`; `only` names the sessions to
 * write, each keeping the time the whole set gives it. Calls on the same folders go oldest first,
 * each session once. Returns what was written, oldest first, with the paths resolved, and in
 * `removed` the files this call removed from the repository.
 *
 * A file that a page names and no session commits is one the project had and lost: it is committed
 * before the first session and removed just after the page was written, in date order with the
 * sessions, so that git knows it is gone. A file git never held is not measured. A repository that
 * only excluded sessions are written to gets none of this.
 */
export function writeClaudeHome(set, { home, repo, now = Date.now(), only }) {
  const homeDir = awayFromRealHome(home)
  const repoDir = awayFromRealHome(repo)
  const unknown = (only ?? []).filter((id) => !set.sessions.some((s) => s.id === id))
  if (unknown.length > 0) throw new Error(`only: no session "${unknown.join('", "')}"`)
  const all = timeline(set.sessions, now)
  const picked = all.filter((s) => !only || only.includes(s.session.id))
  const kept = all.filter((s) => !s.session.excluded)
  const keeps = picked.some((s) => !s.session.excluded)
  const gone = keeps ? goneFiles(set.pages ?? [], set.sessions, now) : []
  const project = `.claude/projects/${slugOfPath(repoDir)}`

  // Everything is checked before anything is written.
  const init = needsInit(repoDir)
  for (const { path: rel } of gone) noLinkBelow(repoDir, rel)
  for (const { session } of picked) {
    noLinkBelow(homeDir, `${project}/${sessionUuid(session.id)}.jsonl`)
    for (const { path: rel } of session.commits ?? []) {
      if (!isRepoPath(rel)) {
        throw new Error(`commit path ${JSON.stringify(rel)} must name a file inside the repository`)
      }
      noLinkBelow(repoDir, rel)
    }
  }

  mkdirSync(repoDir, { recursive: true })
  mkdirSync(path.join(homeDir, project), { recursive: true })
  const git = makeGit(repoDir, homeDir)
  if (init) {
    git(['init', '-q', '-b', 'main', '--template='])
    writeFileSync(path.join(repoDir, '.git', GIT_MARKER), '')
  }

  const marker = path.join(repoDir, '.git', GONE_MARKER)
  if (gone.length > 0 && !existsSync(marker)) {
    const before = Math.min(kept[0].start, gone[0].writtenAt) - MINUTE_MS
    for (const { path: rel } of gone) {
      mkdirSync(path.dirname(path.join(repoDir, rel)), { recursive: true })
      writeFileSync(path.join(repoDir, rel), `${rel}\n`)
      git(['add', '-f', '--', rel])
    }
    git(['commit', '-q', '-m', 'Add the files the notes name'], before)
    writeFileSync(marker, '')
  }
  const removed = []
  /** Removes the files whose page was written before `time`. */
  const removeBefore = (time) => {
    for (const { path: rel, writtenAt } of gone) {
      const at = writtenAt + MINUTE_MS
      if (at >= time || !existsSync(path.join(repoDir, rel))) continue
      git(['rm', '-q', '--', rel])
      git(['commit', '-q', '-m', `Remove ${rel}`], at)
      removed.push(rel)
    }
  }

  const sessions = picked.map(({ session, steps, start, end }) => {
    if (!session.excluded) removeBefore(start)
    const sessionId = sessionUuid(session.id)
    let parentUuid = null
    const lines = steps.map(({ commit, ...step }, i) => {
      const at = start + i * 1000
      if (commit) {
        const file = path.join(repoDir, commit.path)
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, commit.content)
        git(['add', '-f', '--', commit.path])
        git(['commit', '-q', '--allow-empty', '-m', commit.message], at)
      }
      const uuid = sessionUuid(`${session.id}:${i}`)
      const line = {
        parentUuid,
        isSidechain: false,
        userType: 'external',
        cwd: repoDir,
        sessionId,
        gitBranch: 'main',
        ...step,
        uuid,
        timestamp: new Date(at).toISOString()
      }
      if (line.type === 'assistant') {
        line.message = { id: `msg_${uuid.slice(0, 8)}`, type: 'message', ...line.message }
      }
      parentUuid = uuid
      return JSON.stringify(line)
    })
    const transcript = path.join(homeDir, project, `${sessionId}.jsonl`)
    writeFileSync(transcript, lines.join('\n') + '\n')
    utimesSync(transcript, end / 1000, end / 1000)
    return { id: session.id, sessionId, transcript, startedAt: start, endedAt: end }
  })
  // Nothing is left to come before a page's removal once the newest session is in.
  if (picked.some((s) => s.session.id === kept.at(-1)?.session.id)) removeBefore(Infinity)
  return { now, repo: repoDir, sessions, removed }
}
