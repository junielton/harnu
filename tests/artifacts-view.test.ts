/**
 * Artifacts S-4: what the index lists, and how (docs/specs/2026-12-30-artifacts/spec.md, AC-15, AC-16, AC-81).
 *
 * The open tabs come from real layouts read by the same function the seal counts with.
 */
import { describe, expect, it } from 'vitest'
import { artifactTabs, artifactTabsOf } from '../src/renderer/src/lib/artifact-origin'
import {
  filterRows,
  indexPlacement,
  indexRows,
  menuPlacement,
  projectGroups,
  sessionGroups,
  type IndexRow,
  type TabFacts
} from '../src/renderer/src/lib/artifacts-view'
import type { Tab, TabLayout } from '../src/renderer/src/lib/tab-layout'
import type { ArtifactListItem } from '../src/shared/artifacts'

const A = '/work/acme'
const OTHER_REPO = '/work/api-gateway'
const HOUR = 3_600_000
/** A Wednesday, noon, local time. */
const NOW = new Date(2026, 11, 30, 12, 0, 0).getTime()

function record(id: string, over: Partial<ArtifactListItem> = {}): ArtifactListItem {
  const at = new Date(NOW - HOUR).toISOString()
  return {
    id,
    kind: 'doc',
    title: `${id} title`,
    via: 'open_file',
    source: { worktree: A, path: `docs/${id}.md` },
    snapshot: `${id}/files/${id}.md`,
    worktree: { path: A, branch: 'main', removed: false },
    sessionId: 's1',
    sessionName: 'Recorded name',
    createdAt: at,
    updatedAt: at,
    rev: 1,
    seenAt: at,
    bytes: 10,
    sourceMtime: at,
    partial: false,
    ...over
  }
}

const ago = (ms: number): { updatedAt: string; seenAt: string } => ({
  updatedAt: new Date(NOW - ms).toISOString(),
  seenAt: new Date(NOW).toISOString()
})

const tab = (id: string, kind: Tab['kind'], over: Partial<Tab> = {}): Tab =>
  ({ id, kind, openedBy: 'agent', openedAt: NOW - HOUR, ownerSessionId: 's1', ...over }) as Tab

function layout(tabs: Tab[]): TabLayout {
  return {
    version: 1,
    root: { type: 'group', groupId: 'g-1' },
    groups: {
      'g-1': {
        id: 'g-1',
        tabOrder: tabs.map((t) => t.id),
        activeTabId: tabs[0]?.id ?? null,
        recentTabIds: []
      }
    },
    tabs: Object.fromEntries(tabs.map((t) => [t.id, t])),
    activeGroupId: 'g-1'
  } as unknown as TabLayout
}

/** The tab facts as the index's store makes them: one per artifact tab. */
function facts(layouts: Record<string, TabLayout>, unseen: string[] = []): TabFacts[] {
  return artifactTabs(layouts).map(({ folder, tab: t }) => ({
    folder,
    tabId: t.id,
    owner: t.ownerSessionId ?? null,
    artifactId: t.artifactId ?? null,
    kind: t.kind === 'canvas' || t.kind === 'walk' ? t.kind : t.kind === 'browser' ? 'page' : 'doc',
    name: t.target?.split('/').pop() ?? String(t.payload?.name ?? t.id),
    fileName: t.target?.split('/').pop() ?? null,
    openedAt: t.openedAt ?? null,
    unseen: unseen.includes(t.id),
    site: t.kind === 'browser' && typeof t.payload?.pagePath !== 'string'
  }))
}

const names = (rows: IndexRow[]): string[] => rows.map((r) => r.name)
const groupOf = (groups: ReturnType<typeof sessionGroups>, type: string): IndexRow[] =>
  groups.find((g) => g.type === type)?.rows ?? []

