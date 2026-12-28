import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp } from './fixtures/launch-app'
import { connectMcp, type McpClient } from './fixtures/mcp-client'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { realTmpdir } from '../../helpers/tmp'

/**
 * Canvas export S-1 — the board leaves the pane, in the BUILT app (spec
 * `docs/specs/2026-12-28-canvas-export/spec.md`, AC-1 to AC-5).
 *
 * The tests run in order in one app. The system's save dialog is replaced in the main process, so
 * the test says where the operator saved and reads what the app proposed.
 *
 * Requires `npm run build` first. NO `--remote-debugging-port` (see `launch-app.ts`).
 */

const WIDTH = 1600
const HEIGHT = 900
const STARTUP_TIMEOUT = 30_000
const NOW = '2026-12-28T12:00:00.000Z'

let app: ElectronApplication
let page: Page
let userData: string
let folder: string
let mcp: McpClient

const canvasDir = (): string => join(folder, '.harnu', 'out', 'canvas')
const boardPath = (name: string): string => join(canvasDir(), `${name}.harnucanvas.json`)

/** The board last opened: a second board may sit in another tab group, both on screen. */
let current = ''
const pane = (): Locator =>
  page.getByTestId('diagram-pane').filter({
    has: page.getByText(`${current}.harnucanvas.json`, { exact: true }),
    visible: true
  })
const exportButton = (): Locator => pane().getByTestId('diagram-export')
const menu = (): Locator => page.getByRole('menu', { name: 'Export board' })
const item = (name: string): Locator => menu().getByRole('menuitem', { name })
const toast = (title: string): Locator => page.getByText(title, { exact: true })

interface FileNode {
  id: string
  x: number
  y: number
  width?: number
  height?: number
  shape?: string
  label?: string
  props?: Record<string, unknown>
}

function writeBoard(
  name: string,
  nodes: FileNode[],
  edges: { id: string; source: string; target: string; label?: string }[] = []
): string {
  mkdirSync(canvasDir(), { recursive: true })
  const doc = {
    capycanvas: 1,
    meta: { createdAt: NOW, updatedAt: NOW },
    nodes: nodes.map((n) => ({
      shape: 'box',
      width: 160,
      height: 56,
      label: n.id,
      origin: 'agent',
      ...n
    })),
    edges: edges.map((e) => ({ origin: 'agent', ...e }))
  }
  writeFileSync(boardPath(name), JSON.stringify(doc, null, 2))
  return boardPath(name)
}

/** A solid-colour PNG, built here so the spec holds no binary fixture. */
function solidPng(width: number, height: number, [r, g, b]: number[]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const out = Buffer.alloc(data.length + 12)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 'ascii')
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)) >>> 0, data.length + 8)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.from([0, ...Array.from({ length: width }, () => [r, g, b]).flat()])
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function pngSize(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/**
 * Read back in the page: the corner's colour, how many pixels of the outer 40px ring differ from
 * it (the picture leaves 48px of bare background, where a dot grid would show), and how many
 * pixels of the whole picture are magenta.
 */
async function pixels(png: Buffer): Promise<{ corner: number[]; ring: number; magenta: number }> {
  return page.evaluate(async (data) => {
    const img = new Image()
    img.src = `data:image/png;base64,${data}`
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const all = ctx.getImageData(0, 0, img.width, img.height).data
    const corner = [all[0], all[1], all[2], all[3]]
    let ring = 0
    let magenta = 0
    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        const i = (y * img.width + x) * 4
        if (all[i] > 240 && all[i + 1] < 15 && all[i + 2] > 240) magenta++
        const rim = x < 40 || y < 40 || x >= img.width - 40 || y >= img.height - 40
        if (rim && corner.some((v, c) => Math.abs(all[i + c] - v) > 2)) ring++
      }
    }
    return { corner, ring, magenta }
  }, png.toString('base64'))
}

/** The theme's `--color-bg`, as the page paints it. */
async function background(): Promise<number[]> {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--color-bg')
    ctx.fillRect(0, 0, 1, 1)
    return [...ctx.getImageData(0, 0, 1, 1).data]
  })
}

/** Replaces the system's save dialog: `target` is where the operator saves, `null` cancels. */
async function answerDialog(target: string | null): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    const g = globalThis as { __saveDialogs?: unknown[] }
    g.__saveDialogs = []
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      g.__saveDialogs!.push(args[args.length - 1])
      return filePath === null ? { canceled: true, filePath: '' } : { canceled: false, filePath }
    }) as typeof dialog.showSaveDialog
  }, target)
}

