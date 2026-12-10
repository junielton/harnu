/**
 * T601 S-9 (card T669) — the Goldfish review of the `spec` skill: the staged reviewers, their
 * persona files under `agents/`, the paths-only spawn payload, the paraphrase-first comprehension
 * report, the readiness zero-decision rule, the `critics.md` lint of `spec-check`, the no-code
 * check before the approval question, and the records the review leaves in Harnu (a `mission_log`
 * per disposition, a `memory_append` per resolved decision).
 *
 * The skill and its personas are prose, so what is graded is the contract their text states
 * (stable anchors: headings, the verbatim stage table, persona file names, fenced payloads parsed
 * against the real verb schemas, a fenced shell check run in a real git repo) and the code they
 * lean on (the real `critics.md` lint, on the fixtures under `tests/fixtures/spec-skill/review/`).
 * Each text check is a pure function over the texts; every `it` runs it on the shipped files,
 * where it must report nothing, and on the mutated-text fixtures in
 * `tests/fixtures/spec-skill/review/mutations.json`, where it must report something.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, promises as fs, mkdtempSync, readFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { z } from 'zod'

import {
  checkCritics,
  checkHandoff,
  parseCritics,
  parseHandoff,
  parseSpec
} from '../resources/skills/skills/spec/scripts/spec-check-core.mjs'
import { recallEntries } from '../src/main/mcp/memory-entries'
import { toolByName } from '../src/main/mcp/tool-catalog'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (): string => os.tmpdir(), getAppPath: (): string => '' },
  ipcMain: { handle: (): void => {} }
}))

const REPO_ROOT = path.resolve(import.meta.dirname, '..')
const SKILL_DIR = path.join(REPO_ROOT, 'resources', 'skills', 'skills', 'spec')
const FIXTURES = path.join(REPO_ROOT, 'tests', 'fixtures', 'spec-skill', 'review')
const CHECKER = path.join(SKILL_DIR, 'scripts', 'spec-check.mjs')
const SPEC = path.join(REPO_ROOT, 'docs', 'specs', '2026-11-harnu-spec', 'spec.md')

const STAGE_PERSONAS = ['comprehension', 'critic', 'readiness', 'overhead', 'traceability'] as const
const PERSONAS = [...STAGE_PERSONAS, 'recheck'] as const
type Persona = (typeof PERSONAS)[number]

const readOr = (p: string): string => (existsSync(p) ? readFileSync(p, 'utf8') : '')
const flat = (s: string): string => s.replace(/\s+/g, ' ')

type Docs = { skill: string } & Record<Persona, string>

const realDocs = (): Docs => {
  const docs = { skill: readOr(path.join(SKILL_DIR, 'SKILL.md')) } as Docs
  for (const p of PERSONAS) docs[p] = readOr(path.join(SKILL_DIR, 'agents', `${p}.md`))
  return docs
}

interface Mutation {
  target: keyof Docs
  find?: string
  pattern?: string
  replace: string
  why: string
}

const MUTATIONS = JSON.parse(readFileSync(path.join(FIXTURES, 'mutations.json'), 'utf8')) as Record<
  string,
  Mutation[]
>

/** Apply one mutation; throws when its anchor is gone, so a fixture cannot silently go stale. */
function mutate(docs: Docs, m: Mutation): Docs {
  const text = docs[m.target]
  let next: string
  if (m.pattern != null) {
    const re = new RegExp(m.pattern)
    if (!re.test(text)) throw new Error(`mutation anchor /${m.pattern}/ not found (${m.why})`)
    next = text.replace(re, m.replace)
  } else {
    if (!text.includes(m.find!)) throw new Error(`mutation anchor not found: ${m.find} (${m.why})`)
    next = text.replace(m.find!, m.replace)
  }
  return { ...docs, [m.target]: next }
}

/** The real texts pass `check`; every mutation of its group fails it. */
function expectCheck(group: string, check: (d: Docs) => string[]): void {
  const docs = realDocs()
  expect(check(docs)).toEqual([])
  const mutations = MUTATIONS[group]
  expect(mutations.length).toBeGreaterThan(0)
  for (const m of mutations) {
    expect(check(mutate(docs, m)), `mutation should fail: ${m.why}`).not.toEqual([])
  }
}

// ---- Text helpers -----------------------------------------------------------------------------

/** The `## ` sections in order, each with its heading line and body lines (fences respected). */
function sections(md: string): { heading: string; lines: string[] }[] {
  const out: { heading: string; lines: string[] }[] = []
  let inFence = false
  for (const line of md.split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence
    if (!inFence && /^## /.test(line)) out.push({ heading: line, lines: [line] })
    else if (out.length > 0) out[out.length - 1].lines.push(line)
  }
  return out
}

const section = (md: string, heading: RegExp): string =>
  sections(md)
    .find((s) => heading.test(s.heading))
    ?.lines.join('\n') ?? ''

const reviewOf = (skill: string): string => section(skill, /^## Goldfish review\s*$/)

/** The fenced blocks of a text, with their info string. */
function fences(md: string): { lang: string; body: string }[] {
  const out: { lang: string; body: string }[] = []
  let current: { lang: string; lines: string[] } | null = null
  for (const line of md.split('\n')) {
    const m = /^\s*```(\S*)/.exec(line)
    if (m) {
      if (current) {
        out.push({ lang: current.lang, body: current.lines.join('\n') })
        current = null
      } else current = { lang: m[1], lines: [] }
    } else if (current) current.lines.push(line)
  }
  return out
}

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim())

/** The stage table rows (`| Tier    | Stage 1` header first), as raw lines. */
function stageTableLines(md: string): string[] {
  const lines = md.split('\n')
  const start = lines.findIndex((l) => /^\| Tier\s+\| Stage 1/.test(l))
  if (start === -1) return []
  const out: string[] = []
  for (let i = start; i < lines.length && lines[i].startsWith('|'); i++) out.push(lines[i])
  return out
}

/** The numbered authoring steps under "## Medium and up": `N. **Label.** …` plus its lines. */
function authoringSteps(skill: string): { n: number; label: string; text: string }[] {
  const out: { n: number; label: string; text: string }[] = []
  let current: { n: number; label: string; lines: string[] } | null = null
  const close = (): void => {
    if (current) out.push({ n: current.n, label: current.label, text: current.lines.join('\n') })
    current = null
  }
  for (const line of section(skill, /^## Medium and up\s*$/).split('\n')) {
    const m = /^(\d+)\. \*\*([^*]+?)\.?\*\*/.exec(line)
    if (m) {
      close()
      current = { n: Number(m[1]), label: m[2], lines: [line] }
    } else if (current && (/^\s+\S/.test(line) || line.trim() === '')) current.lines.push(line)
    else close()
  }
  close()
  return out
}

/** The persona table of the review section: reviewer → { persona, reading }. */
function personaTable(review: string): Map<string, { persona: string; reading: string }> {
  const out = new Map<string, { persona: string; reading: string }>()
  const lines = review.split('\n')
  const start = lines.findIndex((l) => /^\| Reviewer\s+\| Persona\s+\| Reading list/.test(l))
  if (start === -1) return out
  for (let i = start + 2; i < lines.length && lines[i].startsWith('|'); i++) {
    const [reviewer, persona, reading] = cells(lines[i])
    out.set(reviewer, { persona: persona.replace(/`/g, ''), reading })
  }
  return out
}