describe('session groups', () => {
  const layouts = {
    [A]: layout([
      tab('t-doc', 'file', { target: `${A}/docs/plan.md`, artifactId: 'art-00000001' }),
      tab('t-site', 'browser', {
        payload: { name: 'localhost: dashboard', url: 'http://localhost:5173/' },
        openedAt: NOW - 2 * HOUR
      }),
      // A tracked source file opened as an artifact once: it carries the record's id.
      tab('t-tracked', 'file', { target: `${A}/src/parser.ts`, artifactId: 'art-00000002' }),
      // A source file opened only to be read.
      tab('t-read', 'file', { target: `${A}/src/index.ts` }),
      // A tab saved before this version: no `openedAt`.
      tab('t-old', 'file', { target: `${A}/.harnu/out/old.md`, openedAt: undefined }),
      // A file of Harnu's own state is never an artifact.
      tab('t-state', 'file', { target: `${A}/.harnu/memory/hot.md` }),
      // An agent opened it for another session.
      tab('t-theirs', 'file', { target: `${A}/.harnu/out/theirs.md`, ownerSessionId: 's2' }),
      // Only the operator opened this one.
      tab('t-mine', 'file', {
        target: `${A}/docs/operator.md`,
        openedBy: 'operator',
        openedAt: undefined,
        ownerSessionId: undefined
      })
    ]),
    [OTHER_REPO]: layout([
      tab('t-far', 'file', {
        target: `${OTHER_REPO}/docs/far.md`,
        artifactId: 'art-0000000f',
        openedAt: NOW - 3 * HOUR
      })
    ])
  }
  const records = [
    record('art-00000001', { title: 'Plan', ...ago(HOUR) }),
    record('art-00000002', { title: 'Parser', ...ago(5 * HOUR) }),
    record('art-00000003', { title: 'Backoff table', ...ago(2 * HOUR) }),
    record('art-00000004', { title: 'Alerts', ...ago(26 * HOUR) }),
    record('art-00000005', { title: 'Theirs, closed', sessionId: 's2' })
  ]

  const rows = indexRows(records, facts(layouts))
  const groups = sessionGroups(rows, 's1')

  it('lists Open then Earlier', () => {
    expect(groups.map((g) => g.type)).toEqual(['open', 'earlier'])
  })

  it('has exactly as many Open rows as the seal counts', () => {
    expect(groupOf(groups, 'open')).toHaveLength(artifactTabsOf(layouts, 's1').length)
  })

  it('orders Open newest first, a tab with no record by its openedAt, one with none last', () => {
    // plan (1h), site (opened 2h ago), far (3h), parser (5h), old (no date)
    expect(names(groupOf(groups, 'open'))).toEqual([
      'Plan',
      'localhost: dashboard',
      'far.md',
      'Parser',
      'old.md'
    ])
    expect(groupOf(groups, 'open').at(-1)!.at).toBeNull()
  })

  it('orders Earlier newest first, with only this session records that have no tab', () => {
    expect(names(groupOf(groups, 'earlier'))).toEqual(['Backoff table', 'Alerts'])
  })

  it('lists a site only while its tab is open', () => {
    const closed = { [A]: layout([]) }
    const after = sessionGroups(indexRows(records, facts(closed)), 's1')
    expect(after.flatMap((g) => g.rows).some((r) => r.site)).toBe(false)
  })

  it('lists a tracked file once its tab carries an artifact id, never a file only read', () => {
    const all = groups.flatMap((g) => g.rows)
    expect(names(all)).toContain('Parser')
    expect(names(all)).not.toContain('index.ts')
    expect(names(all)).not.toContain('operator.md')
    expect(names(all)).not.toContain('hot.md')
  })

  it('lists a tab of another repo as a row with no menu, under the tab name', () => {
    const far = groupOf(groups, 'open').find((r) => r.name === 'far.md')!
    expect(far.menu).toBe(false)
    expect(far.artifactId).toBeNull()
    expect(groupOf(groups, 'open').find((r) => r.name === 'Plan')!.menu).toBe(true)
  })
})