const dialogs = (): Promise<{ defaultPath?: string }[]> =>
  app.evaluate(
    () => (globalThis as { __saveDialogs?: { defaultPath?: string }[] }).__saveDialogs ?? []
  )

/** What the clipboard holds as a PNG, base64, or `null`. */
const clipboardPng = (): Promise<string | null> =>
  app.evaluate(async ({ clipboard }) => {
    for (const entry of await clipboard.read()) {
      if (!entry.types.includes('image/png')) continue
      const blob = (await entry.getType('image/png')) as Blob
      return Buffer.from(await blob.arrayBuffer()).toString('base64')
    }
    return null
  })

async function save(to: string): Promise<Buffer> {
  await answerDialog(to)
  await exportButton().click()
  await item('Save PNG…').click()
  await expect.poll(() => existsSync(to), { timeout: STARTUP_TIMEOUT }).toBe(true)
  await expect(toast('PNG saved').first()).toBeVisible()
  return readFileSync(to)
}

async function open(name: string): Promise<void> {
  current = name
  await mcp.call('open_file', { folder, path: boardPath(name) })
  await page.getByText(basename(folder), { exact: true }).first().click()
  const tab = page.getByRole('tab', { name: new RegExp(`^${name}\\.harnucanvas`) })
  await tab.first().click()
  await expect(pane()).toHaveCount(1)
}

function seedTranscript(home: string, cwd: string): void {
  const dir = join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  const sessionId = randomUUID()
  const line = {
    type: 'user',
    entrypoint: 'cli',
    cwd,
    sessionId,
    uuid: randomUUID(),
    timestamp: new Date().toISOString(),
    message: { role: 'user', content: 'Export the board.' }
  }
  writeFileSync(join(dir, `${sessionId}.jsonl`), `${JSON.stringify(line)}\n`)
}

async function connect(): Promise<void> {
  await expect
    .poll(
      () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
      { timeout: STARTUP_TIMEOUT }
    )
    .toBe(true)
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [WIDTH, HEIGHT]
  )
  const status = (await page.evaluate(() =>
    (
      window as unknown as { api: { mcpSetEnabled(v: boolean): Promise<unknown> } }
    ).api.mcpSetEnabled(true)
  )) as { enabled: boolean; port: number }
  const cfg = JSON.parse(readFileSync(join(userData, 'harnu.mcp.json'), 'utf8')) as {
    mcpServers: Record<string, { headers?: Record<string, string> }>
  }
  const token = String(cfg.mcpServers.harnu?.headers?.Authorization ?? '').replace(/^Bearer /, '')
  mcp = await connectMcp(status.port, token)
  await mcp.call('adopt_folder', { folder })
  await expect
    .poll(async () => JSON.stringify(await mcp.call('get_fleet', {})), { timeout: STARTUP_TIMEOUT })
    .toContain(`"folderAlias":"${basename(folder)}"`)
}

test.describe.configure({ mode: 'serial' })