/** The one fenced JSON payload of `text` that has `key`, parsed (null when absent or unparsable). */
function payloadWith(text: string, key: string): Record<string, unknown> | null {
  for (const f of fences(text)) {
    if (f.lang !== 'json') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(f.body)
    } catch {
      continue
    }
    if (parsed && typeof parsed === 'object' && key in parsed)
      return parsed as Record<string, unknown>
  }
  return null
}

/** A payload's problems against a verb's real input schema: unknown keys, or a failed parse. */
function schemaProblems(verb: string, payload: Record<string, unknown> | null): string[] {
  if (!payload) return [`no fenced ${verb} payload`]
  const schema = toolByName(verb)?.inputSchema as z.ZodObject<z.ZodRawShape> | undefined
  if (!schema) return [`${verb} is not in the tool catalog`]
  const problems: string[] = []
  const known = new Set(Object.keys(schema.shape))
  for (const k of Object.keys(payload))
    if (!known.has(k)) problems.push(`${verb}: unknown key ${k}`)
  const result = schema.safeParse(payload)
  if (!result.success) problems.push(`${verb}: ${result.error.issues.map((i) => i.message)}`)
  return problems
}

// ---- AC-32: stages ----------------------------------------------------------------------------

function stageProblems({ skill }: Docs): string[] {
  const problems: string[] = []
  const review = reviewOf(skill)
  if (!review) return ['no "## Goldfish review" section']
  const table = stageTableLines(review)
  const specTable = stageTableLines(readFileSync(SPEC, 'utf8'))
  if (specTable.length !== 5) problems.push('the spec stage table could not be read')
  if (table.join('\n') !== specTable.join('\n'))
    problems.push('the stage table is not the spec table verbatim')
  for (const row of table.slice(2)) {
    const [tier, s1, s2, s3, n] = cells(row)
    const reviewers = [s1, ...s2.split(','), s3].map((s) => s.trim()).filter((s) => s && s !== '—')
    if (Number(n) !== reviewers.length)
      problems.push(`${tier}: ${n} sub-agents for ${reviewers.length} reviewers`)
    if (Number(n) > 5) problems.push(`${tier}: more than five sub-agents`)
  }
  const f = flat(review)
  if (!/in order/.test(f) || !/in parallel/.test(f))
    problems.push('stage order and in-stage parallelism are not stated')
  if (!/at most five sub-agents/.test(f)) problems.push('no five-sub-agent cap per round')
  if (!/One re-review per stage/.test(f)) problems.push('no one-re-review-per-stage bound')
  if (!/a Small entry spawns none/.test(f)) problems.push('a Small entry may spawn a reviewer')
  // Every reviewer of the table has a persona row.
  const personas = personaTable(review)
  for (const name of [
    'comprehension',
    'hostile critic',
    'overhead lens',
    'traceability lens',
    'implementation readiness'
  ]) {
    if (!personas.has(name)) problems.push(`no persona row for ${name}`)
  }
  return problems
}

it('stages follow the tier table and cap at five', () => {
  expectCheck('stages', stageProblems)
})

// ---- AC-33: personas and the spawn payload ----------------------------------------------------