describe('project groups', () => {
  const layouts = {
    [A]: layout([tab('t-doc', 'file', { target: `${A}/docs/a.md`, artifactId: 'art-0000000a' })])
  }
  const records = [
    record('art-0000000a', { title: 'Mine, open', ...ago(HOUR) }),
    record('art-0000000b', {
      title: 'Theirs, recent',
      sessionId: 's2',
      sessionName: 'Onboarding copy',
      worktree: { path: `${A}-onboarding`, branch: 'feat/onboarding', removed: false },
      ...ago(10 * 60_000)
    }),
    record('art-0000000c', {
      title: 'Gone session',
      sessionId: 's-gone',
      sessionName: 'Nightly import flake',
      ...ago(30 * HOUR)
    }),
    record('art-0000000d', { title: 'No origin', sessionId: null, sessionName: null, ...ago(1) }),
    record('art-0000000e', { title: 'Mine, older', ...ago(9 * 24 * HOUR) }),
    record('art-00000010', { title: 'Ancient', ...ago(40 * 24 * HOUR) }),
    record('art-00000011', { title: 'Monday', ...ago(2 * 24 * HOUR) })
  ]
  const rows = indexRows(records, facts(layouts))
  const liveName = (id: string): string | null => (id === 's2' ? 'Onboarding copy pass' : null)

  it('groups by session: the selected one first, then the most recent, unattributed last', () => {
    const groups = projectGroups(rows, 's1', 'session', { now: NOW, liveName })
    expect(groups.map((g) => [g.owner, g.sessionName])).toEqual([
      ['s1', 'Recorded name'],
      ['s2', 'Onboarding copy pass'],
      ['s-gone', 'Nightly import flake'],
      [null, null]
    ])
  })

  it('puts the session name and branch on the header, not on the rows', () => {
    const groups = projectGroups(rows, 's1', 'session', { now: NOW, liveName })
    expect(groups[1]!.branch).toBe('feat/onboarding')
    expect(groups.every((g) => g.rowsNameSession === false)).toBe(true)
  })

  it('keeps the recorded name of a session that is gone', () => {
    const groups = projectGroups(rows, 's1', 'session', { now: NOW, liveName })
    expect(groups.find((g) => g.owner === 's-gone')!.sessionName).toBe('Nightly import flake')
  })

  it('orders each session group newest first', () => {
    const [mine] = projectGroups(rows, 's1', 'session', { now: NOW, liveName })
    expect(names(mine!.rows)).toEqual(['Mine, open', 'Monday', 'Mine, older', 'Ancient'])
  })

  it('groups by day, newest first, and each row carries its session name', () => {
    const groups = projectGroups(rows, 's1', 'day', { now: NOW, liveName })
    expect(groups.map((g) => [g.day, names(g.rows)])).toEqual([
      ['today', ['No origin', 'Theirs, recent', 'Mine, open']],
      ['yesterday', ['Gone session']],
      ['thisWeek', ['Monday']],
      ['lastWeek', ['Mine, older']],
      ['older', ['Ancient']]
    ])
    expect(groups.every((g) => g.rowsNameSession)).toBe(true)
  })

  it('puts an open row under its tab owner, in both scopes', () => {
    // The record was made by s1; the tab that shows it now belongs to s2.
    const moved = {
      [A]: layout([
        tab('t-doc', 'file', {
          target: `${A}/docs/a.md`,
          artifactId: 'art-0000000a',
          ownerSessionId: 's2'
        })
      ])
    }
    const now = indexRows(records, facts(moved))
    const s2 = projectGroups(now, 's1', 'session', { now: NOW, liveName }).find(
      (g) => g.owner === 's2'
    )!
    expect(names(s2.rows)).toContain('Mine, open')
    expect(names(sessionGroups(now, 's1').flatMap((g) => g.rows))).not.toContain('Mine, open')
    expect(names(sessionGroups(now, 's2').flatMap((g) => g.rows))).toContain('Mine, open')
  })
})

describe('kind filters and sites', () => {
  const layouts = {
    [A]: layout([
      tab('t-site', 'browser', { payload: { name: 'localhost: dashboard' }, ownerSessionId: 's2' })
    ])
  }
  const records = [
    record('art-000000d1', { title: 'A doc', kind: 'doc' }),
    record('art-000000d2', { title: 'A page', kind: 'page' }),
    record('art-000000d3', { title: 'A canvas', kind: 'canvas' }),
    record('art-000000d4', { title: 'A walk', kind: 'walk', source: null, snapshot: null }),
    record('art-000000d5', { title: 'An image', kind: 'image' })
  ]
  const rows = indexRows(records, facts(layouts))

  it.each([
    ['doc', ['A doc']],
    ['page', ['A page', 'localhost: dashboard']],
    ['canvas', ['A canvas']],
    ['walk', ['A walk']],
    ['image', ['An image']]
  ] as const)('leaves only the %s kind, in both scopes', (kind, expected) => {
    const project = filterRows(rows, { kind, query: '' })
    expect(names(project).sort()).toEqual([...expected].sort())
    const mine = sessionGroups(project, 's1').flatMap((g) => g.rows)
    expect(names(mine).sort()).toEqual(expected.filter((n) => n !== 'localhost: dashboard').sort())
  })

  it('keeps every kind under All', () => {
    expect(filterRows(rows, { kind: 'all', query: '' })).toHaveLength(6)
  })

  it('shows a site in Project under its owner while its tab is open', () => {
    const groups = projectGroups(rows, 's1', 'session', { now: NOW, liveName: () => null })
    expect(names(groups.find((g) => g.owner === 's2')!.rows)).toEqual(['localhost: dashboard'])
    const closed = projectGroups(indexRows(records, []), 's1', 'session', {
      now: NOW,
      liveName: () => null
    })
    expect(closed.some((g) => g.owner === 's2')).toBe(false)
  })
})

