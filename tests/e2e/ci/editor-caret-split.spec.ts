import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from './fixtures/launch-app'
import { TEST_SHELL_ENV, quitApp, removeHome } from './fixtures/app-lifecycle'
import { realTmpdir } from '../../helpers/tmp'

/**
 * BUG-389. The tab groups split (an agent opens a tab) and fold back (the tab goes) while a file is edited. Both move
 * the editor in the page, which drops its focus; Harnu gives it back. The caret and the selection stay where they
 * were, also when the window is busy right after the focus returns: CodeMirror only repairs a caret the browser put at
 * the start of the text within 200 ms of the focus, so the focus has to come back with the selection already set.
 *
 * Each change of layout is checked twice: where the selection is at the moment the focus returns (a key that arrives
 * then lands there), and where the keys typed afterwards go.
 *
 * Built app, throwaway `HOME`, a neutral folder. Requires `npm run build` first.
 */

const SESSION = 'dddddd11-0000-4000-8000-000000000389'
/** Longer than CodeMirror's 200 ms repair window. */
const BUSY_MS = 250

interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}

/** The editor's selection as the browser holds it: the text before its start, and what is selected. */
interface Caret {
  before: string
  selected: string
}

interface Probe {
  /** The selection at each return of the focus to the editor, read once the code that focused it has finished. */
  __returns: Caret[]
}

let home = ''
let app: ElectronApplication
let page: Page

const dir = (): string => join(home, 'Workspace', 'org', 'portal')

function seed(): void {
  home = mkdtempSync(join(realTmpdir(), 'harnu-caret-split-'))
  const path = dir()
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'report.md'), '# Report\n')
  const transcripts = join(home, '.claude', 'projects', path.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(transcripts, { recursive: true })
  const line = {
    type: 'user',
    message: { role: 'user', content: 'Task in portal' },
    cwd: path,
    sessionId: SESSION,
    timestamp: new Date(Date.now() - 60_000).toISOString(),
    uuid: 'dddddd11-0000-4000-8000-0000000000f7',
    version: '2.1.0'
  }
  writeFileSync(join(transcripts, `${SESSION}.jsonl`), JSON.stringify(line) + '\n')
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: [{ path, alias: 'portal', addedAt: new Date().toISOString(), worktrees: [] }],
      hiddenPaths: []
    })
  )
}

/** Call one action of a live Pinia store. Page-side only: the app's CSP forbids building a function from text. */
function call(store: string, action: string, ...args: unknown[]): Promise<unknown> {
  return page.evaluate(
    ([store, action, args]) => {
      const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
      const s = vue.config.globalProperties.$pinia._s.get(store)!
      return (s[action] as (...a: unknown[]) => unknown)(...args)
    },
    [store, action, args] as const
  )
}

const groups = () => page.locator('[data-dsqa-part="tab-group"]')
const editor = () => page.locator('.cm-content:visible').first()

/** A new file holding `text`, opened by the operator in edit mode, its editor holding the keyboard. */
async function editFile(name: string, text: string): Promise<string> {
  const path = join(dir(), name)
  writeFileSync(path, text)
  const tab = (await call('helpers', 'addMarkdownHelper', dir(), path, dir(), {
    initialMode: 'edit'
  })) as string
  await expect(editor()).toHaveText(text)
  await editor().click()
  await expect(editor()).toBeFocused()
  return tab
}

/** The caret after the first `column` characters of the only line. */
async function caretAt(column: number): Promise<void> {
  await page.keyboard.press('Home')
  for (let i = 0; i < column; i += 1) await page.keyboard.press('ArrowRight')
}

/** Select `length` characters from where the caret is. */
async function select(length: number): Promise<void> {
  for (let i = 0; i < length; i += 1) await page.keyboard.press('Shift+ArrowRight')
}

const returns = (): Promise<Caret[]> => page.evaluate(() => (window as unknown as Probe).__returns)

/**
 * Change the layout with the keyboard in the editor, and wait until the editor has it again, with the window busy for
 * `BUSY_MS` from the moment it returned. `caret` is the selection it had and must come back with.
 */
async function reshape(
  change: () => Promise<unknown>,
  groupCount: number,
  caret: Caret
): Promise<void> {
  const before = (await returns()).length
  await change()
  await expect(groups()).toHaveCount(groupCount)
  // Not vacuous: the editor did lose the focus and get it back, into a busy window.
  await expect.poll(async () => (await returns()).length).toBeGreaterThan(before)
  await expect(editor()).toBeFocused()
  expect((await returns()).slice(before)).toEqual([caret])
  // The browser reports the selection in a task of its own, after the busy one.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))))
}

/** An agent opens a file, which splits a second group off; then its tab goes, which folds them back into one. */
const agentOpensReport = (): Promise<string> =>
  call('helpers', 'addMarkdownHelper', dir(), join(dir(), 'report.md'), dir(), {
    origin: 'agent'
  }) as Promise<string>