test.describe('canvas export: the board leaves the pane', () => {
  test.beforeAll(async () => {
    userData = mkdtempSync(join(realTmpdir(), 'harnu-ci-export-'))
    folder = mkdtempSync(join(realTmpdir(), 'harnu-ci-export-board-'))
    seedTranscript(userData, folder)
    app = await launchApp({ userData })
    page = await app.firstWindow()
    await connect()
  })

  test.afterAll(async () => {
    // The boards keep unsaved edits, so quitting asks first: answer it.
    await app?.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const options = args[args.length - 1] as { cancelId?: number }
        return { response: options.cancelId === 0 ? 1 : 0, checkboxChecked: false }
      }) as typeof dialog.showMessageBox
    })
    await app?.close()
    await expect(() => {
      if (userData) rmSync(userData, { recursive: true, force: true })
      if (folder) rmSync(folder, { recursive: true, force: true })
    }).toPass({ timeout: 20_000 })
  })

  test('saves a PNG of the board as shown', async () => {
    writeBoard(
      'shown',
      [
        { id: 'plan', x: 0, y: 0, label: 'Plan' },
        { id: 'build', x: 280, y: 0, label: 'Build' }
      ],
      [{ id: 'e1', source: 'plan', target: 'build', label: 'then' }]
    )
    await open('shown')

    const before = await save(join(folder, 'saved-before.png'))
    // What the app proposed: the board's name.
    const [proposed] = await dialogs()
    expect(basename(proposed.defaultPath ?? '')).toBe('shown.png')
    // 2 pixels per board unit: 440 x 56 of board, 24 units around it.
    expect(pngSize(before)).toEqual({ width: (440 + 48) * 2, height: (56 + 48) * 2 })
    const plain = await pixels(before)
    expect(plain.corner, 'the theme’s solid background').toEqual(await background())
    expect(plain.ring, 'no grid dot or toolbar in the margin').toBe(0)

    // A selected and hovered node adds no handle, outline or port to the picture.
    await pane().locator('g.x6-node[data-cell-id="plan"]').click()
    await pane().locator('g.x6-node[data-cell-id="plan"]').hover()
    const selected = await save(join(folder, 'saved-selected.png'))
    expect(selected.equals(before), 'the selection is not in the picture').toBe(true)

    // An unsaved node is: it widens the picture, and the file does not learn of it.
    const file = readFileSync(boardPath('shown'))
    await pane().getByRole('button', { name: 'Rectangle', exact: false }).click()
    const host = (await pane().getByTestId('diagram-canvas-host').boundingBox())!
    // Bottom left: toasts sit at the bottom right.
    await page.mouse.click(host.x + 90, host.y + host.height - 80)
    // A name being typed is committed by the export.
    await page.getByTestId('diagram-rename-input').fill('Unsaved')
    const unsaved = await save(join(folder, 'saved-unsaved.png'))
    expect(pngSize(unsaved).width).toBeGreaterThan(pngSize(before).width)
    expect(pngSize(unsaved).height).toBeGreaterThan(pngSize(before).height)
    expect(readFileSync(boardPath('shown')).equals(file), 'the board file is untouched').toBe(true)
    await expect(pane().getByTestId('diagram-dirty-dot')).toBeVisible()
    await expect(pane().getByTestId('diagram-save')).toBeEnabled()
    await expect(pane().locator('g.x6-node', { hasText: 'Unsaved' })).toHaveCount(1)

    // Cancelling says nothing and writes nothing.
    await expect(toast('PNG saved')).toHaveCount(0, { timeout: 10_000 })
    await answerDialog(null)
    await exportButton().click()
    await item('Save PNG…').click()
    await expect.poll(async () => (await dialogs()).length).toBe(1)
    await expect(exportButton()).toBeEnabled()
    await expect(toast('PNG saved')).toHaveCount(0)
    await expect(toast("Couldn't save the PNG")).toHaveCount(0)

    // A save that fails says why.
    await answerDialog(join(folder, 'no-such-folder', 'x.png'))
    await exportButton().click()
    await item('Save PNG…').click()
    await expect(toast("Couldn't save the PNG").first()).toBeVisible()
    await expect(page.getByText('ENOENT', { exact: false }).first()).toBeVisible()
  })

  test('copies the board as an image', async () => {
    writeBoard('copied', [
      { id: 'one', x: 0, y: 0, label: 'One' },
      { id: 'two', x: 0, y: 140, label: 'Two' }
    ])
    await open('copied')
    await app.evaluate(({ clipboard }) => clipboard.clear())

    await exportButton().click()
    await item('Copy image').click()
    await expect(toast('Image copied').first()).toBeVisible()
    const copied = await clipboardPng()
    expect(copied, 'a PNG is on the clipboard').not.toBeNull()
    const png = Buffer.from(copied!, 'base64')
    expect(pngSize(png)).toEqual({ width: (160 + 48) * 2, height: (196 + 48) * 2 })
    // The clipboard re-encodes the picture, so it is compared by what it shows.
    const saved = await save(join(folder, 'copied.png'))
    expect(await pixels(png)).toEqual(await pixels(saved))

    // A copy that fails says why.
    await app.evaluate(({ clipboard }) => {
      const g = globalThis as { __write?: typeof clipboard.write }
      g.__write = clipboard.write.bind(clipboard)
      clipboard.write = async () => {
        throw new Error('the clipboard is busy')
      }
    })
    await exportButton().click()
    await item('Copy image').click()
    await expect(toast("Couldn't copy the image").first()).toBeVisible()
    await expect(page.getByText('the clipboard is busy', { exact: false }).first()).toBeVisible()
    await app.evaluate(({ clipboard }) => {
      clipboard.write = (globalThis as { __write?: typeof clipboard.write }).__write!
    })

    // A board wider than the session's picture may be: what is copied has the export's size.
    writeBoard('copied-wide', [
      { id: 'left', x: 0, y: 0, label: 'Left' },
      { id: 'right', x: 1200, y: 0, label: 'Right' }
    ])
    await open('copied-wide')
    await app.evaluate(({ clipboard }) => clipboard.clear())
    await exportButton().click()
    await item('Copy image').click()
    await expect.poll(clipboardPng, { timeout: STARTUP_TIMEOUT }).not.toBeNull()
    expect(pngSize(Buffer.from((await clipboardPng())!, 'base64'))).toEqual({
      width: (1360 + 48) * 2,
      height: (56 + 48) * 2
    })
  })

  // The first open of a pane is its own case: the menu has no place yet. One fresh pane per key.
  for (const key of ['Enter', 'Space', 'ArrowDown']) {
    test(`the first keyboard open focuses a row: ${key}`, async () => {
      const name = `first-${key.toLowerCase()}`
      writeBoard(name, [{ id: 'solo', x: 0, y: 0, label: 'Solo' }])
      await open(name)
      await exportButton().focus()
      await page.keyboard.press(key)
      await expect(item('Copy image')).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(menu()).toBeHidden()
    })
  }

  test('the export menu', async () => {
    writeBoard('menu', [{ id: 'solo', x: 0, y: 0, label: 'Solo' }])
    await open('menu')
    const button = exportButton()
    await expect(button).toHaveAccessibleName('Export board')
    await expect(button).toHaveAttribute('title', 'Export board')

    // Mouse: it opens and closes, and no header button moves.
    const boxes = (): Promise<{ x: number; y: number; width: number; height: number }[]> =>
      pane()
        .locator('header button')
        .evaluateAll((all) =>
          all.map((el) => {
            const { x, y, width, height } = el.getBoundingClientRect()
            return { x, y, width, height }
          })
        )
    const shut = await boxes()
    expect(shut).toHaveLength(5)
    for (const box of shut) expect([box.width, box.height]).toEqual([18, 18])
    // One line, equal gaps.
    for (const box of shut) expect(box.y + box.height / 2).toBe(shut[0].y + shut[0].height / 2)
    const gaps = shut.slice(1).map((box, i) => box.x - (shut[i].x + shut[i].width))
    for (const gap of gaps) expect(gap).toBeCloseTo(gaps[0], 1)
    // The export button is the one before Reload.
    await expect(pane().locator('header button').nth(3)).toHaveAttribute(
      'data-testid',
      'diagram-export'
    )
    await button.click()
    await expect(menu()).toBeVisible()
    await expect(menu().getByRole('menuitem')).toHaveText(['Copy image', 'Save PNG…'])
    expect(await boxes()).toEqual(shut)
    const under = (await menu().boundingBox())!
    expect(under.y).toBeGreaterThanOrEqual(shut[3].y + shut[3].height)
    await button.click()
    await expect(menu()).toBeHidden()

    // A click outside closes it.
    await button.click()
    await pane()
      .getByTestId('diagram-canvas-host')
      .click({ position: { x: 20, y: 200 } })
    await expect(menu()).toBeHidden()

    // Keyboard.
    for (const key of ['Enter', 'Space', 'ArrowDown']) {
      await button.focus()
      await page.keyboard.press(key)
      await expect(item('Copy image'), key).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(menu()).toBeHidden()
      await expect(button, `focus is back after ${key}`).toBeFocused()
    }
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowDown')
    await expect(item('Save PNG…')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(item('Copy image'), 'it wraps').toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(item('Save PNG…')).toBeFocused()
    await page.keyboard.press('Home')
    await expect(item('Copy image')).toBeFocused()
    await page.keyboard.press('End')
    await expect(item('Save PNG…')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(menu()).toBeHidden()

    await app.evaluate(({ clipboard }) => clipboard.clear())
    await button.focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await expect.poll(clipboardPng, { timeout: STARTUP_TIMEOUT }).not.toBeNull()
    await expect(menu()).toBeHidden()
    // The button is busy while the picture is drawn, and keeps the keyboard.
    await expect(toast('Image copied').last()).toBeVisible()
    await expect(button, 'the focus stays after an export').toBeFocused()

    // Esc with the menu open by the mouse closes the menu and leaves the tool alone.
    await pane().getByRole('button', { name: 'Hand', exact: false }).click()
    await button.click()
    await page.keyboard.press('Escape')
    await expect(menu()).toBeHidden()
    await expect(pane().getByRole('button', { name: 'Hand', exact: false })).toHaveAttribute(
      'aria-pressed',
      'true'
    )

    // It follows its neighbours in a dark and a light theme.
    for (const theme of ['default-dark', 'light', 'tokyo-night']) {
      await page.evaluate((id) => document.documentElement.setAttribute('data-theme', id), theme)
      await page.mouse.move(0, 0)
      // Polled: the colours are in a 150ms transition just after a hover or a theme change.
      const colours = (): Promise<string[]> =>
        pane()
          .locator('header button:not([disabled])')
          .evaluateAll((all) => all.map((el) => getComputedStyle(el).color))
      await expect
        .poll(async () => new Set(await colours()).size, { message: `${theme}: one idle colour` })
        .toBe(1)
      expect((await colours()).length, `${theme}: export and reload are idle`).toBe(2)
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'default-dark'))

    // Disabled on an empty board, enabled by its first node, saved or not.
    writeBoard('nothing', [])
    await open('nothing')
    await expect(exportButton()).toBeDisabled()
    await expect(exportButton()).toHaveAttribute('title', 'Export board')
    await pane()
      .getByTestId('diagram-canvas-host')
      .dblclick({ position: { x: 300, y: 300 } })
    await page.getByTestId('diagram-rename-input').fill('First')
    await page.keyboard.press('Enter')
    await expect(exportButton()).toBeEnabled()
    await pane().getByTestId('diagram-undo').click()
    await expect(exportButton()).toBeDisabled()
  })

  test('draws a large board and a board with a picture at 2 pixels per unit', async () => {
    mkdirSync(join(canvasDir(), 'assets'), { recursive: true })
    writeFileSync(join(canvasDir(), 'assets', 'magenta.png'), solidPng(40, 40, [255, 0, 255]))
    writeBoard('pictured', [
      { id: 'note', x: 0, y: 0, label: 'Note' },
      {
        id: 'shot',
        x: 220,
        y: 0,
        width: 120,
        height: 120,
        shape: 'image',
        label: 'Shot',
        props: { src: 'assets/magenta.png' }
      },
      {
        id: 'card',
        x: 380,
        y: 0,
        width: 280,
        height: 120,
        shape: 'harnu/mockup-card',
        label: '',
        props: { title: 'Export', body: 'A card drawn as HTML', badge: 'draft' }
      }
    ])
    await open('pictured')
    const pictured = await save(join(folder, 'pictured.png'))
    expect((await pixels(pictured)).magenta, 'the image is in it').toBeGreaterThan(10_000)

    writeBoard(
      'hundred',
      Array.from({ length: 100 }, (_, i) => ({
        id: `n${i}`,
        x: (i % 10) * 220,
        y: Math.floor(i / 10) * 140,
        label: `Step ${i + 1}`
      })),
      Array.from({ length: 99 }, (_, i) => ({ id: `e${i}`, source: `n${i}`, target: `n${i + 1}` }))
    )
    await open('hundred')
    const started = Date.now()
    const hundred = await save(join(folder, 'hundred.png'))
    test.info().annotations.push({
      type: 'large-board-export-ms',
      description: String(Date.now() - started)
    })
    expect(pngSize(hundred).width).toBeGreaterThan(4000)

    // The verb writes the same size from the saved file, and `ids` keeps only those nodes.
    const all = await mcp.call('export_canvas', {
      folder,
      path: boardPath('hundred'),
      format: 'png'
    })
    expect(all.path).toBe(join(canvasDir(), 'exports', 'hundred.png'))
    expect(all).toMatchObject({ format: 'png', scale: 2, ...pngSize(hundred) })
    expect(all.bytes).toBe(readFileSync(String(all.path)).length)
    const two = await mcp.call('export_canvas', {
      folder,
      path: boardPath('hundred'),
      format: 'png',
      ids: ['n0', 'n2'],
      out: 'two.png'
    })
    expect(two).toMatchObject({ width: (600 + 48) * 2, height: (56 + 48) * 2, scale: 2 })
    // n1 stands between them and is not named: nothing but background is drawn in its place.
    const gap = await page.evaluate(
      async (data) => {
        const img = new Image()
        img.src = `data:image/png;base64,${data}`
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.width
        canvas.height = img.height
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        const { data: rgba } = ctx.getImageData((220 + 24) * 2, 0, 160 * 2, img.height)
        const first = `${rgba[0]},${rgba[1]},${rgba[2]}`
        let other = 0
        for (let i = 0; i < rgba.length; i += 4)
          if (`${rgba[i]},${rgba[i + 1]},${rgba[i + 2]}` !== first) other++
        return other
      },
      readFileSync(join(folder, 'two.png')).toString('base64')
    )
    expect(gap).toBe(0)

    // A board too wide for 2 is drawn with a side of 8192 px.
    writeBoard('wide', [
      { id: 'left', x: 0, y: 0 },
      { id: 'right', x: 6000, y: 0 }
    ])
    const wide = await mcp.call('export_canvas', {
      folder,
      path: boardPath('wide'),
      format: 'png'
    })
    expect(wide.width).toBe(8192)
    expect(pngSize(readFileSync(String(wide.path))).width).toBe(8192)
  })
})