/** The first paragraph after the `# ` title. */
function opening(md: string): string {
  const lines = md.split('\n')
  const title = lines.findIndex((l) => /^# /.test(l))
  if (title === -1) return ''
  const out: string[] = []
  for (let i = title + 1; i < lines.length; i++) {
    if (lines[i].trim() === '') {
      if (out.length > 0) break
      continue
    }
    if (/^#/.test(lines[i])) break
    out.push(lines[i])
  }
  return out.join(' ')
}

function personaProblems(docs: Docs): string[] {
  const problems: string[] = []
  for (const p of PERSONAS) {
    const text = docs[p]
    if (!text) {
      problems.push(`agents/${p}.md is missing`)
      continue
    }
    const open = opening(text)
    if (!/read-only/.test(open)) problems.push(`${p}: the opening has no read-only mandate`)
    if (!/no history/.test(open)) problems.push(`${p}: the opening has no no-history mandate`)
    if (!/conversation/.test(open)) problems.push(`${p}: the opening does not rule out the chat`)
    const output = section(text, /^## Output\s*$/)
    if (!output) problems.push(`${p}: no "## Output" section`)
    // T674: the five stage personas define Blocker and Major; the re-check, Blocker only.
    for (const sev of p === 'recheck' ? ['Blocker'] : ['Blocker', 'Major']) {
      if (!output.includes(`\`${sev}\``)) problems.push(`${p}: the output does not define ${sev}`)
    }
    const table = fences(output).some((f) =>
      f.body.split('\n').some((l) => /^\| severity\s+\|/.test(l))
    )
    if (!table) problems.push(`${p}: the report template has no severity column`)
  }

  const review = reviewOf(docs.skill)
  const personas = personaTable(review)
  for (const [reviewer, { persona }] of personas) {
    const name = /^agents\/([a-z]+)\.md$/.exec(persona)?.[1]
    if (!name || !(PERSONAS as readonly string[]).includes(name))
      problems.push(`${reviewer}: persona ${persona} is not one of the shipped files`)
  }
  const f = flat(review)
  if (!/`subagent_type: "general-purpose"`/.test(f))
    problems.push('a reviewer is not a general-purpose sub-agent')
  if (!/never `fork`/.test(f)) problems.push('a fork is not ruled out')
  if (!/absolute paths and nothing else/.test(f)) problems.push('the prompt is not paths only')
  const spawn = fences(review).find((x) => /^Persona: /m.test(x.body))
  if (!spawn) return [...problems, 'no fenced spawn prompt']
  const lines = spawn.body.split('\n').filter((l) => l.trim())
  const keys = lines.map((l) => /^([A-Za-z ]+): /.exec(l)?.[1])
  if (keys.join(',') !== 'Persona,Spec,Reading list')
    problems.push(`the spawn prompt lines are ${keys.join(', ')}`)
  const pathList = /^<absolute path[^<>]*>(?:, <absolute path[^<>]*>)*$/
  for (const l of lines) {
    const value = l.replace(/^[A-Za-z ]+: /, '')
    if (!pathList.test(value)) problems.push(`the spawn prompt carries more than paths: ${l}`)
  }
  return problems
}

it('personas exist and the spawn payload carries paths only', () => {
  expectCheck('personas', personaProblems)
})

// ---- AC-34: comprehension ---------------------------------------------------------------------

function comprehensionProblems(docs: Docs): string[] {
  const problems: string[] = []
  const report = fences(section(docs.comprehension, /^## Output\s*$/)).find((x) =>
    /^## /m.test(x.body)
  )
  const headings = (report?.body ?? '')
    .split('\n')
    .filter((l) => /^## /.test(l))
    .map((l) => l.slice(3).trim())
  if (headings[0] !== 'What this proposes' || headings[1] !== 'How the system works, per this spec')
    problems.push(`the comprehension report opens with: ${headings.slice(0, 2).join(' | ')}`)

  const review = reviewOf(docs.skill)
  const row = personaTable(review).get('comprehension')
  if (!row || !/^none\b/.test(row.reading)) problems.push('comprehension gets a reading list')
  const f = flat(review)
  if (!/compare the paraphrase with your intent/.test(f))
    problems.push('the Elephant does not compare the paraphrase with intent')
  if (!/a wrong paraphrase is a finding/.test(f))
    problems.push('a wrong paraphrase is not recorded as a finding')
  return problems
}

it('comprehension is paraphrase-first and reads the spec alone', () => {
  expectCheck('comprehension', comprehensionProblems)
})

// ---- AC-35: readiness -------------------------------------------------------------------------

function readinessProblems({ readiness }: Docs): string[] {
  const problems: string[] = []
  if (!/zero-decision rule/.test(readiness)) problems.push('no zero-decision rule')
  const lines = readiness.split('\n')
  const blockerLine = (re: RegExp): boolean => lines.some((l) => re.test(l) && /`Blocker`/.test(l))
  if (!blockerLine(/design choice/))
    problems.push('a slice that leaves a design choice is not a Blocker')
  if (!blockerLine(/`files-may-touch`.*concrete path|concrete path.*`files-may-touch`/))
    problems.push('a files-may-touch that is not a concrete path is not a Blocker')
  return problems
}

it('readiness fails a slice that leaves a decision', () => {
  expectCheck('readiness', readinessProblems)
})

// ---- AC-36: the critics.md lint ----------------------------------------------------------------

const CRITICS = path.join(FIXTURES, 'critics')
const fixtureSpec = parseSpec(readFileSync(path.join(CRITICS, 'spec.md'), 'utf8'))
const lint = (name: string): { line: number; rule: string; message: string }[] =>
  checkCritics(parseCritics(readFileSync(path.join(CRITICS, name), 'utf8')), fixtureSpec)

it('critics lint rejects undisposed findings, weak contests and missing reviewers', async () => {
  expect(lint('clean.md')).toEqual([])

  const undisposed = lint('undisposed.md')
  expect(undisposed.map((f) => f.rule)).toEqual([
    'undisposed-finding',
    'undisposed-finding',
    'undisposed-finding',
    'undisposed-finding'
  ])
  expect(undisposed.map((f) => f.message.split(' ')[0])).toEqual(['F-1', 'F-2', 'F-3', 'F-4'])
  expect(undisposed[1].message).toMatch(/D-7/)
  expect(undisposed[2].message).toMatch(/NG-9/)

  expect(lint('weak-contest.md').map((f) => [f.rule, f.message.split(' ')[0]])).toEqual([
    ['weak-contest', 'F-1'],
    ['weak-contest', 'F-2'],
    ['weak-contest', 'F-3']
  ])
  const gap = lint('comprehension-contest.md')
  expect(gap.map((f) => f.rule)).toEqual(['weak-contest'])
  expect(gap[0].message).toMatch(/comprehension/)

  const notRun = lint('not-run.md')
  expect(notRun.map((f) => f.rule)).toEqual(['reviewer-not-run'])
  expect(notRun[0].message).toMatch(/readiness/)
  // The line points at the reviewer's row.
  const notRunLines = readFileSync(path.join(CRITICS, 'not-run.md'), 'utf8').split('\n')
  expect(notRunLines[notRun[0].line - 1]).toMatch(/^\| readiness /)

  // A free-form critics.md (the one this feature's own spec carries) is not in the review shape:
  // it is reported as information, never as a finding.
  const legacy = parseCritics(
    readFileSync(path.join(REPO_ROOT, 'docs', 'specs', '2026-11-harnu-spec', 'critics.md'), 'utf8')
  )
  expect(legacy.structured).toBe(false)

  // The critics.md shape the skill documents is the shape the lint reads.
  const template = fences(reviewOf(realDocs().skill)).find((x) => /^## Reviewers$/m.test(x.body))
  expect(template, 'a fenced critics.md template').toBeDefined()
  const parsedTemplate = parseCritics(template!.body)
  expect(parsedTemplate.structured).toBe(true)
  expect(parsedTemplate.reviewers.length).toBeGreaterThan(0)
  expect(parsedTemplate.findings.length).toBeGreaterThan(0)
  expect(template!.body).toMatch(/model/)
  expect(template!.body).toMatch(/`CLAUDE\.md` may reach the reviewer/)

  // The CLI reads critics.md beside the spec, prints its findings and exits 1.
  for (const [name, rule, exit] of [
    ['clean.md', null, 0],
    ['undisposed.md', 'undisposed-finding', 1],
    ['weak-contest.md', 'weak-contest', 1],
    ['not-run.md', 'reviewer-not-run', 1]
  ] as const) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harnu-spec-critics-'))
    await fs.copyFile(path.join(CRITICS, 'spec.md'), path.join(dir, 'spec.md'))
    await fs.copyFile(path.join(CRITICS, name), path.join(dir, 'critics.md'))
    const r = spawnSync(process.execPath, [CHECKER, path.join(dir, 'spec.md')], {
      cwd: dir,
      env: { ...process.env, GATE_TRACKED_FILES: '' },
      encoding: 'utf8'
    })
    expect(r.status, `${name}: exit`).toBe(exit)
    if (rule) expect(r.stdout, name).toMatch(new RegExp(`critics\\.md:\\d+ \\[${rule}\\] `))
    else expect(r.stdout, name).toBe('')
  }
})

// ---- AC-37: the no-code check ------------------------------------------------------------------

const BUNDLE = {
  '<spec directory>': 'docs/specs/2026-11-07-badge',
  '<prd>': 'docs/prds/T900-badge.md',
  '<adr>': 'docs/adr/0900-badge.md',
  '<mockup folder>': 'docs/design/badge/'
}

/** Run the section's fenced check in a fresh repo; returns the paths it prints. */
function runNoCodeCheck(command: string, mode: 'stray' | 'clean' | 'rename'): string[] {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'harnu-spec-nocode-'))
  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'init.defaultBranch=main', ...args], {
      cwd: dir,
      encoding: 'utf8'
    }).trim()
  const write = (rel: string, text = 'x\n'): void => {
    execFileSync('mkdir', ['-p', path.dirname(path.join(dir, rel))])
    execFileSync('sh', ['-c', `printf '%s' "$1" > "$2"`, 'sh', text, path.join(dir, rel)])
  }
  git('init', '-q')
  write('README.md')
  write('src/app.ts')
  git('add', '-A')
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  write(`${BUNDLE['<spec directory>']}/spec.md`)
  write(`${BUNDLE['<spec directory>']}/critics.md`)
  write(BUNDLE['<prd>'])
  write(BUNDLE['<adr>'])
  write(`${BUNDLE['<mockup folder>']}screen-1.html`)
  write('.harnu/out/note.md')
  git('add', BUNDLE['<prd>'])
  if (mode === 'stray') {
    write('README.md', 'changed\n')
    write('src/stray.ts')
  }
  // A file moved INTO the bundle still deletes a path outside it; rename detection must not hide it.
  if (mode === 'rename') git('mv', 'src/app.ts', `${BUNDLE['<spec directory>']}/app.ts`)
  let cmd = command.replaceAll('<base>', base)
  for (const [k, v] of Object.entries(BUNDLE)) cmd = cmd.replaceAll(k, v)
  const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' })
  return r.stdout.split('\n').filter(Boolean)
}

function noCodeProblems({ skill }: Docs): string[] {
  const problems: string[] = []
  const sec = section(skill, /^## Before the approval question\s*$/)
  if (!sec) return ['no "## Before the approval question" section']
  const sh = fences(sec).find((x) => x.lang === 'sh' && /<base>/.test(x.body))
  if (!sh) return [...problems, 'no fenced shell check']
  const command = sh.body.trim()
  const withStray = runNoCodeCheck(command, 'stray')
  if (withStray.join(',') !== 'README.md,src/stray.ts')
    problems.push(`the check printed ${withStray.join(', ') || 'nothing'} for two stray paths`)
  const clean = runNoCodeCheck(command, 'clean')
  if (clean.length > 0) problems.push(`the check printed ${clean.join(', ')} for a clean bundle`)
  const renamed = runNoCodeCheck(command, 'rename')
  if (renamed.join(',') !== 'src/app.ts')
    problems.push(
      `the check printed ${renamed.join(', ') || 'nothing'} for a code file moved into the bundle`
    )

  const f = flat(sec)
  for (const part of ['spec directory', 'PRD', 'ADR', 'mockup folder'])
    if (!f.includes(part)) problems.push(`the bundle does not name the ${part}`)
  if (!/stop/i.test(f) || !/name every path/.test(f))
    problems.push('a path outside the bundle does not stop the skill, named')
  if (!/always runs/.test(f)) problems.push('the check does not always run (D-10)')
  if (!/`orchestrator_arm`/.test(f) || !/spawned for an agent/.test(f))
    problems.push('the guard is not armed in an agent-spawned session (D-10)')
  if (!toolByName('orchestrator_arm')) problems.push('orchestrator_arm is not a real verb')

  const steps = authoringSteps(skill)
  const approval = steps.find((s) => /^Approval question$/.test(s.label))
  if (!approval || !/^7\. \*\*Approval question\.\*\* Run the no-code check/.test(approval.text))
    problems.push('the approval step does not open with the no-code check')
  return problems
}

it('no-code check stops on a path outside the bundle', () => {
  expectCheck('noCode', noCodeProblems)
})

// ---- AC-38: dispositions on the Approve spec step -------------------------------------------

function dispositionProblems({ skill }: Docs): string[] {
  const review = reviewOf(skill)
  const payload = payloadWith(review, 'missionId')
  const problems = schemaProblems('mission_log', payload)
  if (payload && !('stepId' in payload)) problems.push('the mission_log payload has no stepId')
  if (payload && payload.kind !== 'decision') problems.push('the example kind is not decision')
  const f = flat(review)
  if (!/"Approve spec" step/.test(f)) problems.push('the log is not on the "Approve spec" step')
  if (!/one `mission_log`/.test(f)) problems.push('a disposition is not one mission_log')
  if (!/`kind: 'decision'`/.test(f) || !/`'surprise'`[^.]*changed the design/.test(f))
    problems.push('decision / surprise kinds are not stated')
  if (!/`Blocker`[^.]*open[^.]*the approval question is not asked/.test(f))
    problems.push('an open Blocker does not hold the approval question')
  return problems
}

it('dispositions are logged on the approve step and a blocker holds the question', () => {
  expectCheck('dispositions', dispositionProblems)
})

// ---- AC-39: resolved decisions in memory ------------------------------------------------------

function decisionProblems({ skill }: Docs): string[] {
  const review = reviewOf(skill)
  const payload = payloadWith(review, 'page')
  const problems = schemaProblems('memory_append', payload)
  if (payload) {
    if (payload.page !== 'decisions') problems.push('the page is not decisions')
    if (!Array.isArray(payload.watches) || payload.watches.length === 0)
      problems.push('no watches list')
  }
  const f = flat(review)
  if (!/one `memory_append` to `decisions`/.test(f))
    problems.push('a resolved D-n is not one memory_append to decisions')
  if (
    !/`watches` lists the literal directory prefix of each `files-may-touch` glob of the slices whose `gated-by:` names it/.test(
      f
    )
  )
    problems.push("watches is not the directory prefix of the gated slices' files-may-touch")
  if (!/single-word topics/.test(f)) problems.push('watches carries no single-word topics')

  // The worked example maps a glob to its literal directory prefix, and recall finds a file
  // under the glob through that prefix (recall matches literal paths and directory prefixes only).
  const pairs = [...f.matchAll(/`([^`\s]*\*[^`\s]*)` → `([^`\s]+\/)`/g)]
  if (pairs.length === 0) problems.push('no worked glob → directory-prefix example')
  for (const [, glob, prefix] of pairs) {
    if (prefix !== literalPrefix(glob)) problems.push(`${glob} → ${prefix} is not its prefix`)
    if (!recalled([prefix], sampleUnder(glob)))
      problems.push(`a watch on ${prefix} does not recall ${sampleUnder(glob)}`)
  }

  const watches = Array.isArray(payload?.watches) ? (payload!.watches as string[]) : []
  const pathWatches = watches.filter((w) => w.includes('/'))
  if (pathWatches.length === 0) problems.push('the example watches carry no path')
  for (const w of pathWatches)
    if (/[*?[\]{}]/.test(w))
      problems.push(`the example watch ${w} is a glob, which recall never matches`)
  if (!watches.some((w) => /^[A-Za-z0-9-]+$/.test(w)))
    problems.push('the example watches carry no single-word topic')
  for (const w of pathWatches) {
    const sample = w.endsWith('/') ? `${w}example.ts` : w
    if (!recalled(watches, sample)) problems.push(`the example watches do not recall ${sample}`)
  }
  return problems
}

/** The literal directory prefix of a glob: every segment before the first wildcard one. */
function literalPrefix(glob: string): string {
  const segs = glob.split('/')
  const first = segs.findIndex((x) => /[*?[\]{}]/.test(x))
  return first <= 0 ? '' : `${segs.slice(0, first).join('/')}/`
}

/** A concrete file the glob matches. */
const sampleUnder = (glob: string): string => glob.replace(/\*\*/g, 'x').replace(/\*/g, 'x')

/** True when a decisions entry watching `watches` is recalled by a mission scoped to `file`. */
function recalled(watches: string[], file: string): boolean {
  const content = [
    '# Decisions',
    '',
    'D-1 · Which storage? · chosen: file · 2026-11-07',
    `> entry: e-0000abcd · valid_from=2026-11-07 · watches=${watches.join(',')}`,
    '> provenance: test',
    ''
  ].join('\n')
  return recallEntries([{ page: 'decisions', content }], { paths: [file], topics: [] }).length > 0
}

it('resolved decisions land in memory with watches', () => {
  expectCheck('decisions', decisionProblems)
})

// ---- T674: the targeted re-check, one fix pass per round, no Nits ------------------------------

/** The paragraph of `md` that starts with `lead` (up to the next blank line), flattened. */
function paragraph(md: string, lead: string): string {
  const lines = md.split('\n')
  const start = lines.findIndex((l) => l.startsWith(lead))
  if (start === -1) return ''
  const out: string[] = []
  for (let i = start; i < lines.length && lines[i].trim() !== ''; i++) out.push(lines[i])
  return flat(out.join('\n'))
}

function recheckWhenProblems({ skill }: Docs): string[] {
  const problems: string[] = []
  const f = flat(reviewOf(skill))
  if (!/A stage's reviewers never re-run after a round that ran/.test(f))
    problems.push('a stage may re-run its reviewers after a round that ran')
  if (!/a `not run` reviewer is retried/.test(f)) problems.push('a not-run reviewer is not retried')
  if (!/an operator's change re-runs the stage it touches as a new round/.test(f))
    problems.push("an operator's change does not re-run its stage as a new round")
  if (
    !/Each stage round gets one re-check, before the next stage starts \(for stage 3, before the approval question\), only when it raised a `Blocker` with disposition `fix`/.test(
      f
    )
  )
    problems.push('the re-check is not bound to a fixed Blocker, before the next stage')
  if (!/One re-review per stage: the targeted re-check/.test(f))
    problems.push('"one re-review per stage" does not mean the re-check')
  if (!/the Sub-agents column plus one re-check per stage round/.test(f))
    problems.push('the worst case is not the column plus one re-check per stage round')
  if (!/a re-check is a new row/.test(f)) problems.push('a re-check is not a new row')
  if (/twice the column/.test(f)) problems.push('the old worst case is still stated')
  return problems
}

it('a stage is re-checked only after a fixed Blocker', () => {
  expectCheck('recheckWhen', recheckWhenProblems)
})

function recheckFenceProblems({ skill, recheck }: Docs): string[] {
  const problems: string[] = []
  const review = reviewOf(skill)
  const f = flat(review)
  const row = personaTable(review).get('re-check')
  if (!row || row.persona !== 'agents/recheck.md') problems.push('no re-check persona row')
  if (row && row.reading !== 'critics.md, plus the PRD and ADR the tier carries')
    problems.push(`the re-check reading list is ${row.reading}`)
  if (
    !/The prompt carries absolute paths and nothing else; the re-check fence adds only its `Stage:` and `Findings:` lines\./.test(
      f
    )
  )
    problems.push('the spawning sentence does not bound the re-check fence')
  const spawns = fences(review).filter((x) => /^Persona: /m.test(x.body))
  const keysOf = (body: string): string =>
    body
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => /^([A-Za-z ]+): /.exec(l)?.[1])
      .join(',')
  if (spawns.length !== 2) problems.push(`${spawns.length} spawn fences, not two`)
  else {
    if (keysOf(spawns[0].body) !== 'Persona,Spec,Reading list')
      problems.push('the generic fence changed')
    if (keysOf(spawns[1].body) !== 'Persona,Spec,Reading list,Stage,Findings')
      problems.push(`the re-check fence lines are ${keysOf(spawns[1].body)}`)
    if (!/^Persona: <absolute path of agents\/recheck\.md>$/m.test(spawns[1].body))
      problems.push('the re-check fence does not name agents/recheck.md')
    if (!/^Reading list: <absolute path of critics\.md>/m.test(spawns[1].body))
      problems.push('the re-check fence does not hand critics.md')
    if (
      !/^Stage: <n>$/m.test(spawns[1].body) ||
      !/^Findings: <first id>-<last id>$/m.test(spawns[1].body)
    )
      problems.push('the re-check fence does not carry Stage and Findings')
  }
  if (!/`recheck-<n>`/.test(f) || !/the stage round plus one/.test(f))
    problems.push('the re-check is not one recheck-<n> row, its round the stage round plus one')
  if (!/becomes a Findings row under that name/.test(f))
    problems.push("the re-check's open and new Blockers do not become Findings rows")

  // The persona: the stage map, the scope, the two tables.
  const map = new Map<string, string>()
  for (const l of recheck.split('\n')) {
    const m = /^\| ([123]) +\| ([^|]+?) +\|$/.exec(l)
    if (m) map.set(m[1], m[2])
  }
  if (map.get('1') !== 'comprehension') problems.push('stage 1 is not comprehension')
  if (map.get('2') !== 'critic, overhead, traceability')
    problems.push('stage 2 is not critic, overhead, traceability')
  if (map.get('3') !== 'readiness') problems.push('stage 3 is not readiness')
  const r = flat(recheck)
  if (
    !/only the rows of that range whose severity is `Blocker` and whose disposition is `fix`/.test(
      r
    )
  )
    problems.push('the re-check does not read only the fixed Blockers of its range')
  if (!/`resolved`, or `open`/.test(r)) problems.push('the verdicts are not resolved / open')
  if (!/Raise a new finding only when a passage a `fix` changed/.test(r))
    problems.push('a new finding is not bound to a changed passage')
  const tables = (fences(section(recheck, /^## Output\s*$/))[0]?.body ?? '')
    .split('\n')
    .filter((l) => /^\| (id|severity) /.test(l))
    .map((l) => cells(l).join(','))
  if (tables.join(' / ') !== 'id,verdict,where / severity,where,finding,what would fix it')
    problems.push(`the re-check output tables are ${tables.join(' / ')}`)
  return problems
}

it('the re-check is targeted and has its own fence', () => {
  expectCheck('recheckFence', recheckFenceProblems)
})

const ROUND_NOTE =
  '<reviewer names, comma-separated> round <r>: F-<a>–F-<b>, <k> fix, <k> contest, <k> escalate, <k> decline; see critics.md'

function roundProblems({ skill }: Docs): string[] {
  const problems: string[] = []
  const review = reviewOf(skill)
  const lines = review.split('\n')
  const start = lines.findIndex((l) => l.startsWith('**One round, one fix pass.**'))
  if (start === -1) return ['no "One round, one fix pass" paragraph']
  if (!/After a round \(a stage's reviewers, or a re-check\)/.test(lines[start]))
    problems.push('the round is not defined as a stage or a re-check')
  const items: string[] = []
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].trim() === '' && items.length > 0) break
    const m = /^\d+\. (.*)$/.exec(lines[i])
    if (m) items.push(m[1])
  }
  const want = [
    /^write every disposition to `critics\.md` at once, one line per finding, no prose/,
    /^escalate each finding whose fix begins `Decision:`/,
    /^log the round with one `mission_log` \(none outside Harnu\)/,
    /^apply every `fix` in one pass/,
    /^fill each `fix` row's evidence with the file and the section or AC id it changed/,
    /^run `check` once, re-running until clean/
  ]
  if (items.length !== want.length || !want.every((re, i) => re.test(items[i])))
    problems.push(`the round runs: ${items.join(' | ')}`)
  const f = flat(review)
  if (!/`check` runs again before the approval question only if something changed/.test(f))
    problems.push('check re-runs before the approval question even when nothing changed')
  const rec = paragraph(review, '**Recording.**')
  if (!/Each round is one `mission_log`/.test(rec)) problems.push('a round is not one mission_log')
  if (!rec.includes(`\`${ROUND_NOTE}\``)) problems.push('the round note format is not stated')
  if (!/`'surprise'` when a finding changed the design/.test(rec))
    problems.push('the surprise kind is not tied to a design change')
  const note = String(payloadWith(review, 'missionId')?.note ?? '')
  const noteRe =
    /^[a-z-]+(?:, [a-z-]+)* round \d+: F-\d+–F-\d+, (\d+) fix, (\d+) contest, (\d+) escalate, (\d+) decline; see critics\.md$/
  const m = noteRe.exec(note)
  if (!m) problems.push(`the example note "${note}" is not in the round format`)
  else {
    const [, a, b] = /F-(\d+)–F-(\d+)/.exec(note)!.map(Number)
    const total = m
      .slice(1)
      .map(Number)
      .reduce((x, y) => x + y, 0)
    if (total !== b - a + 1) problems.push('the example counts do not add up to its range')
  }
  return problems
}

