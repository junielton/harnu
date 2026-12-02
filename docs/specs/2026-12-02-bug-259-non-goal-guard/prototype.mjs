/* eslint-disable @typescript-eslint/explicit-function-return-type -- throwaway analysis script, plain JS */
// Evidence for D-2 of spec.md: how noisy two candidate lints are on the specs already in the repo.
// Run from the repository root: node docs/specs/2026-12-02-bug-259-non-goal-guard/prototype.mjs
// It prints the non-goals an identifier-overlap lint would flag and the ACs the framing lint would
// flag, then the totals. Throwaway analysis, not part of the skill.
import { readFileSync, readdirSync } from 'node:fs'
import { parseSpec } from '../../../resources/skills/skills/spec/scripts/spec-check-core.mjs'

const root = new URL('../', import.meta.url).pathname
const ticks = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim())
const ANCHOR = /starts with|begins with|ends with|first line|last line/i
const STREAM = /stdout|stderr|standard output|standard error|stream/i

let nonGoals = 0
let overlap = 0
let acs = 0
let unframed = 0
for (const dir of readdirSync(root, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue
  let content
  try {
    content = readFileSync(`${root}${dir.name}/spec.md`, 'utf8')
  } catch {
    continue
  }
  const parsed = parseSpec(content)
  const surface = new Set()
  for (const s of parsed.slices) {
    for (const t of [
      ...s.produces,
      ...s.consumes.filter((x) => !x.startsWith('existing:')),
      ...s.files
    ])
      surface.add(t)
  }
  for (const ac of parsed.acs) for (const t of ticks(ac.statement)) surface.add(t)

  for (const ac of parsed.acs) {
    acs++
    if (ANCHOR.test(ac.statement) && !STREAM.test(`${ac.statement} ${ac.proof}`)) {
      unframed++
      console.log(`framing  ${dir.name} ${ac.id}`)
    }
  }
  const lines = content.split('\n')
  for (const ng of parsed.nonGoals) {
    nonGoals++
    let text = lines[ng.line - 1]
    for (let i = ng.line; lines[i] && /^\s+\S/.test(lines[i]) && !/^\s*[-*]\s/.test(lines[i]); i++)
      text += ` ${lines[i]}`
    const hits = ticks(text).filter((t) => surface.has(t))
    if (hits.length > 0 && !/\bD-\d+\b/.test(text)) {
      overlap++
      console.log(`overlap  ${dir.name} ${ng.id} ${hits.join(' | ')}`)
    }
  }
}
console.log({ nonGoals, overlap, acs, unframed })
