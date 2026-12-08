/**
 * T601 S-4 (card T668), AC-15 — three recorded authoring runs of the `spec` skill.
 *
 * Each run under `tests/fixtures/spec-skill/authoring/runs/<name>/` is one session that followed
 * the skill's Medium-and-up procedure on one recorded input: a brainstorm, a scope-task report
 * and a PRD. A run commits its input (`input.md`), its session note (`session.md`) and what it
 * wrote, as a repo tree under `repo/` (the spec at `docs/specs/YYYY-MM-DD-<slug>/spec.md`, and for
 * a Complex run the PRD and ADR at their tracked paths). `run.json` names the files and how the
 * input lists its requests.
 *
 * The proof is the real checker on the real output: each `repo/` tree is copied into a fresh git
 * repo, every file is added (so the header paths are tracked as they would be in the PR), and the
 * vendored `spec-check.mjs` must exit 0 with no finding. The session note must record exactly one
 * checker run and that it was clean, so "first run" is what was recorded, not what was re-tried.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, promises as fs, readdirSync, readFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { expect, it } from 'vitest'

import { parseSpec } from '../resources/skills/skills/spec/scripts/spec-check-core.mjs'
import { parseHeader } from '../resources/skills/skills/spec/scripts/spec-gate-core.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..')
const CHECKER = path.join(
  REPO_ROOT,
  'resources',
  'skills',
  'skills',
  'spec',
  'scripts',
  'spec-check.mjs'
)
const RUNS = path.join(REPO_ROOT, 'tests', 'fixtures', 'spec-skill', 'authoring', 'runs')

interface Run {
  kind: 'brainstorm' | 'scope-task' | 'prd'
  input: string
  session: string
  spec: string
  tier: 'medium' | 'large' | 'complex'
  requests: { heading: string; item: string }
}

const runs = (): { name: string; dir: string; run: Run }[] =>
  existsSync(RUNS)
    ? readdirSync(RUNS, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => {
          const dir = path.join(RUNS, e.name)
          const run = JSON.parse(readFileSync(path.join(dir, 'run.json'), 'utf8')) as Run
          return { name: e.name, dir, run }
        })
    : []

/** The lines of the `## <heading>` section of a markdown text. */
function sectionLines(md: string, heading: string): string[] {
  const lines = md.split('\n')
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`)
  if (start === -1) return []
  const out: string[] = []
  for (let i = start + 1; i < lines.length && !/^## /.test(lines[i]); i++) out.push(lines[i])
  return out
}

/** Copy `repo/` into a fresh git repo with every file added, and run the checker there. */
async function checkInFreshRepo(
  repoDir: string,
  spec: string
): Promise<ReturnType<typeof spawnSync>> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'harnu-spec-authoring-'))
  await fs.cp(repoDir, tmp, { recursive: true })
  const git = (...args: string[]): void => {
    execFileSync('git', ['-c', 'init.defaultBranch=main', ...args], { cwd: tmp, stdio: 'ignore' })
  }
  git('init', '-q')
  git('add', '-A')
  const env = { ...process.env }
  delete env.GATE_TRACKED_FILES
  return spawnSync(process.execPath, [CHECKER, spec], { cwd: tmp, env, encoding: 'utf8' })
}

it('recorded authoring runs pass the gate and the checks', async () => {
  const all = runs()
  expect(all.map((r) => r.run.kind).sort()).toEqual(['brainstorm', 'prd', 'scope-task'])

  for (const { name, dir, run } of all) {
    const where = `run ${name}`
    // The input, the session note and the spec are committed.
    for (const f of [run.input, run.session, path.join('repo', run.spec)]) {
      expect(existsSync(path.join(dir, f)), `${where}: ${f} is committed`).toBe(true)
    }
    expect(run.spec, `${where}: the spec path`).toMatch(
      /^docs\/specs\/\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\/spec\.md$/
    )

    // At least as many atoms as the input lists requests.
    const input = readFileSync(path.join(dir, run.input), 'utf8')
    const item = new RegExp(run.requests.item)
    const requests = sectionLines(input, run.requests.heading).filter((l) => item.test(l))
    expect(requests.length, `${where}: the input lists its requests`).toBeGreaterThan(0)
    const specText = readFileSync(path.join(dir, 'repo', run.spec), 'utf8')
    const parsed = parseSpec(specText)
    expect(parsed.atoms.length, `${where}: atoms vs requests`).toBeGreaterThanOrEqual(
      requests.length
    )

    // The tier the run chose, still a draft at hand-over.
    const header = parseHeader(specText).header
    expect(header?.tier, `${where}: tier`).toBe(run.tier)
    expect(header?.status, `${where}: status`).toBe('draft')

    // The real checker, in a fresh repo holding only what the run wrote: clean.
    const result = await checkInFreshRepo(path.join(dir, 'repo'), run.spec)
    expect(result.stdout, `${where}: checker findings`).toBe('')
    expect(result.status, `${where}: checker exit`).toBe(0)

    // The same run with one uncited atom added must fail, so a checker that stopped looking
    // could not pass the line above.
    const defective = path.join(
      await fs.mkdtemp(path.join(os.tmpdir(), 'harnu-spec-defect-')),
      'repo'
    )
    await fs.cp(path.join(dir, 'repo'), defective, { recursive: true })
    await fs.writeFile(
      path.join(defective, run.spec),
      specText.replace(/^(- R-1 .*)$/m, '$1\n- R-99 An atom no AC, non-goal or decision cites.'),
      'utf8'
    )
    const failed = await checkInFreshRepo(defective, run.spec)
    expect(failed.status, `${where}: defective exit`).toBe(1)
    expect(failed.stdout, `${where}: defective finding`).toMatch(/\[uncovered-atom\] .*R-99/)

    // The session note: the triage answer names the tier, facts come before decisions, and the
    // checker ran exactly once, clean.
    const session = readFileSync(path.join(dir, run.session), 'utf8')
    const tierWord = run.tier[0].toUpperCase() + run.tier.slice(1)
    expect(session, `${where}: triage answer`).toMatch(
      new RegExp(`^Door: .+ · Tier: ${tierWord} — .+\\.`, 'm')
    )
    const order = ['## Triage', '## Facts', '## Decisions', '## Check'].map((h) =>
      session.split('\n').findIndex((l) => l.trim() === h)
    )
    expect(
      order.every((i) => i !== -1),
      `${where}: session headings ${order}`
    ).toBe(true)
    expect(
      [...order].sort((a, b) => a - b),
      `${where}: session order`
    ).toEqual(order)
    const runsOfChecker = session.split('\n').filter((l) => /^\$ node .*spec-check\.mjs /.test(l))
    expect(runsOfChecker, `${where}: checker runs recorded`).toEqual([
      `$ node <skill directory>/scripts/spec-check.mjs ${run.spec}`
    ])
    expect(sectionLines(session, 'Check').join('\n'), `${where}: first run clean`).toContain(
      `spec-check: ${run.spec} is clean`
    )

    // A Complex run carries its PRD (and ADR, when it records one) at tracked paths it wrote.
    if (run.tier === 'complex') {
      expect(header?.prd, `${where}: prd`).toMatch(/^docs\/prds\/[A-Z]+\d+-[a-z0-9-]+\.md$/)
      for (const field of ['prd', 'adr', 'mockup'] as const) {
        const p = header?.[field]
        if (p) expect(existsSync(path.join(dir, 'repo', p)), `${where}: ${field} ${p}`).toBe(true)
      }
    }
  }
})

// ---- T674 S-1: the non-goal and output-AC rules of the authoring procedure ---------------------

const SKILL_DIR = path.join(REPO_ROOT, 'resources', 'skills', 'skills', 'spec')

interface RuleDocs {
  skill: string
  repoTemplate: string
  skillTemplate: string
}

const ruleDocs = (): RuleDocs => ({
  skill: readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8'),
  repoTemplate: readFileSync(path.join(REPO_ROOT, 'docs', 'specs', 'TEMPLATE.md'), 'utf8'),
  skillTemplate: readFileSync(path.join(SKILL_DIR, 'TEMPLATE.md'), 'utf8')
})

const flatten = (s: string): string => s.replace(/\s+/g, ' ')

/** The text of numbered authoring step `label` (`N. **Label.** …` and its indented lines). */
function authoringStep(skill: string, label: string): string {
  const lines = skill.split('\n')
  const start = lines.findIndex((l) => new RegExp(`^\\d+\\. \\*\\*${label}\\.\\*\\*`).test(l))
  if (start === -1) return ''
  const out = [lines[start]]
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s+\S/.test(lines[i]) || lines[i].trim() === '') out.push(lines[i])
    else break
  }
  return flatten(out.join('\n'))
}

/** From the `**Dispositions.**` paragraph up to the fenced critics.md template that follows it. */
function dispositions(skill: string): string {
  const start = skill.indexOf('**Dispositions.**')
  if (start === -1) return ''
  const end = skill.indexOf('```', start)
  return flatten(skill.slice(start, end === -1 ? undefined : end))
}