/**
 * Fold the two groups without closing a tab: the other group's tabs join the editor's, behind it. A closed tab is
 * followed by the after-close rule, which focuses the editor itself; here only the layout's own give-back runs.
 */
const foldKeepingTabs = (editorTab: string): Promise<unknown> =>
  page.evaluate(
    ([folder, editorTab]) => {
      interface Group {
        id: string
        tabOrder: string[]
        recentTabIds: string[]
      }
      type Layout = { groups: Record<string, Group> }
      const vue = (document.querySelector('#app') as unknown as PiniaHost).__vue_app__
      const tabs = vue.config.globalProperties.$pinia._s.get('tabs')!
      ;(tabs.update as (folder: string, change: (l: Layout) => Layout) => void)(folder!, (l) => {
        const all = Object.values(l.groups)
        const kept = all.find((g) => g.tabOrder.includes(editorTab!))!
        const joining = all.filter((g) => g !== kept).flatMap((g) => g.tabOrder)
        const group = {
          ...kept,
          tabOrder: [...kept.tabOrder, ...joining],
          recentTabIds: [...kept.recentTabIds, ...joining]
        }
        return {
          ...l,
          root: { type: 'group', groupId: kept.id },
          groups: { [kept.id]: group },
          activeGroupId: kept.id
        }
      })
    },
    [dir(), editorTab] as const
  )

test.describe('the caret stays where it was when the groups split and fold (BUG-389)', () => {
  test.beforeAll(async () => {
    seed()
    app = await launchApp({ userData: home, env: TEST_SHELL_ENV })
    page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('[data-folder-head]').first()).toBeVisible({ timeout: 20_000 })
    const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
    while ((await dismiss.count()) > 0) await dismiss.first().click()
    await page.locator('[data-folder-head]').first().click()
    await page.evaluate((busyMs) => {
      const probe = window as unknown as Probe
      probe.__returns = []
      addEventListener(
        'focusin',
        (e) => {
          const content = e.target as HTMLElement
          if (!content.classList?.contains('cm-content')) return
          // A microtask runs after the call that focused the editor, and before the next key.
          queueMicrotask(() => {
            const selection = getSelection()!
            const lead = document.createRange()
            lead.selectNodeContents(content)
            const range = selection.getRangeAt(0)
            lead.setEnd(range.startContainer, range.startOffset)
            probe.__returns.push({ before: lead.toString(), selected: selection.toString() })
          })
          const end = performance.now() + busyMs
          while (performance.now() < end);
        },
        true
      )
    }, BUSY_MS)
  })

  test.afterAll(async () => {
    await quitApp(app)
    removeHome(home)
  })

  test('the caret survives the split and the fold', async () => {
    const file = await editFile('caret.md', 'abcdef')
    await caretAt(3)

    let report = ''
    await reshape(async () => (report = await agentOpensReport()), 2, {
      before: 'abc',
      selected: ''
    })
    await page.keyboard.type('XY')
    await expect(editor()).toHaveText('abcXYdef')

    await reshape(() => call('helpers', 'removeHelper', dir(), report), 1, {
      before: 'abcXY',
      selected: ''
    })
    await page.keyboard.type('Z')
    await expect(editor()).toHaveText('abcXYZdef')

    await call('helpers', 'removeHelper', dir(), file)
  })

  test('the caret survives a fold that closes no tab', async () => {
    const file = await editFile('moved.md', 'abcdef')
    await caretAt(3)

    let report = ''
    await reshape(async () => (report = await agentOpensReport()), 2, {
      before: 'abc',
      selected: ''
    })
    await reshape(() => foldKeepingTabs(file), 1, { before: 'abc', selected: '' })
    await page.keyboard.type('XY')
    await expect(editor()).toHaveText('abcXYdef')

    await call('helpers', 'removeHelper', dir(), report)
    await call('helpers', 'removeHelper', dir(), file)
  })

  test('a selected range survives the split and the fold', async () => {
    const file = await editFile('range.md', 'abcdefgh')
    await caretAt(2)
    await select(3)

    let report = ''
    await reshape(async () => (report = await agentOpensReport()), 2, {
      before: 'ab',
      selected: 'cde'
    })
    // Typing over the selection proves it is still the same three characters.
    await page.keyboard.type('X')
    await expect(editor()).toHaveText('abXfgh')

    await page.keyboard.press('ArrowRight')
    await select(2)
    await reshape(() => call('helpers', 'removeHelper', dir(), report), 1, {
      before: 'abXf',
      selected: 'gh'
    })
    await page.keyboard.type('Y')
    await expect(editor()).toHaveText('abXfY')

    await call('helpers', 'removeHelper', dir(), file)
  })
})