it('one fix pass and one check per round', () => {
  expectCheck('roundOrder', roundProblems)
})

function blockerCloseProblems({ skill }: Docs): string[] {
  const problems: string[] = []
  const review = reviewOf(skill)
  const p = paragraph(review, 'A `Blocker` closes when')
  const want =
    "A `Blocker` closes when its disposition is written: `fix` with its evidence, `contest`, or `escalate D-n`. A re-check's Findings row is never sent to a reviewer again. While a `Blocker` is open, the approval question is not asked."
  if (p !== want) problems.push(`the Blocker paragraph reads: ${p || '(missing)'}`)
  if (/no longer raises it/.test(flat(review)))
    problems.push('a fixed Blocker still waits on a re-review')
  return problems
}

it('a Blocker after the re-check is closed without a third review', () => {
  expectCheck('blockerClose', blockerCloseProblems)
})

function severityProblems(docs: Docs): string[] {
  const problems: string[] = []
  for (const p of PERSONAS) {
    const output = section(docs[p], /^## Output\s*$/)
    const prose = output.split(/^\s*```/m)[0]
    const defined = ['Blocker', 'Major', 'Nit', 'Minor'].filter((sev) =>
      new RegExp(`^- \`${sev}\` —`, 'm').test(prose)
    )
    const want = p === 'recheck' ? ['Blocker'] : ['Blocker', 'Major']
    if (defined.join(',') !== want.join(','))
      problems.push(`${p}: defines ${defined.join(', ')}, not ${want.join(', ')}`)
    if (/`Nit`/.test(docs[p])) problems.push(`${p}: still names Nit`)
    if (!flat(prose).includes('A finding that changes nothing built is not reported.'))
      problems.push(`${p}: does not drop findings that change nothing built`)
  }
  return problems
}

