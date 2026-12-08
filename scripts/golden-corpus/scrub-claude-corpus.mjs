#!/usr/bin/env node
/**
 * Scrub a captured Claude Code session set into the golden corpus (T542).
 *
 * Input: a directory laid out like one `~/.claude/projects/<slug>/` folder, plus the hook
 * bodies the capture recorded (one JSON object per line). Output: the same layout under a
 * neutral slug, with every identity removed and every record SHAPE kept — record types,
 * field names, parent/child links, ordering, tool names, stop reasons, usage numbers.
 *
 *   node scripts/golden-corpus/scrub-claude-corpus.mjs \
 *     --src <dir holding <session>.jsonl and <session>/subagents/> \
 *     --hooks <hooks.ndjson> \
 *     --src-cwd <the cwd the capture ran in> \
 *     --src-branch <the branch the capture ran on> \
 *     --out src/main/providers/claude/contract/corpus
 *
 * What it does, in order:
 *  1. Every UUID, `toolu_`/`msg_`/`req_` id and agent id is renamed to a sequential fake,
 *     consistently across every file (so `parentUuid`, `tool_use_id`, `agent_id` and file
 *     names still line up). The order is first appearance over the sorted input, so a re-run
 *     over the same input writes byte-identical output.
 *  2. Paths: the capture cwd becomes {@link OUT_CWD}, the home directory `/home/user`, and the
 *     OS temp directory `/tmp`. The branch becomes {@link OUT_BRANCH}.
 *  3. Timestamps are rebased so the first one is {@link BASE_TIME}; deltas are kept.
 *  4. Conversation records (`user`, `assistant`, `system`, titles, prompts) keep their text,
 *     which is this repo's own prompts and the model's replies, except `<system-reminder>`
 *     blocks, meta user messages, thinking text and signatures, which are replaced.
 *  5. Every other record (attachments, API request shapes, account records, cost state) keeps
 *     only its structural fields; any other string becomes `redacted`, and its lists keep
 *     their first {@link GENERIC_ARRAY_CAP} items.
 *  6. A final sweep fails the run if anything identity-shaped survived: the home path, the
 *     user name, the host name, an e-mail address, a real UUID, a token-looking string.
 *
 * Status-line mode (T545 C4): with `--statusline` instead of `--src`/`--hooks`, it scrubs a capture
 * of status-line blobs (one `{ at, blob }` per line, `at` in epoch seconds, as
 * `capture/statusline-dump-settings.json` records them) into `statusline.ndjson`, and touches no
 * other file of the corpus:
 *
 *   node scripts/golden-corpus/scrub-claude-corpus.mjs \
 *     --statusline <statusline.ndjson> --src-cwd <cwd> --src-branch <branch> \
 *     --out src/main/providers/claude/contract/corpus
 *
 * Every string goes through the same rewrites (ids, paths, branch). `at` becomes epoch ms rebased
 * so the first blob is {@link BASE_TIME}, and each rate-limit `resets_at` (epoch seconds) moves by
 * the same offset, so a window's distance from its blob is kept. Numbers are kept as captured.
 *
 * Node only, no dependencies. English only. See the corpus README for how the input was made.
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, rmSync } from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { homedir, userInfo, hostname, tmpdir } from 'node:os'
import { realpathSync } from 'node:fs'

export const OUT_CWD = '/work/harnu/.claude/worktrees/golden-corpus'
export const OUT_BRANCH = 'test/golden-corpus'
export const BASE_TIME = Date.parse('2026-01-01T09:00:00.000Z')

/** The most items a list keeps inside a redacted (non-conversation) record. */
const GENERIC_ARRAY_CAP = 3

/** Record types whose text is conversation and is kept (after the rewrites above). */
const CONTENT_TYPES = new Set([
  'user',
  'assistant',
  'ai-title',
  'custom-title',
  'last-prompt',
  'summary',
  'task-summary',
  'tools-used',
  'mode',
  'permission-mode',
  'queue-operation'
])

/**
 * `system` records carry conversation in `content` (an away summary, a local command's
 * output) but also the machine's hook commands (`hookInfos`), so only `content` is kept.
 */
const SYSTEM_KEPT_KEYS = new Set(['content'])

/** Keys whose string values are structure, not content: kept in every record. */
const STRUCTURAL_KEYS = new Set([
  'type',
  'subtype',
  'uuid',
  'parentUuid',
  'logicalParentUuid',
  'leafUuid',
  'sessionId',
  'session_id',
  'timestamp',
  'version',
  'gitBranch',
  'cwd',
  'entrypoint',
  'userType',
  'agentId',
  'agentType',
  'level',
  'role',
  'model',
  'stop_reason',
  'id',
  'tool_use_id',
  'toolUseId',
  'toolUseID',
  'name',
  'mode',
  'permissionMode',
  'via',
  'operation',
  'hookEvent',
  'hookName',
  'status',
  'source',
  'reason',
  'requestId',
  'messageId',
  'promptId',
  'accountUuid',
  'organizationUuid',
  'platform',
  'shell',
  'service_tier',
  'speed'
])

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) out[argv[i].replace(/^--/, '')] = argv[i + 1]
  const required = out.statusline
    ? ['statusline', 'src-cwd', 'src-branch', 'out']
    : ['src', 'hooks', 'src-cwd', 'src-branch', 'out']
  for (const k of required) if (!out[k]) throw new Error(`missing --${k}`)
  return out
}