const NARROWS =
  'narrows a slice when it states what a shipped slice does or does not do for an input, mode, flag, error or entry point'

function nonGoalProblems(d: RuleDocs): string[] {
  const problems: string[] = []
  const places: [string, string][] = [
    ['the Decisions step', authoringStep(d.skill, 'Decisions, one at a time')],
    ['the Dispositions paragraph', dispositions(d.skill)],
    ['docs/specs/TEMPLATE.md', flatten(d.repoTemplate)],
    ['the skill TEMPLATE.md', flatten(d.skillTemplate)]
  ]
  for (const [where, text] of places) {
    if (!text) {
      problems.push(`${where} is missing`)
      continue
    }
    // Item 6: a narrowing non-goal never settles a decision.
    if (!text.includes(NARROWS)) problems.push(`${where}: no narrowing definition`)
    if (!/becomes a D-n first/.test(text)) problems.push(`${where}: it does not become a D-n first`)
    if (!/the non-goal names that D-n in its own sentence/.test(text))
      problems.push(`${where}: the non-goal does not name its D-n`)
    // Item 7: siblings.
    if (
      !/A D-n asked about one entry point gives each sibling entry point its value, or says "same as <sibling>"/.test(
        text
      )
    )
      problems.push(`${where}: no sibling rule`)
  }
  const [decisions, disp, repoT] = places.map(([, t]) => t)
  if (!/same `harnu:one-by-one` pass with every other D-n/.test(decisions))
    problems.push('the Decisions step adds a round trip')
  if (!/`escalate D-n`, asked in the same `harnu:one-by-one` pass/.test(disp))
    problems.push('a finding is not escalated in the same one-by-one pass')
  if (!/`decline NG-n` stays only for a finding about something no slice ships/.test(disp))
    problems.push('decline NG-n is not limited to what no slice ships')
  if (!/an open D-n passes, since its slice is gated until the operator answers it/.test(disp))
    problems.push('an open D-n does not pass readiness')
  if (!/`decline NG-n` stays only for a finding about something no slice ships/.test(repoT))
    problems.push('the template does not limit decline NG-n')
  if (
    !/A sibling entry point is another command, flag, endpoint or function through which a user reaches the same behaviour/.test(
      repoT
    )
  )
    problems.push('the template does not define a sibling entry point')
  return problems
}