it('personas define Blocker and Major only', () => {
  expectCheck('severities', severityProblems)
})

it("critics lint keeps each stage's re-check apart", () => {
  const found = lint('recheck-not-run.md')
  expect(found.map((f) => f.rule)).toEqual(['reviewer-not-run'])
  expect(found[0].message).toMatch(/reviewer recheck-1 did not run/)
  const lines = readFileSync(path.join(CRITICS, 'recheck-not-run.md'), 'utf8').split('\n')
  expect(lines[found[0].line - 1]).toMatch(/^\| recheck-1 /)
  // recheck-3 ran in the same round number: it neither hides recheck-1 nor is reported itself.
  expect(lines.some((l) => /^\| recheck-3 +\| 2 +\| .* ran /.test(l))).toBe(true)
})

// ---- T674 delta: the re-check stays narrow --------------------------------------------------------

/** Sentences of a text (clauses split at `.`, `;` and `:`), whitespace collapsed. */
const sentencesOf = (text: string): string[] =>
  flat(text)
    .split(/(?<=[.;:])\s+/)
    .map((s) => s.trim())
    .filter(Boolean)

/** A clause that widens the re-check past the fixed Blockers of its range. */
const WIDENING =
  /rest of the spec|whole spec|entire spec|every (?:slice|AC|finding|row|section|non-goal)|all (?:slices|ACs|findings|rows|sections|non-goals)|other rows|any (?:finding|row|slice|section)|`Major`|`Nit`/i