describe('a tab the operator opened on an artifact', () => {
  const report = record('art-00000001', { seenAt: new Date(NOW).toISOString() })
  const at = { folder: A, tabId: 'op-1' }

  it('keeps the row out of Open, which holds what the seal counts, and still leads to the tab', () => {
    const [row] = indexRows([report], [], new Map([[report.id, at]]))
    expect(row).toMatchObject({ tab: null, shownIn: at, dot: 'open' })
    expect(sessionGroups([row!], 's1').map((g) => g.type)).toEqual(['earlier'])
  })
})

describe('where the popover stands', () => {
  /** A terminal `height` px high at the top left of the window, with the seal 12 px in and 6 px down. */
  const beside = (height: number, width = 900) =>
    indexPlacement({
      seal: { right: width - 12, bottom: 100 + 6 + 26 },
      terminalBottom: 100 + height,
      viewportWidth: 1200
    })

  it('hangs 4 px below the seal, right edge on the seal’s', () => {
    expect(beside(600)).toEqual({ left: 888 - 356, top: 136, maxHeight: 384 })
  })

  it('leaves the bottom 56 px of a terminal at least 300 px high free', () => {
    for (const height of [300, 340, 420, 476]) {
      const { top, maxHeight } = beside(height)
      expect(top + maxHeight, `${height}`).toBeLessThanOrEqual(100 + height - 56)
    }
    expect(beside(300).maxHeight).toBe(208)
  })

  it('never goes under 200 px, and keeps its width in a narrow terminal', () => {
    expect(beside(200).maxHeight).toBe(200)
    expect(beside(600, 300).left).toBe(8)
    expect(
      indexPlacement({
        seal: { right: 1500, bottom: 130 },
        terminalBottom: 700,
        viewportWidth: 1200
      }).left
    ).toBe(1200 - 8 - 356)
  })
})

describe('where a row menu stands', () => {
  const size = { width: 200, height: 96 }
  const viewport = { width: 1200, height: 800 }
  const button = (top: number) => ({ top, bottom: top + 16, right: 900 })

  it('goes below its button, right-aligned to it, or at the pointer', () => {
    expect(menuPlacement({ anchor: button(100), point: null, size, viewport })).toEqual({
      left: 700,
      top: 118,
      up: false
    })
    expect(
      menuPlacement({ anchor: button(100), point: { x: 300, y: 140 }, size, viewport })
    ).toEqual({ left: 300, top: 140, up: false })
  })

  it('flips up when it does not fit below, and keeps 8 px from every edge', () => {
    expect(menuPlacement({ anchor: button(760), point: null, size, viewport })).toEqual({
      left: 700,
      top: 760 - 2 - 96,
      up: true
    })
    expect(
      menuPlacement({ anchor: button(100), point: { x: 1190, y: 4 }, size, viewport })
    ).toEqual({ left: 1200 - 8 - 200, top: 8, up: false })
  })
})

describe('the search', () => {
  const rows = indexRows(
    [
      record('art-1', {
        title: 'Queue Map',
        source: { worktree: A, path: 'docs/FLOW-Chart.md' }
      })
    ],
    []
  )
  const found = (query: string): number => filterRows(rows, { kind: 'all', query }).length

  it('matches the name alone and the file name alone, in either case', () => {
    for (const query of ['queue', 'QUEUE map', 'flow-chart', 'Flow-CHART.MD']) {
      expect(found(query), query).toBe(1)
    }
    expect(found('webhooks')).toBe(0)
  })
})
