import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { launchApp } from './fixtures/launch-app'
import { TEST_SHELL_ENV, quitApp, removeHome, waitForPrompt } from './fixtures/app-lifecycle'
import { realTmpdir } from '../../helpers/tmp'

/**
 * A terminal shown again after its group changed size while it was hidden (S-12 delta 3). xterm 6 pauses its renderer
 * while its screen is off the page; a resize made before it sees the screen again reached the buffer but not the
 * renderer, and the viewport then clamped the view to the old canvas height: the terminal came back N rows above its
 * live screen (N = old rows - new rows), its last lines and its prompt out of view.
 *
 * The last line a terminal printed is a solid bar of one colour (truecolor, magenta for a session, cyan for the
 * shell), so "the last line is in view" is read from the screen's own pixels, whichever renderer draws it (a session
 * draws with WebGL, a Terminal tab with the DOM). Built app, throwaway `HOME`, neutral folders, one per test, each
 * with three sessions whose stand-in `claude` prints 300 lines and the bar, then waits; a Terminal tab runs
 * `/bin/sh`. Requires `npm run build` first. Set `HARNU_EVIDENCE_DIR` to keep captures.
 *
 * Every test runs on the default route (the data port, S-4b). The one that counts resizes runs again on the IPC
 * route (`HARNU_PTY_PORT=0`). The count is taken at the PTY, by a program in the terminal that logs each size it
 * is given, so it holds on either route; `pty:resize` on `ipcMain` only says which route carried it.
 */

const FOLDERS = [
  'api-gateway',
  'web-api',
  'portal',
  'example-web',
  'api-core',
  'web-docs',
  'web-admin',
  'web-mall'
] as const
type Name = (typeof FOLDERS)[number]
const sessionsOf = (name: Name): string[] =>
  Array.from(
    { length: 3 },
    (_, n) => `eeeeee${FOLDERS.indexOf(name)}${n}-0000-4000-8000-000000000013`
  )

const MAGENTA = [255, 0, 255] as const
const CYAN = [0, 255, 255] as const
/** A 60-cell bar in one colour, then a new line: what a session and the shell print last. */
const bar = ([r, g, b]: readonly number[]): string =>
  `printf '\\033[48;2;${r};${g};${b}m%60s\\033[0m\\n' ''`
const SHELL_END = 'SHELL-END'
/** More than a screen of shell output, ending with a line of text and the cyan bar. */
const SHELL_OUTPUT = `seq -f 'shell line %g' 1 300; echo ${SHELL_END}; ${bar(CYAN)}`
const EVIDENCE = process.env.HARNU_EVIDENCE_DIR ?? ''
/**
 * Run in a terminal: appends `cols rows` to the file in its first argument, once when it starts and then each time
 * the PTY's size changes. It prints nothing.
 */
const WINCH_LOGGER = `const { appendFileSync } = require('node:fs')
const log = () => appendFileSync(process.argv[2], process.stdout.columns + ' ' + process.stdout.rows + '\\n')
process.stdout.on('resize', log)
log()
setInterval(() => {}, 1000)
`

interface PiniaHost {
  __vue_app__: {
    config: { globalProperties: { $pinia: { _s: Map<string, Record<string, unknown>> } } }
  }
}

/** One painted frame of the Terminal tab: its row count and where its SHELL-END line sits. */
interface Frame {
  rows: number
  top: number | null
  bottom: number | null
  clip: number
}

let home = ''
let app: ElectronApplication
let page: Page
const folder = (name: string): string => join(home, 'Workspace', 'org', name)