/** A clause that is a ban, not an instruction. */
const NEGATED = /\b(?:never|not|no|nothing)\b/i

function recheckScopeProblems({ recheck }: Docs): string[] {
  const problems: string[] = []
  const task = section(recheck, /^## Your task\s*$/)
  if (!task) return ['agents/recheck.md has no "## Your task" section']
  const f = flat(task)
  if (
    !/only the rows of that range whose severity is `Blocker` and whose disposition is `fix`/.test(
      f
    )
  )
    problems.push('the re-check is not scoped to the fixed Blockers of its range')
  if (!/never review the rest of the spec/.test(f))
    problems.push('the re-check is not told to leave the rest of the spec alone')
  // Every instruction of the task, the stage map excepted, stays inside that range: a clause
  // that widens it is a problem unless it is itself a ban.
  const prose = task
    .split('\n')
    .filter((l) => !l.startsWith('|'))
    .join('\n')
  for (const s of sentencesOf(prose))
    if (WIDENING.test(s) && !NEGATED.test(s)) problems.push(`the re-check is widened: "${s}"`)
  return problems
}

it('the re-check reviews only the fixed Blockers of its range', () => {
  expectCheck('recheckScope', recheckScopeProblems)
})

/** The read-only mandate every persona opens with, each part a ban. */
const MANDATE = [
  'Read only the files your prompt names',
  'and nothing else',
  'no other file',
  'no `git log`',
  'no project memory',
  'no search',
  'Change nothing'
]
/** Words that would grant a Goldfish more than its fence hands it. */
const GRANT = /\b(?:you may|you can|feel free|allowed to|is allowed|are allowed|any file)\b/i

function fenceProblems(docs: Docs): string[] {
  const problems: string[] = []
  for (const p of PERSONAS) {
    const text = docs[p]
    const open = flat(opening(text))
    for (const part of MANDATE)
      if (!open.includes(part)) problems.push(`${p}: the opening lost "${part}"`)
    const all = flat(text)
    // `git log` and search appear only as bans, wherever they appear in the persona.
    const gitLog = all.match(/`git log`/g)?.length ?? 0
    const gitLogBanned = all.match(/\bno `git log`/g)?.length ?? 0
    if (gitLog !== gitLogBanned) problems.push(`${p}: \`git log\` is named outside its ban`)
    const search = all.match(/\bsearch(?:es|ing)?\b/gi)?.length ?? 0
    const searchBanned = all.match(/\bno search\b/gi)?.length ?? 0
    if (search !== searchBanned) problems.push(`${p}: search is named outside its ban`)
    for (const s of sentencesOf(text)) if (GRANT.test(s)) problems.push(`${p}: grants "${s}"`)
  }
  return problems
}

it('every persona, the re-check included, reads only what its fence hands it', () => {
  expectCheck('fence', fenceProblems)
})

// ---- T674 candidate v3: batched round, handoff, concrete elicitation ---------------------------

const HANDOFF = path.join(FIXTURES, 'handoff')
const handoffSpec = parseSpec(readFileSync(path.join(HANDOFF, 'spec.md'), 'utf8'))
const lintHandoff = (name: string | null): { line: number; rule: string; message: string }[] =>
  checkHandoff(
    name === null ? null : parseHandoff(readFileSync(path.join(HANDOFF, name), 'utf8')),
    handoffSpec
  )

it('a Decision: finding marked fix is reported until it is escalated', () => {
  const found = lint('decision-fix.md')
  expect(found.map((f) => [f.rule, f.message.split(' ')[0]])).toEqual([
    ['decision-not-escalated', 'F-1']
  ])
  // Escalated with a D-n the spec has, or a plain finding marked fix, is fine.
  expect(lint('clean.md')).toEqual([])
})

it('the handoff keeps every resolved operator answer, and the lint says which one is lost', async () => {
  expect(lintHandoff('handoff-clean.md')).toEqual([])
  expect(
    lintHandoff('handoff-missing-answer.md').map((f) => [f.rule, f.message.split(' ')[0]])
  ).toEqual([['handoff-missing-answer', 'D-2']])
  expect(lintHandoff('handoff-empty-answer.md').map((f) => f.rule)).toEqual([
    'handoff-missing-answer'
  ])
  expect(lintHandoff('handoff-unknown-decision.md').map((f) => f.rule)).toEqual([
    'handoff-unknown-decision'
  ])
  expect(lintHandoff('handoff-bad-pointer.md').map((f) => f.rule)).toEqual(['handoff-bad-pointer'])
  expect(lintHandoff(null).map((f) => f.rule)).toEqual(['handoff-missing'])
  // A spec with no resolved decision has no answer to lose.
  expect(checkHandoff(null, fixtureSpec)).toEqual([])

  // The CLI runs the lint once a critics.md sits beside the spec.
  for (const [handoff, rule, exit] of [
    ['handoff-clean.md', null, 0],
    ['handoff-missing-answer.md', 'handoff-missing-answer', 1],
    ['handoff-bad-pointer.md', 'handoff-bad-pointer', 1],
    [null, 'handoff-missing', 1]
  ] as const) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harnu-spec-handoff-'))
    await fs.copyFile(path.join(HANDOFF, 'spec.md'), path.join(dir, 'spec.md'))
    await fs.copyFile(path.join(HANDOFF, 'critics.md'), path.join(dir, 'critics.md'))
    if (handoff) await fs.copyFile(path.join(HANDOFF, handoff), path.join(dir, 'handoff.md'))
    const r = spawnSync(process.execPath, [CHECKER, path.join(dir, 'spec.md')], {
      cwd: dir,
      env: { ...process.env, GATE_TRACKED_FILES: '' },
      encoding: 'utf8'
    })
    expect(r.status, `${handoff}: exit`).toBe(exit)
    if (rule) expect(r.stdout, String(handoff)).toMatch(new RegExp(`\\[${rule}\\] `))
    else expect(r.stdout, String(handoff)).toBe('')
  }

  // The handoff shape the skill's reference documents is the shape the lint reads.
  const ref = readFileSync(path.join(SKILL_DIR, 'references', 'review-loop.md'), 'utf8')
  const shape = fences(ref).find((x) => /^## Operator answers$/m.test(x.body))
  expect(shape, 'a fenced handoff.md template').toBeDefined()
  const parsed = parseHandoff(shape!.body)
  expect(parsed.answers.map((a) => a.id)).toEqual(['D-1'])
  expect(parsed.sources).toHaveLength(1)
  expect(lintHandoff(null)).not.toEqual([])
})

/** The three generic changes of T674 candidate v3, as the texts state them. */
function v3Problems(texts: { skill: string; loop: string; elicit: string }): string[] {
  const problems: string[] = []
  const skill = flat(texts.skill)
  const loop = flat(texts.loop)
  const elicit = flat(texts.elicit)
  // A: one batch per round.
  if (!/read every report of it together/.test(skill))
    problems.push('A: reports are not read together')
  if (
    !/escalate each finding whose fix begins `Decision:`[^;]*before any patch: it is never batched/.test(
      skill
    )
  )
    problems.push('A: a behaviour-changing finding may be batched silently')
  if (!/Apply every accepted `fix` to the spec in a single pass/.test(loop))
    problems.push('A: fixes are not applied in one pass')
  if (!/Run `check` once after the pass/.test(loop))
    problems.push('A: check is not run once per pass')
  // B: the handoff.
  if (!/write `handoff\.md` first/i.test(skill)) problems.push('B: no handoff before the review')
  if (!/references\/review-loop\.md/.test(skill))
    problems.push('B: SKILL.md does not point to the loop reference')
  if (!/operator's answer verbatim/.test(loop)) problems.push('B: answers are not kept verbatim')
  if (!/`path:line` pointers/.test(loop)) problems.push('B: sources are not pointers')
  for (const rule of ['handoff-missing-answer', 'handoff-unknown-decision', 'handoff-bad-pointer'])
    if (!loop.includes(rule)) problems.push(`B: the reference does not name ${rule}`)
  // C: concrete behaviour, then a play-back.
  if (!/references\/elicitation\.md/.test(skill))
    problems.push('C: SKILL.md does not point to the elicitation reference')
  if (!/one concrete invocation/i.test(elicit)) problems.push('C: no concrete invocation')
  for (const axis of [
    /input mode and source of a value/,
    /Sibling and nested entry points/,
    /Error and abort paths/,
    /Output streams/
  ])
    if (!axis.test(elicit)) problems.push(`C: the axis ${axis} is missing`)
  if (!/becomes a D-n row in the same turn/.test(elicit))
    problems.push('C: volunteered constraints are not recorded at once')
  if (!/one message: a short numbered list/.test(elicit))
    problems.push('C: no single numbered play-back')
  if (!/names no library, tool or kind of problem/.test(elicit))
    problems.push('C: the method is not stated as generic')
  return problems
}

it('the skill batches a round, writes a handoff and plays behaviour back', () => {
  const read = (rel: string): string => readFileSync(path.join(SKILL_DIR, rel), 'utf8')
  const real = {
    skill: read('SKILL.md'),
    loop: read('references/review-loop.md'),
    elicit: read('references/elicitation.md')
  }
  expect(v3Problems(real)).toEqual([])
  const faults: [keyof typeof real, string, string][] = [
    ['skill', 'read every report of it together', 'read the first report'],
    ['skill', 'before any patch: it is never batched', 'before any patch'],
    [
      'loop',
      'Apply every accepted `fix` to the spec in a single pass',
      'Apply each fix as it comes'
    ],
    ['loop', 'Run `check` once after the pass', 'Run `check` after every fix'],
    ['skill', 'Write `handoff.md` first', 'Skip the handoff'],
    ['loop', "the operator's answer verbatim", 'a summary of the answer'],
    ['loop', '`path:line` pointers', 'links'],
    ['loop', 'handoff-bad-pointer', 'handoff-other'],
    ['skill', 'references/elicitation.md', 'the questions below'],
    ['elicit', 'One concrete invocation', 'A list of questions'],
    ['elicit', 'Output streams', 'Output'],
    ['elicit', 'becomes a D-n row in the same turn', 'is written later'],
    ['elicit', 'one message: a short numbered list', 'many messages'],
    ['elicit', 'names no library, tool or kind of problem', 'is built for one tool']
  ]
  for (const [target, find, replace] of faults) {
    const text = flat(real[target])
    const mutated = { ...real, [target]: text.replace(find, replace) }
    expect(text.includes(find), `fault anchor present: ${find}`).toBe(true)
    expect(v3Problems(mutated), `fault should fail: ${find}`).not.toEqual([])
  }
})