function outputAcProblems(d: RuleDocs): string[] {
  const step = authoringStep(d.skill, 'Write the bundle')
  if (!step) return ['no "Write the bundle" step']
  const want =
    'An AC about printed or returned text names the stream, the match mode (equals, contains, starts with, ends with) and what else the run emits (progress, banners, warnings, blank lines), unless the match mode is unaffected by that other output, as `contains` is.'
  return step.includes(want) ? [] : ['the Write-the-bundle step does not frame output ACs']
}

type Mut = { target: keyof RuleDocs; find: string; replace: string; why: string }

function expectRule(check: (d: RuleDocs) => string[], mutations: Mut[]): void {
  const docs = ruleDocs()
  expect(check(docs)).toEqual([])
  for (const m of mutations) {
    const text = docs[m.target]
    expect(text.includes(m.find), `anchor: ${m.find}`).toBe(true)
    const mutated = { ...docs, [m.target]: text.replace(m.find, m.replace) }
    expect(check(mutated), `mutation should fail: ${m.why}`).not.toEqual([])
  }
}

it('a non-goal never settles a decision', () => {
  expectRule(nonGoalProblems, [
    {
      target: 'skill',
      find: 'that way becomes a D-n first, asked',
      replace: 'that way is written as a non-goal, asked',
      why: 'an open question becomes a D-n first'
    },
    {
      target: 'skill',
      find: '`decline NG-n` stays only for a finding about something no slice ships.',
      replace: '`decline NG-n` closes any finding.',
      why: 'decline NG-n only for what no slice ships'
    },
    {
      target: 'skill',
      find: 'escalate D-n`, asked in the same',
      replace: 'escalate D-n`, asked in a later',
      why: 'no extra round trip'
    },
    {
      target: 'skillTemplate',
      find: 'and the non-goal names that D-n in its',
      replace: 'and the non-goal may name that D-n in its',
      why: 'the skill template carries the rule'
    },
    {
      target: 'repoTemplate',
      find: 'A D-n asked about one entry point gives each sibling entry point its value',
      replace: 'A D-n asked about one entry point gives its value',
      why: 'the repo template carries the sibling rule'
    }
  ])
})

it('an output AC names its framing', () => {
  expectRule(outputAcProblems, [
    {
      target: 'skill',
      find: 'starts\n   with, ends with',
      replace: 'starts\n   with',
      why: 'every match mode is listed'
    },
    {
      target: 'skill',
      find: 'unless the match mode is unaffected by that other output, as `contains` is.',
      replace: 'always.',
      why: 'the contains exemption is stated'
    }
  ])
})

// ---- T674 delta: neither template lets a non-goal settle a decision -----------------------------