/** Every file under `dir`, relative, sorted, so id renaming is stable. */
function listFiles(dir) {
  const out = []
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else out.push(relative(dir, p))
    }
  }
  walk(dir)
  return out
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/
const REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g

export function createScrubber({ srcCwd, srcBranch, firstTimeMs }) {
  const maps = new Map()
  const fake = (kind, real, make) => {
    let m = maps.get(kind)
    if (!m) maps.set(kind, (m = new Map()))
    let v = m.get(real)
    if (!v) m.set(real, (v = make(m.size + 1)))
    return v
  }
  const hex = (n, w) => n.toString(16).padStart(w, '0')
  const fakeUuid = (u) =>
    fake('uuid', u.toLowerCase(), (n) => `00000000-0000-4000-8000-${hex(n, 12)}`)
  const fakeAgent = (a) => fake('agent', a, (n) => `a${hex(n, a.length - 1)}`)

  const home = homedir()
  const tmp = realpathSync(tmpdir())
  const user = userInfo().username
  const srcSlug = srcCwd.replace(/[^a-zA-Z0-9]/g, '-')
  const outSlug = OUT_CWD.replace(/[^a-zA-Z0-9]/g, '-')

  /** Rewrite one string: ids, paths, slugs, branch. */
  function rewrite(s) {
    let r = s
    r = r.split(srcCwd).join(OUT_CWD)
    r = r.split(srcSlug).join(outSlug)
    r = r.split(srcBranch).join(OUT_BRANCH)
    // Claude Code's per-uid temp tree (`/private/tmp/claude-<uid>/...`) and the OS temp dir.
    r = r.replace(/\/private\/tmp\/claude-\d+/g, '/tmp/claude')
    r = r.replace(/\/tmp\/claude-\d+/g, '/tmp/claude')
    r = r.split(tmp).join('/tmp')
    r = r.split(home).join('/home/user')
    r = r.replace(new RegExp(`-Users-${user}-`, 'g'), '-home-user-')
    r = r.replace(UUID_RE, fakeUuid)
    r = r.replace(/\b(toolu|msg|req|srvtoolu)_[A-Za-z0-9]{8,}/g, (m, p) =>
      fake(p, m, (n) => `${p}_${hex(n, 24)}`)
    )
    // One pass only: an id already renamed must never be renamed again (`agent-<id>` in a file
    // name is matched here too, since `-` is a word boundary).
    r = r.replace(/\b(a[0-9a-f]{16})\b/g, (a) => fakeAgent(a))
    if (ISO_RE.test(r)) r = new Date(Date.parse(r) - firstTimeMs + BASE_TIME).toISOString()
    return r
  }

  /** Conversation text: keep, but blank harness blocks. */
  function keepText(s) {
    return rewrite(s.replace(REMINDER_RE, '<system-reminder>\nredacted\n</system-reminder>'))
  }

  function walk(value, key, mode) {
    if (typeof value === 'string') {
      if (key === 'signature') return 'redacted-signature'
      if (key === 'thinking') return 'Redacted thinking.'
      if (mode === 'keep' || STRUCTURAL_KEYS.has(key)) return keepText(value)
      return value === '' ? '' : 'redacted'
    }
    if (Array.isArray(value)) {
      // A redacted record's long lists (tool schemas, skill names) carry no shape past their
      // first items, so they are cut to keep the corpus small.
      const kept = mode === 'generic' ? value.slice(0, GENERIC_ARRAY_CAP) : value
      return kept.map((v) => walk(v, key, mode))
    }
    if (value && typeof value === 'object') {
      const out = {}
      for (const [k, v] of Object.entries(value)) out[rewrite(k)] = walk(v, k, mode)
      return out
    }
    return value
  }

  /** One transcript record. */
  function scrubRecord(rec) {
    const content = CONTENT_TYPES.has(rec.type)
    // A meta user message is harness text (reminders, caveats), not the operator's words.
    const meta = rec.type === 'user' && rec.isMeta === true
    if (rec.type === 'system') {
      const out = walk(rec, '', 'generic')
      for (const k of SYSTEM_KEPT_KEYS) if (k in rec) out[k] = walk(rec[k], k, 'keep')
      return out
    }
    if (!content || meta) {
      const out = walk(rec, '', 'generic')
      if (meta && out.message && typeof rec.message?.content === 'string') {
        out.message.content = neutralMeta(rec.message.content)
      }
      return out
    }
    return walk(rec, '', 'keep')
  }

  /** Keep the outer tag of a meta message so wrappers still parse, drop its body. */
  function neutralMeta(s) {
    const m = /^<([a-z-]+)>/.exec(s)
    return m ? `<${m[1]}>\nredacted\n</${m[1]}>` : 'redacted'
  }

  /** One hook body: every field is kept, after the rewrites. */
  function scrubHook(body) {
    return walk(body, '', 'keep')
  }

  return { rewrite, scrubRecord, scrubHook }
}

