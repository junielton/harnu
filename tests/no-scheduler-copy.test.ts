/**
 * Automations P4 S-8 — the swap and the name (spec `docs/specs/2026-12-08-automations-p4-screen/
 * spec.md`, "Rename", AC-21 and AC-22).
 *
 * "Scheduler" names the mechanism; the feature is called **Automations** in everything the operator
 * reads. Internal ids stay (NG-5): the view id `scheduler`, the keybinding id `view.scheduler`,
 * `schedulers.json`, the `scheduler:watchdogs:*` channels and the MCP verbs.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import en from '../src/renderer/src/i18n/en.json'

/** "Scheduler" or "scheduler" as a word: never "Scheduled", "unscheduled" or `SchedulerNotReady`. */
const SCHEDULER = /\bschedulers?\b/i

/**
 * Keys of `en.json` the renderer never shows as copy, so they may keep the old word. Empty: every
 * key that said "Scheduler" was either renamed or moved under `automations.*`.
 */
const INTERNAL_KEYS: ReadonlySet<string> = new Set()

function leaves(node: unknown, path: string, out: Array<[string, string]>): void {
  if (typeof node === 'string') out.push([path, node])
  else if (node && typeof node === 'object')
    for (const [k, v] of Object.entries(node)) leaves(v, path ? `${path}.${k}` : k, out)
}

function filesUnder(dir: string, ext: RegExp): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...filesUnder(p, ext))
    else if (ext.test(name)) out.push(p)
  }
  return out
}

/** The string literals of a TypeScript file, with comments removed first. */
function stringLiterals(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const out: string[] = []
  const re = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g
  for (const m of code.matchAll(re)) out.push(m[0])
  return out
}

/**
 * Main's files whose literals the operator never reads: the MCP catalog's descriptions are text for
 * an agent and keep naming the verbs as they are (NG-5), and the provider contract names a file.
 */
const MAIN_NOT_OPERATOR_COPY = new Set([
  join('src', 'main', 'mcp', 'tool-catalog.ts'),
  join('src', 'main', 'providers', 'claude', 'contract', 'contract.ts')
])

/** The request channels and the push the old screen used (spec "Window to main", R-12). */
const REMOVED_CHANNELS = [
  'scheduler:list',
  'scheduler:save',
  'scheduler:setPinned',
  'scheduler:delete',
  'scheduler:runNow',
  'scheduler:tryAgain',
  'scheduler:stop',
  'scheduler:runs',
  'scheduler:changed'
]
const REMOVED_PRELOAD = [
  'schedulerList',
  'schedulerSave',
  'schedulerSetPinned',
  'schedulerDelete',
  'schedulerRunNow',
  'schedulerTryAgain',
  'schedulerStop',
  'schedulerRuns',
  'onSchedulerChanged'
]

/** The old screen's files (spec "Screen"); S-8 deletes them. */
const REMOVED_FILES = [
  'src/renderer/src/components/SchedulerView.vue',
  'src/renderer/src/components/SchedulerWorkerDetail.vue',
  'src/renderer/src/components/SchedulerWorkerRow.vue',
  'src/renderer/src/components/SchedulerFolderGroup.vue',
  'src/renderer/src/components/SchedulerListFilters.vue',
  'src/renderer/src/components/SchedulerUpNext.vue',
  'src/renderer/src/components/scheduler-list.ts',
  'src/renderer/src/components/scheduler-format.ts',
  'src/renderer/src/stores/scheduler.ts'
]

describe('copy and channels', () => {
  it('no en.json string says "Scheduler", outside the internal keys', () => {
    const all: Array<[string, string]> = []
    leaves(en, '', all)
    const hits = all
      .filter(([key, value]) => SCHEDULER.test(value) && !INTERNAL_KEYS.has(key))
      .map(([key, value]) => `${key} = ${value}`)
    expect(hits).toEqual([])
  })

  it('no notice title or operator confirm text main builds says "Scheduler"', () => {
    const hits: string[] = []
    for (const file of filesUnder(join('src', 'main'), /\.ts$/)) {
      if (MAIN_NOT_OPERATOR_COPY.has(file)) continue
      for (const lit of stringLiterals(readFileSync(file, 'utf8')))
        if (/\bScheduler\b/.test(lit)) hits.push(`${file}: ${lit.slice(0, 100)}`)
    }
    expect(hits).toEqual([])
  })

  it('the worker and automation verbs confirm in "automation" words', () => {
    const server = readFileSync('src/main/mcp/server.ts', 'utf8')
    expect(server).toMatch(/Create an ACT automation/)
    expect(server).toMatch(/Permanently delete automation/)
  })

  it('the removed scheduler:* channels are gone from main and preload', () => {
    const sources = [
      ...filesUnder(join('src', 'main'), /\.ts$/),
      join('src', 'preload', 'index.ts'),
      join('src', 'preload', 'index.d.ts')
    ].filter(existsSync)
    const hits: string[] = []
    for (const file of sources) {
      const text = readFileSync(file, 'utf8')
      for (const ch of REMOVED_CHANNELS) if (text.includes(`'${ch}'`)) hits.push(`${file}: ${ch}`)
    }
    expect(hits).toEqual([])
    const preload = readFileSync('src/preload/index.ts', 'utf8')
    for (const fn of REMOVED_PRELOAD) expect(preload).not.toMatch(new RegExp(`\\b${fn}\\b`))
    // The watchdog review stays (NG-5).
    expect(preload).toContain("'scheduler:watchdogs:rows'")
  })

  it('the old screen, its store and its helpers are deleted', () => {
    expect(REMOVED_FILES.filter(existsSync)).toEqual([])
  })

  it('TakeoverHost mounts AutomationsView for view id scheduler', () => {
    const host = readFileSync('src/renderer/src/components/TakeoverHost.vue', 'utf8')
    expect(host).toMatch(/import AutomationsView from '\.\/AutomationsView\.vue'/)
    expect(host).toMatch(/\bscheduler: AutomationsView\b/)
    expect(host).not.toMatch(/SchedulerView/)
  })
})