function seedFolder(name: Name): string {
  const path = folder(name)
  mkdirSync(path, { recursive: true })
  const dir = join(home, '.claude', 'projects', path.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  const sessions = sessionsOf(name)
  sessions.forEach((sessionId, i) => {
    const line = {
      type: 'user',
      message: { role: 'user', content: `Task ${i + 1} in ${name}` },
      cwd: path,
      sessionId,
      timestamp: new Date(Date.now() - (sessions.length - i) * 60_000).toISOString(),
      uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-0000000000f6`,
      version: '2.1.0'
    }
    writeFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify(line) + '\n')
  })
  return path
}

function seed(): string {
  home = mkdtempSync(join(realTmpdir(), 'harnu-terminal-reattach-'))
  const bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  const paths = FOLDERS.map((name) => seedFolder(name))
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: paths.map((path) => ({
        path,
        alias: path.split('/').pop(),
        addedAt: new Date().toISOString(),
        worktrees: []
      })),
      hiddenPaths: []
    })
  )
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh\ni=1\nwhile [ $i -le 300 ]; do echo "session line $i"; i=$((i+1)); done\n${bar(MAGENTA)}\nexec sleep 600\n`
  )
  chmodSync(join(bin, 'claude'), 0o755)
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, 'docker'), 0o755)
  writeFileSync(join(home, 'winch.js'), WINCH_LOGGER)
  writeFileSync(
    join(home, 'long.txt'),
    Array.from({ length: 400 }, (_, i) => `file line ${i + 1}`).join('\n') + '\n'
  )
  return bin
}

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
const sessionTab = (id: string) => page.locator(`[data-tab][data-session-id="${id}"]`)
const terminalTab = () => page.locator('[data-tab][data-tab-kind="terminal"]')
const shown = (group: Locator) => group.locator('.xterm:visible')
const groupOf = (tab: Locator) => groups().filter({ has: tab })

/** The rows a Terminal tab draws (the DOM renderer), as text, top to bottom. */
async function rowsOf(group: Locator): Promise<string[]> {
  return shown(group)
    .locator('.xterm-rows > div')
    .evaluateAll((rows) => rows.map((row) => (row.textContent ?? '').trimEnd()))
}

/** How many pixels of `rgb` the shown terminal of `group` has on screen. */
async function pixelsOf(group: Locator, [r, g, b]: readonly number[]): Promise<number> {
  const box = await shown(group).boundingBox()
  if (!box) return 0
  const shot = PNG.sync.read(await page.screenshot({ clip: box, scale: 'css' }))
  let n = 0
  for (let i = 0; i < shot.data.length; i += 4) {
    if (
      Math.abs(shot.data[i]! - r) < 12 &&
      Math.abs(shot.data[i + 1]! - g) < 12 &&
      Math.abs(shot.data[i + 2]! - b) < 12
    )
      n++
  }
  return n
}

/** The last line the terminal printed, its bar, is on screen: not the rows above it. */
async function expectEndInView(
  group: Locator,
  rgb: readonly number[],
  label: string
): Promise<void> {
  await expect
    .poll(() => pixelsOf(group, rgb), { message: `${label}: the last line is in view` })
    .toBeGreaterThan(200)
}

async function size(width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]?.setContentSize(w, h),
    [width, height] as const
  )
  await expect
    .poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight]))
    .toEqual([width, height])
}