/** The `NG-n` entry of the template's conventions comment (up to the `existing:` entry). */
function ngConvention(template: string): string {
  const lines = template.split('\n')
  const start = lines.findIndex((l) => /^ {2}NG-n\s/.test(l))
  if (start === -1) return ''
  const out: string[] = []
  for (let i = start; i < lines.length && !/^ {2}existing:/.test(lines[i]); i++) out.push(lines[i])
  return flatten(out.join('\n'))
}

/** The template's `## Open decisions` section, up to the next `## ` heading. */
function openDecisions(template: string): string {
  const lines = template.split('\n')
  const start = lines.findIndex((l) => l.trim() === '## Open decisions')
  if (start === -1) return ''
  const out: string[] = []
  for (let i = start; i < lines.length && (i === start || !/^## /.test(lines[i])); i++)
    out.push(lines[i])
  return out.join('\n')
}

/** A sentence that lets a non-goal close, settle or answer what an operator should decide. */
const SETTLES =
  /non-goal[^.]*\b(?:may|can|might|could)\b[^.]*\b(?:settle|close|decide|answer|resolve|stand in)|\b(?:settle|close|decide|answer|resolve)[^.]*\bwith (?:a|an) (?:non-goal|`?NG-n`?)/i

function templateNonGoalProblems(d: RuleDocs): string[] {
  const problems: string[] = []
  for (const [where, text] of [
    ['docs/specs/TEMPLATE.md', d.repoTemplate],
    ['the skill TEMPLATE.md', d.skillTemplate]
  ] as const) {
    const ng = ngConvention(text)
    if (!ng) {
      problems.push(`${where}: no NG-n convention`)
      continue
    }
    for (const [part, re] of [
      ['the ban', /A non-goal never settles a decision/],
      ['the narrowing definition', new RegExp(NARROWS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))],
      ['a D-n first', /becomes a D-n first/],
      ['the D-n named by the non-goal', /the non-goal names that D-n in its own sentence/],
      [
        'the decline limit',
        /`decline NG-n` stays only for a finding about something no slice ships/
      ]
    ] as const)
      if (!re.test(ng)) problems.push(`${where}: the NG-n convention lost ${part}`)
    if (!/A narrowing non-goal names the D-n that backs it\./.test(flatten(openDecisions(text))))
      problems.push(`${where}: Open decisions does not tie a narrowing non-goal to its D-n`)
    // Anywhere in the template: no sentence lets a non-goal settle a decision, and
    // `decline NG-n` appears only inside its limit.
    for (const s of flatten(text).split(/(?<=\.)\s+/))
      if (SETTLES.test(s)) problems.push(`${where}: "${s}" lets a non-goal settle a decision`)
    const declines = flatten(text).match(/`decline NG-n`/g)?.length ?? 0
    const limited = flatten(text).match(/`decline NG-n` stays only for/g)?.length ?? 0
    if (declines !== limited) problems.push(`${where}: \`decline NG-n\` is used outside its limit`)
  }
  return problems
}

it('neither template lets a non-goal settle a decision', () => {
  expectRule(templateNonGoalProblems, [
    {
      target: 'repoTemplate',
      find: 'becomes a D-n first',
      replace: 'may be closed by the non-goal',
      why: 'an open question becomes a D-n first'
    },
    {
      target: 'skillTemplate',
      find: 'covers, e.g. `- NG-1 No import (R-3)`.',
      replace:
        'covers, e.g. `- NG-1 No import (R-3)`. A non-goal can also settle a question nobody answered.',
      why: 'no sentence lets a non-goal settle a decision'
    },
    {
      target: 'repoTemplate',
      find: 'A narrowing non-goal names the D-n that backs it.',
      replace: 'A narrowing non-goal may stand alone.',
      why: 'Open decisions ties a narrowing non-goal to its D-n'
    },
    {
      target: 'skillTemplate',
      find: '`decline NG-n` stays only for a finding about something no slice',
      replace: 'A finding may also be answered with `decline NG-n`, as for something no slice',
      why: '`decline NG-n` stays inside its limit'
    }
  ])
})

it('the two TEMPLATE.md copies agree on the parts S-1 changed', () => {
  const d = ruleDocs()
  const parts = (t: string): string[] => [ngConvention(t), openDecisions(t)]
  for (const part of parts(d.repoTemplate)) expect(part.length).toBeGreaterThan(0)
  expect(parts(d.skillTemplate)).toEqual(parts(d.repoTemplate))
  // A drift in either part of one copy is caught.
  const drifted = d.skillTemplate.replace('becomes a D-n first', 'becomes a D-n later')
  expect(parts(drifted)).not.toEqual(parts(d.repoTemplate))
  const driftedOpen = d.skillTemplate.replace('"same as\n<sibling>"', '"see\n<sibling>"')
  expect(driftedOpen).not.toBe(d.skillTemplate)
  expect(parts(driftedOpen)).not.toEqual(parts(d.repoTemplate))
})