// ── docs ──────────────────────────────────────────────────────────────────────────────────────

/** GitHub's heading slug: lower case, punctuation dropped, each space a hyphen. */
function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

function anchorsOf(markdown: string): Set<string> {
  const out = new Set<string>()
  let fence = false
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence
    if (fence) continue
    const m = /^#{1,6}\s+(.*)$/.exec(line)
    if (m) out.add(slug(m[1]))
    for (const a of line.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) out.add(a[1])
  }
  return out
}

/** The section anchors `docs/user/scheduler.md` had before the rename; links in the wild use them. */
const OLD_SCHEDULER_ANCHORS = [
  'scheduler',
  'what-a-worker-actually-is',
  'opening-it',
  'reading-the-list',
  'pinning-your-own-workers',
  'creating-a-worker',
  'the-fields',
  'naming-a-skill-in-the-prompt',
  'agents-can-create-workers-too',
  'observe-vs-act--read-this-before-you-flip-the-switch',
  'what-a-cadence-actually-costs',
  'the-three-real-limits',
  'when-a-worker-fails-paused-is-not-off',
  'network-access-is-opt-in',
  'extra-read-commands-are-retired',
  'reading-a-workers-history',
  'old-delivery-watchdogs-review-and-remove-them',
  'deciding-how-much-you-want-to-hear'
]

const USER_DOCS = 'docs/user'

describe('docs links', () => {
  it('docs/user/automations.md exists and names the screen', () => {
    const page = join(USER_DOCS, 'automations.md')
    expect(existsSync(page)).toBe(true)
    expect(readFileSync(page, 'utf8')).toMatch(/^# Automations$/m)
  })

  it('scheduler.md is a short redirect to automations.md that keeps its old anchors', () => {
    const text = readFileSync(join(USER_DOCS, 'scheduler.md'), 'utf8')
    expect(text).toMatch(/\]\(automations\.md\)/)
    // A redirect, not a second copy of the page.
    expect(text.split('\n').length).toBeLessThan(80)
    const anchors = anchorsOf(text)
    expect(OLD_SCHEDULER_ANCHORS.filter((a) => !anchors.has(a))).toEqual([])
  })

  it('no docs/user page links to an anchor that does not exist', () => {
    const pages = readdirSync(USER_DOCS).filter((f) => f.endsWith('.md'))
    const anchors = new Map(
      pages.map((p) => [p, anchorsOf(readFileSync(join(USER_DOCS, p), 'utf8'))])
    )
    const broken: string[] = []
    for (const page of pages) {
      const text = readFileSync(join(USER_DOCS, page), 'utf8')
      for (const m of text.matchAll(/\]\(([^)\s]*?)#([^)\s]+)\)/g)) {
        const file = m[1] === '' ? page : m[1]
        if (file.includes('/') || !file.endsWith('.md')) continue
        const known = anchors.get(file)
        if (!known) broken.push(`${page} -> ${file} (no such page)`)
        else if (!known.has(m[2])) broken.push(`${page} -> ${file}#${m[2]}`)
      }
    }
    expect(broken).toEqual([])
  })

  it('no other docs/user page says "Scheduler" or links into scheduler.md', () => {
    const hits: string[] = []
    for (const page of readdirSync(USER_DOCS).filter((f) => f.endsWith('.md'))) {
      if (page === 'scheduler.md' || page === 'automations.md') continue
      const text = readFileSync(join(USER_DOCS, page), 'utf8')
      text.split('\n').forEach((line, i) => {
        if (/\bScheduler\b/.test(line) || /\(scheduler\.md[#)]/.test(line))
          hits.push(`${page}:${i + 1}`)
      })
    }
    expect(hits).toEqual([])
  })
})
