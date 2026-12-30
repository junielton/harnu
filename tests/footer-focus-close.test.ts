// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import TabGroup from '../src/renderer/src/components/TabGroup.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import {
  closeTab,
  createLayout,
  focusTab,
  openTab,
  openTabInNewGroup,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'
import { sessionShownBy } from '../src/renderer/src/lib/tab-groups'
import {
  closeTabOf,
  focusGroupOf,
  focusTabOf,
  installTabSync
} from '../src/renderer/src/lib/tab-sync'

/**
 * Tabs shell S-9, AC-32 delta 2 (spec "The focused session", "After a close"): a tab that goes away moves the focused
 * session only when it was the tab in front of the group the operator is on (what comes up is then the tab they are
 * on), or when it was the focused session's own tab. A tab closed in the background, in another group or in another
 * folder changes nothing: the footer, the selected sidebar row and the keyboard keep what they had, and the keyboard
 * is never left on nothing.
 *
 * The ways a tab goes away at this head: its X, the close shortcut (`closeTabOf` on the focused tab), and a removal
 * from outside (a shell that exits, an agent that closes its browser, a pane the registry recycles, a synthetic tab
 * replaced by its real session, a tab that does not come back after a restart), which all reach the layout as
 * `closeTab` through `tabs.update`. The strip has no middle click and no close menu yet.
 */

const FOLDER = '/w/org-a/portal'
const OTHER = '/w/org-a/api-gateway'
const S1 = '11111111-1111-4111-8111-111111111111'
const S2 = '22222222-2222-4222-8222-222222222222'
const S3 = '33333333-3333-4333-8333-333333333333'

function stubApi(): void {
  const none = (): (() => void) => () => {}
  const api: Record<string, unknown> = { imageCacheList: vi.fn(async () => []) }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return key.startsWith('on') ? none : vi.fn(async () => null)
    }
  })
}

const session = (sessionId: string, projectPath: string, summary: string): Session =>
  ({
    sessionId,
    projectPath,
    summary,
    firstPrompt: '',
    created: new Date(Date.now() - 3_600_000).toISOString(),
    modified: new Date().toISOString(),
    status: 'idle',
    resumable: true,
    taskState: 'idle'
  }) as Session

function idOf(layout: TabLayout, kind: string, target?: string): string {
  const tab = Object.values(layout.tabs).find(
    (t) => t.kind === kind && (target === undefined || t.target === target)
  )
  if (!tab) throw new Error(`no ${kind} tab`)
  return tab.id
}

const wrappers: VueWrapper[] = []

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  setActivePinia(createPinia())
  stubApi()
})

afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount()
  document.body.innerHTML = ''
})

/**
 * g-1 shows session 1 with a file, a browser and the Roadmap behind it; g-2, on its right, shows session 2 with a
 * terminal behind it. Session 2 is focused, and the keyboard is in its terminal. Another folder holds session 3 and a
 * file. Both groups are mounted.
 */
async function setup(): Promise<{
  layout: TabLayout
  sessions: ReturnType<typeof useSessionsStore>
}> {
  const sessions = useSessionsStore()
  sessions.folders.push(
    {
      path: FOLDER,
      alias: 'portal',
      expanded: true,
      sessions: [session(S1, FOLDER, 'First session'), session(S2, FOLDER, 'Second session')]
    } as never,
    {
      path: OTHER,
      alias: 'api-gateway',
      expanded: true,
      sessions: [session(S3, OTHER, 'Third session')]
    } as never
  )
  let layout = openTab(createLayout(), { kind: 'session', target: S1, openedBy: 'operator' })
  layout = openTab(layout, { kind: 'file', target: `${FOLDER}/spec.md`, openedBy: 'operator' })
  layout = openTab(layout, { kind: 'browser', openedBy: 'operator' })
  layout = openTab(layout, { kind: 'roadmap', openedBy: 'operator' })
  layout = focusTab(layout, idOf(layout, 'session', S1))
  layout = openTabInNewGroup(layout, { kind: 'session', target: S2, openedBy: 'operator' }, 'g-1', {
    focus: true
  })
  layout = openTab(layout, { kind: 'terminal', openedBy: 'operator' })
  layout = focusTab(layout, idOf(layout, 'session', S2))
  const tabs = useTabsStore()
  tabs.layouts[FOLDER] = layout
  let other = openTab(createLayout(), { kind: 'session', target: S3, openedBy: 'operator' })
  other = openTab(other, { kind: 'file', target: `${OTHER}/README.md`, openedBy: 'operator' })
  other = focusTab(other, idOf(other, 'session', S3))
  tabs.layouts[OTHER] = other
  focusTabOf(FOLDER, idOf(layout, 'session', S2))
  for (const groupId of ['g-1', 'g-2']) {
    wrappers.push(
      mount(TabGroup, {
        props: { folder: FOLDER, groupId, covered: false, maximized: false },
        global: {
          plugins: [i18n],
          stubs: {
            TerminalPane: { template: '<div data-stub-terminal tabindex="-1"></div>' },
            CloudSessionPanel: true
          }
        },
        attachTo: document.body
      })
    )
  }
  await flushPromises()
  terminalOf('g-2')!.focus()
  expect(sessions.selectedId).toBe(S2)
  expect(tabs.layoutOf(FOLDER).activeGroupId).toBe('g-2')
  return { layout, sessions }
}

