/**
 * T545 T122: what a Codex session is told. Codex keeps Harnu's text in every request, so it gets a short
 * one for its kind of session and reads the rest, cut from `docs/harnu-features.md`, when it needs it.
 *
 * These tests are what stops the text growing back, and what keeps a verb or a section from falling out of
 * it: a new section of the guide fails here until somebody places it in a topic, or on the list of what is
 * not for Codex. What a request holds on real Codex is `evals/t545-codex/request-size.mjs`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/nowhere', isPackaged: false },
  ipcMain: { handle: () => {}, on: () => {} }
}))

import {
  CODEX_TOPICS,
  NOT_IN_A_TOPIC,
  REWRITES,
  codexEnvironmentDoc,
  codexTopics,
  guideSections
} from '../src/main/providers/codex/guide'
import { HARNU_FEATURES_DOC, harnuPreamble } from '../src/main/harnu-features'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { verbsOf } from '../src/main/mcp/scope'
import { memoryLanguageLine } from '../src/main/memory-language'
import type { GuideKind } from '../src/shared/agent-adapter'

const KINDS: GuideKind[] = ['all', 'step', 'messages']
const FILE = readFileSync(join(__dirname, '../docs/harnu-features.md'), 'utf8')
const VERBS = MCP_TOOLS.map((t) => t.op)
const STEP_VERBS = verbsOf({ role: 'worker', messages: true })

/** The catalog's verbs a text names in backticks, called or not. */
const verbsIn = (text: string): Set<string> =>
  new Set(
    [...text.matchAll(/`([a-z]+(?:_[a-z]+)*)\b/g)].map((m) => m[1]).filter((v) => VERBS.includes(v))
  )

describe('the first text', () => {
  it.each([
    ['all', 5_500],
    ['step', 3_000],
    ['messages', 2_000]
  ] as const)('for a session with %s is at most %i characters', (kind, most) => {
    expect(codexEnvironmentDoc(kind).length).toBeLessThanOrEqual(most)
    expect(codexEnvironmentDoc(kind)).toMatch(/^# You are running inside Harnu/)
  })

  it('names every topic its session can read, and no other', () => {
    for (const kind of KINDS) {
      const named = [...codexEnvironmentDoc(kind).matchAll(/harnu:\/\/guide\/([a-z-]+)/g)].map(
        (m) => m[1]
      )
      const rows = [...codexEnvironmentDoc(kind).matchAll(/^\| `([a-z-]+)`/gm)].map((m) => m[1])
      const topics = codexTopics(kind).map((t) => t.name)
      expect(new Set([...named, ...rows]), kind).toEqual(new Set(topics))
    }
  })

  it('names only verbs its session has', () => {
    for (const v of verbsIn(codexEnvironmentDoc('step'))) expect(STEP_VERBS).toContain(v)
    for (const v of STEP_VERBS) expect(verbsIn(codexEnvironmentDoc('step'))).toContain(v)
    expect([...verbsIn(codexEnvironmentDoc('messages'))]).toEqual(['message_read'])
  })
})

describe('the topics', () => {
  const sections = guideSections()
  const placed = CODEX_TOPICS.flatMap((t) => t.sections)

  it('are each short enough for Codex to hand over whole', () => {
    for (const kind of KINDS) {
      for (const t of codexTopics(kind)) {
        expect(t.text.length, t.name).toBeGreaterThan(200)
        expect(t.text.length, t.name).toBeLessThan(32_000)
      }
    }
  })

  it('hold every section of the guide that is not on the list of what Codex does not get', () => {
    const lost = sections.filter(
      (s) => ![...placed, ...Object.keys(NOT_IN_A_TOPIC)].some((p) => s.title.startsWith(p))
    )
    expect(
      lost.map((s) => s.title),
      'place these in a topic of src/main/providers/codex/guide.ts, or say there why Codex does not get them'
    ).toEqual([])
  })

  it('name only sections the guide has, and no section is both in and out', () => {
    for (const p of [...placed, ...Object.keys(NOT_IN_A_TOPIC), ...Object.keys(REWRITES)]) {
      expect(sections.filter((s) => s.title.startsWith(p)).length, p).toBe(1)
    }
    expect(Object.keys(NOT_IN_A_TOPIC).filter((p) => placed.includes(p))).toEqual([])
  })

  it('cover every verb, so none is out of reach', () => {
    const covered = verbsIn(
      codexTopics('all')
        .map((t) => t.text)
        .join('\n')
    )
    expect(VERBS.filter((v) => !covered.has(v))).toEqual([])
  })

  it('a correction that no longer fits the guide is an error, not a silent pass', () => {
    for (const [title, edits] of Object.entries(REWRITES)) {
      const section = sections.find((s) => s.title.startsWith(title))!
      for (const [was] of edits) expect(section.text.split(was).length, `${title}: ${was}`).toBe(2)
    }
  })

  it('a session with few verbs gets the topics it can use, and the whole text should it get them all', () => {
    expect(codexTopics('step').map((t) => t.name)).toEqual(['codex', 'mission-step', 'start'])
    expect(codexTopics('messages').map((t) => t.name)).toEqual(['codex', 'start'])
    const step = codexTopics('step').find((t) => t.name === 'mission-step')!
    for (const v of STEP_VERBS) expect(verbsIn(step.text)).toContain(v)
    expect(verbsIn(step.text)).not.toContain('mission_create')
    expect(codexTopics('messages').at(-1)!.text).toContain(codexEnvironmentDoc('all'))
  })
})

describe('what is wrong for Codex is in none of its texts', () => {
  it.each([
    [
      'its own id in a call',
      /pass (?:your|your own|your OWN) (?:own )?`?(?:sessionId|session id)/i
    ],
    ['a skill of Harnu', /\/?harnu:(?!\/\/)[a-z]/],
    ['Claude’s own messages', /ListAgents|`SendMessage`(?:;| \(with)|`SendMessage \{/],
    ['verbs there from the first turn', /first turn:|alwaysLoad|turn one/],
    ['no prompt per verb', /allow this tool/],
    ['Claude’s question tool', /AskUserQuestion/],
    ['the gallery and its files', /image-cache|image gallery|gallery path/],
    ['the links shelf', /links popover/i],
    ['the doc reader', /doc-reader/],
    ['the peer field', /`peer: \{/],
    ['resources nobody serves', /harnu:\/\/(?!guide\/)/]
  ])('%s', (_what, wrong) => {
    for (const kind of KINDS) {
      expect(codexEnvironmentDoc(kind)).not.toMatch(wrong)
      for (const t of codexTopics(kind)) expect(t.text, t.name).not.toMatch(wrong)
    }
    // Not vacuous: each of them is, or was, in the guide of the others.
  })
})

describe('the other clients', () => {
  it('get the guide as the file has it, no topic mark and no correction', () => {
    expect(HARNU_FEATURES_DOC).toBe(FILE.trim())
    expect(harnuPreamble()).toBe(`${FILE.trim()}\n\n${memoryLanguageLine('en')}`)
  })

  it('are not told of resources the server does not have', () => {
    expect(FILE).not.toMatch(/harnu:\/\/|capy:\/\//)
  })
})