/** The first timestamp anywhere in the input, so every file rebases on the same origin. */
function firstTimestamp(texts) {
  let min = Infinity
  for (const t of texts)
    for (const m of t.matchAll(/"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)"/g)) {
      const v = Date.parse(m[1])
      if (v < min) min = v
    }
  return Number.isFinite(min) ? min : BASE_TIME
}

/** Fail on anything identity-shaped left in the output. Returns the offending lines. */
export function leaks(text) {
  const home = homedir()
  const user = userInfo().username
  const host = hostname().replace(/\.local$/, '')
  const checks = [
    ['home path', (l) => l.includes(home)],
    ['user name', (l) => new RegExp(`\\b${user}\\b`, 'i').test(l)],
    ['host name', (l) => host.length > 3 && l.toLowerCase().includes(host.toLowerCase())],
    ['/Users/ path', (l) => l.includes('/Users/')],
    ['/private/ path', (l) => l.includes('/private/')],
    ['e-mail address', (l) => /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/.test(l)],
    [
      'real UUID',
      (l) => [...l.matchAll(UUID_RE)].some((m) => !m[0].startsWith('00000000-0000-4000-8000-'))
    ],
    ['API key', (l) => /sk-ant-|Bearer [A-Za-z0-9]/.test(l)]
  ]
  const hits = []
  text.split('\n').forEach((line, i) => {
    for (const [what, test] of checks) if (test(line)) hits.push(`${what} at line ${i + 1}`)
  })
  return hits
}

/**
 * Scrub a status-line capture. Pure over its text: returns the `statusline.ndjson` body. `at` and
 * every `resets_at` are rebased on the first blob's `at`; the scrubber rewrites every string.
 */
export function scrubStatusLineCapture(text, { srcCwd, srcBranch }) {
  const rows = text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l))
  const firstS = Math.min(...rows.map((r) => r.at))
  const s = createScrubber({ srcCwd, srcBranch, firstTimeMs: firstS * 1000 })
  const rebaseS = (v) => Math.round(BASE_TIME / 1000 + (v - firstS))
  return (
    rows
      .map((r) => {
        const blob = s.scrubHook(r.blob)
        for (const w of Object.values(blob.rate_limits ?? {})) {
          if (w && typeof w.resets_at === 'number') w.resets_at = rebaseS(w.resets_at)
        }
        return JSON.stringify({ at: Math.round(BASE_TIME + (r.at - firstS) * 1000), blob })
      })
      .join('\n') + '\n'
  )
}

function mainStatusLine(args) {
  const out = scrubStatusLineCapture(readFileSync(args.statusline, 'utf8'), {
    srcCwd: args['src-cwd'],
    srcBranch: args['src-branch']
  })
  const bad = leaks(out)
  if (bad.length)
    throw new Error(`refusing to write statusline.ndjson: ${bad.slice(0, 5).join('; ')}`)
  const path = join(args.out, 'statusline.ndjson')
  writeFileSync(path, out)
  console.log(`${statSync(path).size}\t${relative(args.out, path)}`)
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.statusline) return mainStatusLine(args)
  const files = listFiles(args.src).filter((f) => f.endsWith('.jsonl') || f.endsWith('.json'))
  const texts = files.map((f) => readFileSync(join(args.src, f), 'utf8'))
  const hooksText = readFileSync(args.hooks, 'utf8')
  const s = createScrubber({
    srcCwd: args['src-cwd'],
    srcBranch: args['src-branch'],
    firstTimeMs: firstTimestamp([...texts, hooksText])
  })

  const outSlug = OUT_CWD.replace(/[^a-zA-Z0-9]/g, '-')
  const projectsOut = join(args.out, 'projects', outSlug)
  rmSync(join(args.out, 'projects'), { recursive: true, force: true })
  const written = []
  const emit = (path, text) => {
    const bad = leaks(text)
    if (bad.length) throw new Error(`refusing to write ${path}: ${bad.slice(0, 5).join('; ')}`)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    written.push(path)
  }

  files.forEach((f, i) => {
    const lines = texts[i].split('\n').filter((l) => l.trim() !== '')
    const outName = s.rewrite(f)
    if (f.endsWith('.meta.json')) {
      emit(join(projectsOut, outName), JSON.stringify(s.scrubHook(JSON.parse(texts[i]))) + '\n')
      return
    }
    const out = lines.map((l) => JSON.stringify(s.scrubRecord(JSON.parse(l))))
    emit(join(projectsOut, outName), out.join('\n') + '\n')
  })

  const hookLines = hooksText.split('\n').filter((l) => l.trim() !== '')
  emit(
    join(args.out, 'hooks.ndjson'),
    hookLines.map((l) => JSON.stringify(s.scrubHook(JSON.parse(l)))).join('\n') + '\n'
  )

  for (const p of written) console.log(`${statSync(p).size}\t${relative(args.out, p)}`)
}

if (import.meta.url === `file://${process.argv[1]}`) main()
