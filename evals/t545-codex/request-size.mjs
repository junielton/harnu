// T545 T122: what one Codex model request holds when Harnu started the session, by part. Harnu's own
// adapter (harnu.mjs) launches real Codex with Harnu's real guide and its real MCP tool list, served here
// by the same SDK; the model is mock-llm.mjs, which keeps each request body in BODIES_DIR. The model's
// catalog entry is Codex's own (`codex debug models`), since it decides how tools are offered: the entry
// the other checks use has tool search off, which no model of Codex 0.180.0 has.
// Writes <RESULTS_DIR>/<date>-request-size.json, with the models in the name when MODELS is set.
// A model the catalog does not have (MODELS=a-local-model) shows what Codex does with one it does not know.
// Run it with BODIES_DIR=<folder> SCENARIOS=request-size.mjs ./run.sh. MODELS=a,b and CASES=a,b narrow it.
import fs from 'node:fs/promises'
import path from 'node:path'
import * as L from './lib.mjs'
import { checklist, finish, startHarnu, until } from './harnu.mjs'
import { MORE, bodiesOf, catalog, measure, scratch, serve } from './request-lib.mjs'

const narrowed = (name, all) => process.env[name]?.split(',') ?? all
const { checks, check } = checklist()
const facts = { cases: {} }

facts.catalog = catalog.map((m) => [m.slug, m.supports_search_tool, m.tool_mode ?? null])

const STEP = { role: 'worker', missionId: 'mnt-0a1b2c3d', stepId: 'stp-1', messages: true }
const DRAFTS = path.join(L.HERE, '../../docs/studies/T545-T122')
const CASES = {
  bare: {},
  operator: { guide: true, board: true, verbs: 'all' },
  recipient: { guide: true, verbs: ['message_read'] },
  worker: { guide: true, step: true },
  // The study's drafts of a short guide, each with the tools of its session.
  'operator-short': { draft: 'draft-with-verbs.md', board: true, verbs: 'all' },
  'recipient-short': { draft: 'draft-message-only.md', verbs: ['message_read'] },
  'worker-short': { draft: 'draft-step.md', step: true }
}

const draft = async (name) => (await fs.readFile(path.join(DRAFTS, name), 'utf8')).trim()

const models = narrowed('MODELS', ['spike-mock', 'gpt-5.5', 'gpt-6.1-sol'])
for (const slug of models) {
  const entry = catalog.find((m) => m.slug === slug)
  const d = await L.makeHome(`size-${slug}`, { model: entry ?? {} })
  const harnu = await startHarnu(d, {}, MORE)
  const h = harnu.code
  const guide = `${h.GUIDE.trim()}\n\n${h.memoryLanguageLine('en')}`
  const guideStart = '# You are running inside Harnu' // the guide's title, and the drafts'
  facts.guideChars = guide.length
  facts.verbs = h.MCP_TOOLS.length
  try {
    for (const name of narrowed('CASES', Object.keys(CASES))) {
      const c = CASES[name]
      const verbs = c.step ? h.verbsOf(STEP) : c.verbs
      const server = verbs && (await serve(h, verbs === 'all' ? undefined : verbs))
      const line = c.step ? h.scopedSpawnLine(STEP) : c.board ? h.autoOrganizeLine(true) : ''
      const row = `${name}-${slug}`.replaceAll('.', '-')
      const r = await harnu.open(row, {
        ...(slug === 'spike-mock' ? {} : { model: slug }),
        ...(c.guide ? { instructions: guide } : {}),
        ...(c.draft
          ? { instructions: `${await draft(c.draft)}\n\n${h.memoryLanguageLine('en')}` }
          : {}),
        ...(server
          ? {
              mcp: {
                name: 'harnu',
                url: server.url,
                headers: { Authorization: 'Bearer x' },
                ...(line ? { instructions: line } : {})
              }
            }
          : {})
      })
      const rpc = await L.connect(r.sock)
      await rpc.request('thread/resume', { threadId: r.nativeId, excludeTurns: true })
      const turn = async (prompt) => {
        const n = harnu.ends(row).length
        await rpc.request('turn/start', {
          threadId: r.nativeId,
          input: [{ type: 'text', text: prompt }]
        })
        await until(`the turn ${prompt}`, () => harnu.ends(row).length > n, 60_000)
        return bodiesOf(prompt)
      }
      const [first] = await turn(`first ${row}`)
      const [second] = await turn(`second ${row}`)
      facts.cases[row] = { first: measure(first, guideStart), second: measure(second, guideStart) }
      const f = facts.cases[row].first
      console.log(row, JSON.stringify({ ...f, items: undefined, byTool: undefined }))
      const wanted = c.guide || c.draft ? 1 : 0
      check(
        `${row}: the guide is ${wanted ? 'once' : 'not'} in a request`,
        f.guideTimes === wanted,
        f.guideTimes
      )
      check(
        `${row}: and the same after a second turn`,
        facts.cases[row].second.guideTimes === f.guideTimes
      )
      rpc.close?.()
      await harnu.adapter.release({ harnuSessionId: row }, 'stop')
      server?.close()
    }
  } catch (e) {
    check(`${slug}: the run reached its end`, false, e.stack)
  }
  await harnu.stop()
}
await finish(
  scratch,
  `request-size${process.env.MODELS ? `-${process.env.MODELS}` : ''}`,
  checks,
  facts
)