const groupEl = (groupId: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-group-id="${groupId}"]`)!
const terminalOf = (groupId: string): HTMLElement | null =>
  groupEl(groupId).querySelector<HTMLElement>('[data-stub-terminal]')

/** A left-button press and click on the X of tab `tabId`, as the mouse sends them. */
async function clickClose(tabId: string): Promise<void> {
  const x = document.querySelector(`[data-tab-id="${tabId}"] [data-tab-close]`)!
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
  x.dispatchEvent(down)
  // A press that is not prevented moves the keyboard to the button, as a browser does.
  if (!down.defaultPrevented) (x as HTMLElement).focus()
  x.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }))
  x.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  await settle()
}

/** A tab removed from outside: a shell exits, an agent closes its browser, a pane is recycled. */
async function removedOutside(folder: string, tabId: string): Promise<void> {
  useTabsStore().update(folder, (l) => closeTab(l, tabId))
  await settle()
}

async function settle(): Promise<void> {
  await flushPromises()
  await flushPromises()
}

/** The keyboard is somewhere, and when it is in a terminal, that terminal is the focused session's. */
function expectKeyboardAgrees(sessions: ReturnType<typeof useSessionsStore>): void {
  const el = document.activeElement
  expect(el, 'the keyboard is on nothing').not.toBe(document.body)
  expect(el?.isConnected).toBe(true)
  const terminal = el?.closest('[data-stub-terminal]')
  if (terminal) {
    // A shell's terminal belongs to no session; a session's terminal must be the focused session's.
    const group = terminal.closest<HTMLElement>('[data-group-id]')!.dataset.groupId!
    const shown = sessionShownBy(useTabsStore().layoutOf(FOLDER), group)
    if (shown) expect(shown).toBe(sessions.selectedId)
  }
}

describe('a tab closed in the background moves nothing', () => {
  it('the X of a background tab of the group that shows session 1 keeps session 2 and the keyboard', async () => {
    const { layout, sessions } = await setup()
    for (const kind of ['file', 'roadmap']) {
      await clickClose(idOf(layout, kind))
      expect(sessions.selectedId, kind).toBe(S2)
      expect(document.activeElement, kind).toBe(terminalOf('g-2'))
      expectKeyboardAgrees(sessions)
    }
  })

  it('also once that group is the active one (the round 2 defect)', async () => {
    const { layout, sessions } = await setup()
    focusGroupOf(FOLDER, 'g-1')
    groupEl('g-1')
      .querySelector<HTMLElement>(`[data-tab-id="${idOf(layout, 'session', S1)}"]`)!
      .focus()
    await settle()
    expect(sessions.selectedId).toBe(S2)
    await clickClose(idOf(layout, 'file'))
    expect(sessions.selectedId).toBe(S2)
    expectKeyboardAgrees(sessions)
    await removedOutside(FOLDER, idOf(layout, 'browser'))
    expect(sessions.selectedId).toBe(S2)
    expectKeyboardAgrees(sessions)
  })

  it('the close shortcut on a background tab of the active group keeps session 2', async () => {
    const { layout, sessions } = await setup()
    focusGroupOf(FOLDER, 'g-1')
    closeTabOf(FOLDER, idOf(layout, 'roadmap'))
    await settle()
    expect(sessions.selectedId).toBe(S2)
  })

  it('a removal from outside, in the background of either group, keeps session 2 and the keyboard', async () => {
    const { layout, sessions } = await setup()
    await removedOutside(FOLDER, idOf(layout, 'browser'))
    expect(sessions.selectedId).toBe(S2)
    expect(document.activeElement).toBe(terminalOf('g-2'))
    await removedOutside(FOLDER, idOf(layout, 'terminal'))
    expect(sessions.selectedId).toBe(S2)
    expect(document.activeElement).toBe(terminalOf('g-2'))
  })

  it('the tab in front of a group the operator is not on goes: session 2 and the keyboard stay', async () => {
    const { layout, sessions } = await setup()
    useTabsStore().update(FOLDER, (l) => ({
      ...focusTab(l, idOf(layout, 'file')),
      activeGroupId: 'g-2'
    }))
    await settle()
    terminalOf('g-2')!.focus()
    await clickClose(idOf(layout, 'file'))
    expect(sessions.selectedId).toBe(S2)
    expect(document.activeElement).toBe(terminalOf('g-2'))
  })

  it('a tab closed in another folder changes nothing here', async () => {
    const { sessions } = await setup()
    const other = useTabsStore().layoutOf(OTHER)
    await removedOutside(OTHER, idOf(other, 'session', S3))
    closeTabOf(OTHER, idOf(other, 'file'))
    await settle()
    expect(sessions.selectedId).toBe(S2)
    expect(document.activeElement).toBe(terminalOf('g-2'))
  })
})

describe('what the operator closed in front moves the focus to what comes up', () => {
  it('the X of the file in front of the active group brings session 1 up and focuses it', async () => {
    const { layout, sessions } = await setup()
    focusTabOf(FOLDER, idOf(layout, 'file'))
    await settle()
    expect(sessions.selectedId).toBe(S2)
    await clickClose(idOf(layout, 'file'))
    expect(sessions.selectedId).toBe(S1)
    expectKeyboardAgrees(sessions)
  })

  it('a terminal in front of the active group exits: the session behind it is focused, the keyboard is somewhere', async () => {
    const { layout, sessions } = await setup()
    focusTabOf(FOLDER, idOf(layout, 'terminal'))
    await settle()
    await removedOutside(FOLDER, idOf(layout, 'terminal'))
    expect(sessions.selectedId).toBe(S2)
    expectKeyboardAgrees(sessions)
  })

  it("the focused session's own tab closes: the selection follows what is shown, the keyboard is somewhere", async () => {
    const { layout, sessions } = await setup()
    closeTabOf(FOLDER, idOf(layout, 'session', S2))
    await settle()
    expect(sessions.selectedId).toBe(S1)
    expectKeyboardAgrees(sessions)
  })
})

/** A small seeded generator, so a failing walk can be replayed. */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

// A walk that outlives its time limit would go on driving the stores and the DOM of the tests after
// it, so both walks have a limit fit for a loaded machine and stop once their test is over.
describe('a random walk of closes and focuses', () => {
  it('only a close of the tab in front of the active group, or of the focused session, moves the selection', async ({
    signal
  }) => {
    for (let seed = 1; seed <= 40 && !signal.aborted; seed++) {
      setActivePinia(createPinia())
      stubApi()
      installTabSync()
      const sessions = useSessionsStore()
      const ids = [S1, S2, S3, '44444444-4444-4444-8444-444444444444']
      sessions.folders.push({
        path: FOLDER,
        alias: 'portal',
        expanded: true,
        sessions: ids.map((id, i) => session(id, FOLDER, `Session ${i}`))
      } as never)
      const random = rng(seed)
      let layout = openTab(createLayout(), {
        kind: 'session',
        target: ids[0],
        openedBy: 'operator'
      })
      layout = openTab(layout, { kind: 'file', target: `${FOLDER}/a.md`, openedBy: 'operator' })
      layout = openTabInNewGroup(
        layout,
        { kind: 'session', target: ids[1], openedBy: 'operator' },
        'g-1',
        {
          focus: true
        }
      )
      layout = openTab(layout, { kind: 'browser', openedBy: 'operator' })
      layout = openTab(layout, { kind: 'session', target: ids[2], openedBy: 'operator' })
      layout = openTabInNewGroup(
        layout,
        { kind: 'session', target: ids[3], openedBy: 'operator' },
        'g-2',
        {
          focus: true
        }
      )
      layout = openTab(layout, { kind: 'file', target: `${FOLDER}/b.md`, openedBy: 'operator' })
      const tabs = useTabsStore()
      tabs.layouts[FOLDER] = layout
      focusTabOf(FOLDER, idOf(layout, 'session', ids[1]))
      await flushPromises()
      for (let step = 0; step < 30 && !signal.aborted; step++) {
        const before = tabs.layoutOf(FOLDER)
        const all = Object.keys(before.tabs)
        if (all.length === 0) break
        const pick = all[Math.floor(random() * all.length)]!
        const op = Math.floor(random() * 4)
        const selected = sessions.selectedId
        const front = before.groups[before.activeGroupId]?.activeTabId
        const selectedTab = Object.values(before.tabs).find(
          (t) => t.kind === 'session' && t.target === selected
        )?.id
        const where = `seed ${seed} step ${step} op ${op}`
        if (op === 0) {
          const group = Object.keys(before.groups)[
            Math.floor(random() * Object.keys(before.groups).length)
          ]!
          focusGroupOf(FOLDER, group)
          await flushPromises()
          expect(sessions.selectedId, where).toBe(selected)
          continue
        }
        if (op === 1) {
          focusTabOf(FOLDER, pick)
          await flushPromises()
          continue
        }
        if (op === 2) closeTabOf(FOLDER, pick)
        else tabs.update(FOLDER, (l) => closeTab(l, pick))
        await flushPromises()
        const after = tabs.layoutOf(FOLDER)
        // With no session focused (the folder selected) there is nothing to keep: a session that comes up fills it.
        if (selected && pick !== front && pick !== selectedTab) {
          expect(sessions.selectedId, `${where}: a background close moved the selection`).toBe(
            selected
          )
        }
        // While a group shows a session, the selection names a session that still has a tab here; with none shown,
        // the folder is selected (spec "After a close": else the folder).
        const id = sessions.selectedId
        const hasTab = Object.values(after.tabs).some(
          (t) => t.kind === 'session' && t.target === id
        )
        const anyShown = Object.keys(after.groups).some((g) => sessionShownBy(after, g) !== null)
        if (anyShown) expect(hasTab, `${where}: the selection has no tab`).toBe(true)
        else expect(id === null || hasTab, `${where}: a session with no tab is selected`).toBe(true)
      }
    }
  }, 30_000)
})

/*
 * Tabs shell S-11: the middle click, the tab menu (Close, Close others), reopen and the drags go through the same one
 * rule. A middle click is the X (`closeTabOf`); a drag starts with the press that shows its tab, then drops it on a
 * strip, the centre of a group or an edge; a drag cut short puts back the layout it started from. After every step:
 * a background close moves nothing, the selection always names a session with a tab here, and while the active
 * group shows a session, that is the selected one.
 */
describe('a random walk of middle clicks, tab menus, reopens and drags (tabs shell S-11)', () => {
  it('every way a tab moves or goes keeps the footer and the selected row on what the operator is on', async ({
    signal
  }) => {
    const { closeOtherTabsOf, dropTabOf, restoreLayoutOf } =
      await import('../src/renderer/src/lib/tab-sync')
    const { forgetClosedTabs, reopenClosedTab, watchClosedTabs } =
      await import('../src/renderer/src/lib/tab-reopen')
    const area = { x: 0, y: 0, width: 10, height: 10 }
    const edges = ['left', 'right', 'top', 'bottom'] as const
    for (let seed = 1; seed <= 30 && !signal.aborted; seed++) {
      setActivePinia(createPinia())
      stubApi()
      installTabSync()
      forgetClosedTabs()
      watchClosedTabs()
      const sessions = useSessionsStore()
      const ids = [S1, S2, S3, '44444444-4444-4444-8444-444444444444']
      sessions.folders.push({
        path: FOLDER,
        alias: 'portal',
        expanded: true,
        sessions: ids.map((id, i) => session(id, FOLDER, `Session ${i}`))
      } as never)
      const random = rng(seed * 7919)
      const tabs = useTabsStore()
      let layout = openTab(createLayout(), {
        kind: 'session',
        target: ids[0],
        openedBy: 'operator'
      })
      layout = openTab(layout, { kind: 'file', target: `${FOLDER}/a.md`, openedBy: 'operator' })
      layout = openTabInNewGroup(
        layout,
        { kind: 'session', target: ids[1], openedBy: 'operator' },
        'g-1',
        { focus: true }
      )
      layout = openTab(layout, { kind: 'session', target: ids[2], openedBy: 'operator' })
      layout = openTab(layout, { kind: 'file', target: `${FOLDER}/b.md`, openedBy: 'operator' })
      tabs.layouts[FOLDER] = layout
      focusTabOf(FOLDER, idOf(layout, 'session', ids[1]))
      await flushPromises()
      let opened = 0
      const deps = {
        sessionExists: (id: string) => ids.includes(id),
        openSession: (_f: string, id: string) => sessions.select(id),
        openPane: (_f: string, t: { kind: never; target?: string }) =>
          void tabs.update(FOLDER, (l) =>
            openTab(l, { kind: t.kind, target: t.target, openedBy: 'operator' })
          ),
        openShell: () =>
          void tabs.update(FOLDER, (l) => openTab(l, { kind: 'terminal', openedBy: 'operator' })),
        openBrowser: () =>
          void tabs.update(FOLDER, (l) => openTab(l, { kind: 'browser', openedBy: 'operator' })),
        openView: () => {},
        newShellNotice: () => void opened++
      }
      for (let step = 0; step < 30 && !signal.aborted; step++) {
        const before = tabs.layoutOf(FOLDER)
        const all = Object.keys(before.tabs)
        const groupIds = Object.keys(before.groups)
        const op = Math.floor(random() * 6)
        const where = `seed ${seed} step ${step} op ${op}`
        const selected = sessions.selectedId
        const front = before.groups[before.activeGroupId]?.activeTabId
        const selectedTab = Object.values(before.tabs).find(
          (t) => t.kind === 'session' && t.target === selected
        )?.id
        const pick = all[Math.floor(random() * all.length)]
        if (op === 0 && pick) {
          // Middle click or the menu's Close.
          closeTabOf(FOLDER, pick)
          await flushPromises()
          if (selected && pick !== front && pick !== selectedTab) {
            expect(sessions.selectedId, `${where}: a background close moved the selection`).toBe(
              selected
            )
          }
        } else if (op === 1 && pick) {
          // The menu's Close others, from the tab right-clicked.
          closeOtherTabsOf(FOLDER, pick)
          await flushPromises()
        } else if (op === 2) {
          await reopenClosedTab(FOLDER, deps as never)
          await flushPromises()
        } else if ((op === 3 || op === 4) && pick && groupIds.length) {
          // A drag: the press shows the tab, then the drop.
          focusTabOf(FOLDER, pick)
          await flushPromises()
          const groupId = groupIds[Math.floor(random() * groupIds.length)]!
          const kind = Math.floor(random() * 3)
          const target =
            kind === 0
              ? {
                  kind: 'strip' as const,
                  groupId,
                  index: Math.floor(random() * 4),
                  line: { x: 0, top: 0, bottom: 1 }
                }
              : kind === 1
                ? { kind: 'center' as const, groupId, area }
                : {
                    kind: 'edge' as const,
                    groupId,
                    edge: edges[Math.floor(random() * 4)]!,
                    area
                  }
          if (op === 3) dropTabOf(FOLDER, pick, target)
          else {
            // Cut short (Esc, a release outside, the window losing the focus): the layout it started from.
            restoreLayoutOf(FOLDER, before)
            await flushPromises()
            expect(
              JSON.stringify(tabs.layoutOf(FOLDER)),
              `${where}: a cut drag changed the layout`
            ).toBe(JSON.stringify(before))
            if (selected && selectedTab === front) {
              expect(sessions.selectedId, `${where}: a cut drag moved the selection`).toBe(selected)
            }
          }
          await flushPromises()
        } else if (pick) {
          focusTabOf(FOLDER, pick)
          await flushPromises()
        }
        const after = tabs.layoutOf(FOLDER)
        const id = sessions.selectedId
        const hasTab = Object.values(after.tabs).some(
          (t) => t.kind === 'session' && t.target === id
        )
        const anyShown = Object.keys(after.groups).some((g) => sessionShownBy(after, g) !== null)
        if (anyShown) expect(hasTab, `${where}: the selection has no tab`).toBe(true)
        else expect(id === null || hasTab, `${where}: a session with no tab is selected`).toBe(true)
        const shownHere = sessionShownBy(after, after.activeGroupId)
        if (shownHere)
          expect(id, `${where}: the active group shows another session`).toBe(shownHere)
        // A session never has two tabs.
        const targets = Object.values(after.tabs)
          .filter((t) => t.kind === 'session')
          .map((t) => t.target)
        expect(new Set(targets).size, `${where}: a session has two tabs`).toBe(targets.length)
      }
    }
  }, 120_000)
})