async function capture(name: string): Promise<void> {
  if (!EVIDENCE) return
  mkdirSync(EVIDENCE, { recursive: true })
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`) })
}

async function open(sessionId: string): Promise<void> {
  await call('sessions', 'select', sessionId)
  await expect(sessionTab(sessionId)).toHaveAttribute('aria-selected', 'true')
}

async function selectFolder(name: Name): Promise<void> {
  await page
    .locator(`[data-tree-folder]:has([data-folder-path="${folder(name)}"]) [data-folder-head]`)
    .first()
    .click()
}

/** Open the folder's three sessions in one group, each having printed its output; the last one is shown. */
async function openFolder(name: Name): Promise<string[]> {
  const ids = sessionsOf(name)
  for (const id of ids) {
    await open(id)
    await expectEndInView(groupOf(sessionTab(id)), MAGENTA, `session ${id.slice(0, 8)} printed`)
  }
  return ids
}

/** Open a Terminal tab in the active group of `name` and run `command` in it. */
async function openTerminal(name: Name, command = SHELL_OUTPUT): Promise<Locator> {
  await call('helpers', 'addShellHelper', folder(name), folder(name))
  const tab = terminalTab()
  await expect(tab).toHaveCount(1)
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  const xterm = shown(groupOf(tab))
  await waitForPrompt(xterm)
  await xterm.click()
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
  if (command === SHELL_OUTPUT) await expectEndInView(groupOf(tab), CYAN, 'the shell printed')
  return tab
}

/** Close the folder's Terminal tab: the next test opens its own. */
async function closeTerminal(name: Name): Promise<void> {
  const id = await terminalTab().getAttribute('data-tab-id')
  if (id) await call('helpers', 'removeHelper', folder(name), id)
  await expect(terminalTab()).toHaveCount(0)
}

/** A fresh home, the built app on it, and main keeping every `pty:resize` it is sent. */
async function startApp(env: Record<string, string> = {}): Promise<void> {
  const bin = seed()
  app = await launchApp({
    userData: home,
    env: { PATH: `${bin}:${process.env.PATH ?? ''}`, ...TEST_SHELL_ENV, ...env }
  })
  page = await app.firstWindow()
  // `firstWindow()` resolves as soon as the window exists, while the renderer is still loading its page. Any
  // `page.evaluate` before that load ends (`size()` polls one) dies with "Execution context was destroyed, most
  // likely because of a navigation". Wait for the app to be on screen first.
  await page.waitForLoadState('load')
  await expect(page.locator('[data-folder-head]').first()).toBeVisible({ timeout: 20_000 })
  await size(1280, 800)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true })
  while ((await dismiss.count()) > 0) await dismiss.first().click()
  // Every PTY resize main receives, in order: [pty id, cols, rows].
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { reattachResizes: Array<[string, number, number]> }
    g.reattachResizes = []
    ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) =>
      g.reattachResizes.push([id, cols, rows])
    )
  })
}

async function stopApp(): Promise<void> {
  await quitApp(app)
  removeHome(home)
}

/** The `pty:resize` messages main got since the last {@link forgetIpcResizes}: [pty id, cols, rows]. */
function ipcResizes(): Promise<Array<[string, number, number]>> {
  return app.evaluate(
    () =>
      (globalThis as unknown as { reattachResizes: Array<[string, number, number]> })
        .reattachResizes
  )
}

async function forgetIpcResizes(): Promise<void> {
  await app.evaluate(() => {
    ;(globalThis as unknown as { reattachResizes: unknown[] }).reattachResizes.length = 0
  })
}

async function getsItsNewSizeOnce(route: 'port' | 'ipc'): Promise<void> {
  const [s1] = await openFolder('web-admin')
  const log = join(home, 'winch.log')
  const logger = `'${process.execPath}' '${join(home, 'winch.js')}' '${log}'`
  const terminal = await openTerminal('web-admin', `${SHELL_OUTPUT}; ${logger}`)
  const group = groupOf(terminal)
  const given = (): string[] =>
    readFileSync(log, { encoding: 'utf8', flag: 'a+' }).split('\n').filter(Boolean)
  await expect.poll(() => given().length, { message: 'the size logger is running' }).toBe(1)
  await expectEndInView(group, CYAN, 'the shell printed')
  await open(s1!)
  await size(1280, 560)
  await forgetIpcResizes()
  const before = given().length
  // Every frame from the click on, as painted: where the SHELL-END line of the Terminal tab sits. Sampled in a
  // ResizeObserver callback, which runs after xterm has drawn the frame and before it is painted.
  await page.evaluate(() => {
    const w = window as unknown as { reattachFrames: Frame[] }
    w.reattachFrames = []
    const sample = (): void => {
      // The terminal's host, which clips it, is what a person sees of it.
      const xterm = [...document.querySelectorAll<HTMLElement>('.xterm')].find(
        (el) =>
          el.offsetParent !== null &&
          (el.querySelector('.xterm-rows')?.textContent ?? '').includes('shell line')
      )
      if (!xterm) return
      const rows = [...xterm.querySelectorAll<HTMLElement>('.xterm-rows > div')]
      const end = rows.find((row) => (row.textContent ?? '').includes('SHELL-END'))
      const box = end?.getBoundingClientRect()
      w.reattachFrames.push({
        rows: rows.length,
        top: box ? Math.round(box.top) : null,
        bottom: box ? Math.round(box.bottom) : null,
        clip: Math.round((xterm.parentElement ?? xterm).getBoundingClientRect().bottom)
      })
    }
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none'
    document.body.appendChild(probe)
    const observer = new ResizeObserver(sample)
    observer.observe(probe)
    let n = 0
    const tick = (): void => {
      probe.style.width = `${(n % 2) + 1}px`
      if (++n < 90) requestAnimationFrame(tick)
      else {
        observer.disconnect()
        probe.remove()
      }
    }
    requestAnimationFrame(tick)
  })
  await terminal.click()
  await expectEndInView(group, CYAN, 'the Terminal tab')
  const final = (await rowsOf(group)).length
  const frames = await page.evaluate(
    () => (window as unknown as { reattachFrames: Frame[] }).reattachFrames
  )
  await expect
    .poll(() => given().length, { message: 'the PTY has its new size' })
    .toBeGreaterThan(before)
  const sizes = given().slice(before)
  expect(sizes.length, 'the terminal gets its new size once').toBe(1)
  expect(Number(sizes[0]!.split(' ')[1]), 'at the rows it shows').toBe(final)
  const sentOverIpc = await ipcResizes()
  if (route === 'port') expect(sentOverIpc, 'the resize left on the data port').toEqual([])
  else expect(sentOverIpc.length, 'the resize went over IPC').toBeGreaterThan(0)
  expect(frames.length).toBeGreaterThan(0)
  const last = frames[frames.length - 1]!
  expect(last.rows, 'the last frame has the new size').toBe(final)
  expect(
    frames.filter(
      (f) =>
        f.top === null || Math.abs(f.top - last.top!) > 1 || f.bottom === null || f.bottom > f.clip
    ),
    'from its first frame on screen, the last line is in view and does not move'
  ).toEqual([])
  await closeTerminal('web-admin')
  await size(1280, 800)
}

test.describe('a terminal shown again after its group changed size (S-12 delta 3)', () => {
  test.beforeAll(() => startApp())
  test.afterAll(stopApp)

  test('by a split', async () => {
    const [s1, s2] = await openFolder('api-gateway')
    const terminal = await openTerminal('api-gateway')
    // A session is shown and moves to a new group below: the group it leaves, holding the other session and the
    // Terminal tab, both hidden, gets shorter.
    await open(s1!)
    await groups()
      .first()
      .locator('[data-tab-split]')
      .click({ modifiers: ['Shift'] })
    await expect(groups()).toHaveCount(2)
    const top = groups().first()
    await terminal.click()
    await expectEndInView(top, CYAN, 'the Terminal tab')
    await sessionTab(s2!).click()
    await expectEndInView(top, MAGENTA, 'the session tab')
    await capture('delta3-split')
    await closeTerminal('api-gateway')
  })

  test('by a window resize', async () => {
    const [s1, s2] = await openFolder('web-api')
    const terminal = await openTerminal('web-api')
    await open(s1!)
    await size(1280, 560)
    const group = groups().first()
    await terminal.click()
    await expectEndInView(group, CYAN, 'the Terminal tab')
    await sessionTab(s2!).click()
    await expectEndInView(group, MAGENTA, 'the session tab')
    await closeTerminal('web-api')
    await size(1280, 800)
  })

  test('by a maximize and back', async () => {
    const [s1, s2, s3] = await openFolder('portal')
    const terminal = await openTerminal('portal')
    // Two groups one above the other; the top one holds the Terminal tab and two sessions.
    await open(s1!)
    await groups()
      .first()
      .locator('[data-tab-split]')
      .click({ modifiers: ['Shift'] })
    await expect(groups()).toHaveCount(2)
    const top = groups().first()
    await sessionTab(s3!).click()
    const id = await top.getAttribute('data-group-id')
    // Maximized, the hidden ones are shown taller: they grow.
    await call('tabs', 'toggleMaximize', folder('portal'), id)
    await terminal.click()
    await expectEndInView(top, CYAN, 'the Terminal tab, grown')
    await sessionTab(s2!).click()
    await expectEndInView(top, MAGENTA, 'the session tab, grown')
    // Hidden again, back to half the height, shown again: they shrink.
    await sessionTab(s3!).click()
    await call('tabs', 'toggleMaximize', folder('portal'), id)
    await terminal.click()
    await expectEndInView(top, CYAN, 'the Terminal tab, back')
    await sessionTab(s2!).click()
    await expectEndInView(top, MAGENTA, 'the session tab, back')
    await closeTerminal('portal')
  })

  test('by a folder switch', async () => {
    const [, s2] = await openFolder('example-web')
    const terminal = await openTerminal('example-web')
    // The shown tab leaves the page with its folder, and the window gets shorter meanwhile.
    await open(sessionsOf('web-mall')[0]!)
    await size(1280, 560)
    await selectFolder('example-web')
    await expect(terminal).toHaveAttribute('aria-selected', 'true')
    await expectEndInView(groups().first(), CYAN, 'the Terminal tab')
    await sessionTab(s2!).click()
    await size(1280, 800)
    await expectEndInView(groups().first(), MAGENTA, 'the session tab, before')
    await open(sessionsOf('web-mall')[0]!)
    await size(1280, 560)
    await selectFolder('example-web')
    await expect(sessionTab(s2!)).toHaveAttribute('aria-selected', 'true')
    await expectEndInView(groups().first(), MAGENTA, 'the session tab')
    await closeTerminal('example-web')
    await size(1280, 800)
  })

  test('a terminal scrolled up stays at the text being read', async () => {
    const [s1] = await openFolder('api-core')
    const terminal = await openTerminal('api-core')
    const group = groupOf(terminal)
    const xterm = shown(group)
    const box = (await xterm.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -200)
    await expect.poll(() => pixelsOf(group, CYAN)).toBe(0)
    const reading = (await rowsOf(group)).filter((row) => row.startsWith('shell line'))
    expect(reading.length).toBeGreaterThan(10)
    const last = reading[reading.length - 1]!
    // Hidden, the window shorter, shown again: still scrolled up, the line at the bottom of the view still there.
    await open(s1!)
    await size(1280, 560)
    await terminal.click()
    await expect
      .poll(() => rowsOf(group), { message: 'still at the text being read' })
      .toContain(last)
    expect(await pixelsOf(group, CYAN), 'not moved to the bottom').toBe(0)
    await closeTerminal('api-core')
    await size(1280, 800)
  })

  test('a full-screen program is unchanged', async () => {
    const [s1] = await openFolder('web-docs')
    const terminal = await openTerminal('web-docs', `less ${join(home, 'long.txt')}`)
    const group = groupOf(terminal)
    await expect.poll(async () => (await rowsOf(group))[0]).toBe('file line 1')
    await open(s1!)
    await size(1280, 560)
    await terminal.click()
    // less draws the file from its first line again, at the new size, with its prompt on the last row.
    await expect
      .poll(async () => {
        const rows = await rowsOf(group)
        const body = rows.slice(0, -1)
        return {
          first: rows[0],
          filled: body.every((row, i) => row === `file line ${i + 1}`),
          prompt:
            rows[rows.length - 1]!.startsWith(':') || rows[rows.length - 1]!.includes('long.txt')
        }
      })
      .toEqual({ first: 'file line 1', filled: true, prompt: true })
    await shown(group).click()
    await page.keyboard.press('q')
    await closeTerminal('web-docs')
    await size(1280, 800)
  })

  test('a terminal shown again gets its new size once, with no jump', () =>
    getsItsNewSizeOnce('port'))
})

test.describe('the same on the IPC route (HARNU_PTY_PORT=0)', () => {
  test.beforeAll(() => startApp({ HARNU_PTY_PORT: '0' }))
  test.afterAll(stopApp)

  test('a terminal shown again gets its new size once, with no jump', () =>
    getsItsNewSizeOnce('ipc'))
})
