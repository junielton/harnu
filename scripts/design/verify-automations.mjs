#!/usr/bin/env node
/**
 * Measures the Automations screens against PRD Appendix A (phase 4 spec, slice S-0).
 *
 *   node scripts/design/verify-automations.mjs          the mockup, every row
 *   node scripts/design/verify-automations.mjs --app    the built app, phase 4 rows only
 *   … --plan                                            print what would run, launch nothing
 *   … --app --phase 8                                   the rows of another phase
 *   … --only overview:p4                                one screen:state, or several with commas
 *   … --app --shots <dir>                               also save a screenshot of each page
 *   node scripts/design/verify-automations.mjs --time   AC-12 in the built app: open time
 *
 * A fixture directory that holds a `make.mjs` is generated into the throwaway userData at
 * launch (its default export is called with `(userData, now)`), so dates stay relative to now;
 * any other fixture directory is copied as it is.
 *
 * `--time` opens the takeover on the 50-automation store (`fixtures/automations/fifty`) once to
 * warm up, then 7 times, and prints the median: from the click on the footer pill until the
 * list's last row is in the DOM, timed with `performance.now()` inside the renderer. It fails
 * above 50 ms (spec AC-12; the 2026-12-09 amendment moved the 50 ms to the built app).
 *
 * Each `screen:state@width` opens in Electron's own Chromium through Playwright's `_electron`
 * launch, the same one the CI e2e job uses, so no `playwright install` is needed. In mockup
 * mode Electron runs THIS file as its main script (a host that only keeps the app alive),
 * and every page is a hidden window whose content box is the row's width. In `--app` mode it
 * launches `out/main/index.js` (build first: `npm run build`), seeds a throwaway
 * userData from `docs/design/automations/app-map.json`, navigates there, sizes the window so
 * the takeover itself is the row's width, and measures the app's selectors.
 *
 * Every decision (what a row expects, tokens, tolerance, which rows run) is in the pure
 * `verify-automations-core.mjs`. Rows that wait for a later slice (`WAITING` there) are named, not
 * measured. Exit code: 0 all pass, 1 a row failed, 2 cannot run, which includes a run without a row
 * and a build older than the code (`verify-automations-build.mjs`).
 */
import { readFileSync, existsSync, mkdtempSync, mkdirSync, cpSync, rmSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  APP_PHASE,
  MOCKUP_THEME,
  PHASES,
  compare,
  onlyStates,
  parseAppendixA,
  phaseProblems,
  planRun,
  resolveTokens,
  skippedLine,
  waitingLines
} from './verify-automations-core.mjs'
import { staleBuild } from './verify-automations-build.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const MOCKUP = join(ROOT, 'docs/design/automations')

/**
 * macOS draws overlay scrollbars (no width) until a mouse is plugged in, then 15 px classic ones.
 * The mockup is a static drawing whose scrolling body narrows under a classic scrollbar, and its
 * Appendix A values were taken with overlay ones, so the MOCKUP launch pins that mode for its own
 * process (Cocoa's argument domain; the operator's system setting is never written). The app
 * launches are not pinned: the takeover keeps one layout under either kind of scrollbar
 * (design.md, Automations "Frame": Body scrollbar), so the app must hold as the machine draws it.
 */
const MOCKUP_SCROLLBAR_ARGS =
  process.platform === 'darwin' ? ['-AppleShowScrollBars', 'WhenScrolling'] : []
/** AC-12's limit in the built app, in ms (spec AC-12 and its 2026-12-09 amendment). */
const OPEN_LIMIT_MS = 50
const OPEN_WARMUPS = 1
const OPEN_RUNS = 7

/** The viewports of the phase 4 screens (mockup.json `viewports`). */
const SHOT_WIDTHS = [1232, 880, 640]

/**
 * Screens no Appendix A row measures in phase 4, shot only with `--shots`: the project's
 * details, opened from its header on the main screen grouped by project.
 */
const SHOT_ONLY = {
  'project:default': {
    fixture: 'tests/e2e/ci/fixtures/automations/p4',
    steps: [
      { click: '[data-dsqa=automations-footer-pill]' },
      { click: '[data-dsqa-part=project-header]' },
      { wait: '[data-dsqa-part=project-detail]' }
    ]
  }
}

if (process.versions.electron) {
  // Mockup host: Electron loaded this file as its main script. Keep the app alive with no
  // window; the CLI below opens every page from the outside.
  const { app } = await import('electron')
  app.disableHardwareAcceleration()
  app.on('window-all-closed', () => {})
} else {
  process.exitCode = await main(process.argv.slice(2))
}

/** Runs in the page: measures every row of one `screen:state@width`. */
function measureInPage({ rows, frameSelector }) {
  const frame = document.querySelector(frameSelector)
  if (!frame) return { error: `no frame ${frameSelector}` }
  const fr = frame.getBoundingClientRect()
  // Visible = a box with area and not visibility:hidden (Playwright's definition).
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
  }
  return {
    frameWidth: fr.width,
    values: rows.map(({ selector, property }) => {
      // In the app the view is not the whole screen the mockup draws: the shared header is its
      // TakeoverShell's (the view's parent) and a dialog or picker is teleported to the body.
      // A row with no match in the frame looks there; x and y stay relative to the frame.
      const roots = [frame, frame.parentElement, document].filter(Boolean)
      let all = []
      try {
        for (const root of roots) {
          all = [...root.querySelectorAll(selector)].filter(visible)
          if (all.length) break
        }
      } catch {
        return { error: `invalid selector ${selector}` }
      }
      if (property === 'count') return { value: all.length }
      const el = all[0]
      if (!el) return { value: null }
      const r = el.getBoundingClientRect()
      if (property === 'width') return { value: r.width }
      if (property === 'height') return { value: r.height }
      if (property === 'x') return { value: r.left - fr.left }
      if (property === 'y') return { value: r.top - fr.top }
      if (property === 'right') return { value: fr.right - r.right }
      return { value: getComputedStyle(el).getPropertyValue(property) }
    })
  }
}

async function main(argv) {
  if (argv.includes('--time')) return timeOpen()
  const app = argv.includes('--app')
  const planOnly = argv.includes('--plan')
  const option = (name) => (argv.includes(name) ? (argv[argv.indexOf(name) + 1] ?? '') : null)
  const onlyAt = option('--only')
  const phaseAt = option('--phase')
  const phase = phaseAt === null ? APP_PHASE : Number(phaseAt)
  if (!PHASES.includes(phase)) {
    console.error(`verify-automations: --phase wants one of ${PHASES.join(', ')}`)
    return 2
  }
  if (onlyAt !== null && onlyStates(onlyAt).length === 0) {
    console.error('verify-automations: --only wants a screen:state, or several with commas')
    return 2
  }
  const shots = argv.includes('--shots') ? resolve(argv[argv.indexOf('--shots') + 1]) : null
  if (shots) mkdirSync(shots, { recursive: true })

  const rows = parseAppendixA(readFileSync(join(ROOT, 'docs/prds/automations.md'), 'utf8'))
  const tokens = resolveTokens(
    readFileSync(join(ROOT, 'src/renderer/src/styles/themes.css'), 'utf8'),
    MOCKUP_THEME
  )
  const mapPath = join(MOCKUP, 'app-map.json')
  const appMap = existsSync(mapPath)
    ? JSON.parse(readFileSync(mapPath, 'utf8'))
    : { states: {}, selectors: {} }
  if (!rows.length) {
    console.error('verify-automations: no Appendix A rows found in docs/prds/automations.md')
    return 2
  }
  const plan = planRun(rows, { app, only: onlyAt, phase })
  const asked = app ? plan.runs.flatMap((run) => run.rows) : undefined
  const problems = phaseProblems(rows, appMap, asked)
  if (problems.length) {
    for (const p of problems) console.error(`  ${p}`)
    console.error(`verify-automations: Appendix A and app-map.json disagree (${problems.length})`)
    return 2
  }

  const target = app ? `the built app (phase ${phase} rows)` : 'the mockup'
  console.log(
    `Measuring ${plan.rowCount} rows of Appendix A on ${target}, in ${plan.runs.length} pages.`
  )
  if (app) console.log(skippedLine(plan.skipped, phase))
  for (const line of waitingLines(plan.waiting)) console.log(line)
  const ran = new Set(plan.runs.map((run) => `${run.screen}:${run.state}`))
  const idle = onlyStates(onlyAt).filter((state) => !ran.has(state))
  if (plan.rowCount === 0 || idle.length) {
    console.error(
      `verify-automations: no row to measure${idle.length ? ` for ${idle.join(', ')}` : ''}`
    )
    return 2
  }
  if (planOnly) {
    for (const run of plan.runs)
      console.log(`  ${run.screen}:${run.state}@${run.width}  ${run.rows.length} rows`)
    return 0
  }

  const stale = app ? staleBuild(ROOT) : null
  if (stale) {
    console.error(`verify-automations: ${stale}`)
    return 2
  }

  const { _electron } = await import('playwright-core')
  const results = app
    ? await measureApp(_electron, plan.runs, appMap, shots)
    : await measureMockup(_electron, plan.runs)
  if (app && shots && !onlyAt) {
    const extra = Object.keys(SHOT_ONLY).map((key) => {
      const [screen, state] = key.split(':')
      return { screen, state, width: SHOT_WIDTHS[0], rows: [] }
    })
    const map = { ...appMap, states: { ...appMap.states, ...SHOT_ONLY } }
    for (const { run, out } of await measureApp(_electron, extra, map, shots))
      if (out.error) console.log(`  ! shot ${run.screen}:${run.state}: ${out.error}`)
  }

  let failed = 0
  for (const { run, out } of results) {
    run.rows.forEach((row, i) => {
      const got = out.error ? { error: out.error } : out.values[i]
      const verdict = got.error
        ? { pass: false, reason: got.error }
        : compare(row, got.value, tokens)
      if (!verdict.pass) {
        failed++
        console.log(`  ✗ ${row.id}  ${row.at}  ${row.selector}  ${row.property}: ${verdict.reason}`)
      }
    })
  }
  const passed = plan.rowCount - failed
  console.log(
    failed
      ? `${failed} of ${plan.rowCount} rows failed on ${target}.`
      : `All ${passed} rows hold on ${target}, within 1 px.`
  )
  return failed ? 1 : 0
}

/** Opens each page of the mockup in a hidden window `width` wide and measures it. */
async function measureMockup(electron, runs) {
  const host = await electron.launch({
    args: [
      fileURLToPath(import.meta.url),
      '--no-sandbox',
      '--disable-gpu',
      ...MOCKUP_SCROLLBAR_ARGS
    ],
    env: cleanEnv(process.env)
  })
  try {
    const results = []
    for (const run of runs) {
      const url =
        pathToFileURL(join(MOCKUP, 'screens', `${run.screen}.html`)).href +
        `?state=${encodeURIComponent(run.state)}`
      const out = await host.evaluate(
        async ({ BrowserWindow }, { url, width, measure, rows }) => {
          const win = new BrowserWindow({
            show: false,
            width,
            height: 860,
            useContentSize: true,
            webPreferences: { backgroundThrottling: false }
          })
          try {
            await win.loadURL(url)
            // Classic scrollbars (Linux) would take width from the frame; the PRD measures
            // the frame at exactly `width`.
            await win.webContents.insertCSS('html { scrollbar-width: none; }')
            await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)')
            const res = await win.webContents.executeJavaScript(
              `(${measure})(${JSON.stringify({ rows, frameSelector: '[data-dsqa]' })})`
            )
            if (!res.error && Math.abs(res.frameWidth - width) > 0.5)
              return { error: `frame is ${res.frameWidth}px wide, not ${width}px` }
            return res
          } finally {
            win.destroy()
          }
        },
        {
          url,
          width: run.width,
          measure: measureInPage.toString(),
          rows: run.rows.map(({ selector, property }) => ({ selector, property }))
        }
      )
      results.push({ run, out })
    }
    return results
  } finally {
    await host.close()
  }
}

/**
 * Launches the built app once per `screen:state`, seeded from the state's fixture, runs the
 * state's navigation steps, then measures each width with the frame sized to that width.
 */
async function measureApp(electron, runs, appMap, shots = null) {
  const mainJs = join(ROOT, 'out/main/index.js')
  const byState = new Map()
  for (const run of runs) {
    const key = `${run.screen}:${run.state}`
    if (!byState.has(key)) byState.set(key, [])
    byState.get(key).push(run)
  }
  const results = []
  for (const [key, stateRuns] of byState) {
    const entry = appMap.states[key]
    const fail = (error) => stateRuns.forEach((run) => results.push({ run, out: { error } }))
    const fixture = entry.fixture && join(ROOT, entry.fixture)
    if (!fixture || !existsSync(fixture)) {
      fail(`fixture ${entry.fixture} for ${key} does not exist`)
      continue
    }
    const userData = await seedUserData(fixture)
    const app = await electron.launch({
      args: [mainJs, `--user-data-dir=${userData}`, '--no-sandbox', '--disable-gpu'],
      env: cleanEnv({ ...process.env, HOME: userData })
    })
    try {
      const page = await app.firstWindow()
      // The window may still be on its way to the app's page: an evaluate would die with the old one.
      await page.locator('[data-dsqa=automations-footer-pill]').waitFor({ timeout: 120_000 })
      await page.evaluate(
        ([k, v]) => localStorage.setItem(k, v),
        [appMap.themeStorageKey, MOCKUP_THEME]
      )
      await page.reload()
      await page.locator('body').waitFor()
      // A fresh userData shows the one-time Harnu mod notice, which stamps itself shown when it
      // mounts; one more reload after that keeps it off the measured screen and the shots.
      await page.waitForTimeout(800)
      await page.reload()
      await page.locator('body').waitFor()
      for (const step of entry.steps ?? []) await runStep(page, step)
      const frameSelector = entry.frame ?? appMap.frame
      await page.locator(frameSelector).first().waitFor()
      for (const run of stateRuns) {
        await sizeFrame(app, page, frameSelector, run.width)
        const rows = run.rows.map(({ selector, property }) => ({
          selector: appMap.selectors[selector] ?? selector,
          property
        }))
        const out = await page.evaluate(({ measure, arg }) => (0, eval)(`(${measure})`)(arg), {
          measure: measureInPage.toString(),
          arg: { rows, frameSelector }
        })
        if (!out.error && Math.abs(out.frameWidth - run.width) > 0.5)
          out.error = `takeover is ${out.frameWidth}px wide, not ${run.width}px`
        results.push({ run, out })
        if (shots)
          await page.screenshot({
            path: join(shots, `${run.screen}-${run.state}@${run.width}.png`)
          })
      }
      // A screenshot of the state at the viewports no row of it measures, so every state is
      // seen at 1232, 880 and 640.
      if (shots)
        for (const width of SHOT_WIDTHS.filter((w) => !stateRuns.some((r) => r.width === w))) {
          await sizeFrame(app, page, frameSelector, width)
          const [run] = stateRuns
          await page.screenshot({ path: join(shots, `${run.screen}-${run.state}@${width}.png`) })
        }
    } catch (err) {
      fail(`${key}: ${err.message.split('\n')[0]}`)
    } finally {
      await app.close().catch(() => {})
      rmSync(userData, { recursive: true, force: true })
    }
  }
  return results
}

/** A throwaway userData seeded from `fixture`: generated by its `make.mjs`, else copied. */
async function seedUserData(fixture) {
  const userData = mkdtempSync(join(tmpdir(), 'harnu-verify-automations-'))
  const make = join(fixture, 'make.mjs')
  if (existsSync(make)) {
    const { default: write } = await import(pathToFileURL(make).href)
    await write(userData, Date.now())
  } else cpSync(fixture, userData, { recursive: true })
  return userData
}

/**
 * Runs in the renderer: clicks the footer pill and resolves with the ms from that click until
 * the list holds `expected` rows (the list's last row is in the DOM), by `performance.now()`.
 * With `expected` 0 it waits for the list to stop growing and reports the count it reached.
 */
function openInPage({ pill, row, expected }) {
  return new Promise((done, fail) => {
    const count = () => document.querySelectorAll(row).length
    let settle = null
    const finish = (ms) => {
      observer.disconnect()
      clearTimeout(timeout)
      done({ ms, rows: count() })
    }
    const check = () => {
      const n = count()
      if (expected > 0 && n >= expected) finish(performance.now() - t0)
      else if (expected === 0 && n > 0) {
        clearTimeout(settle)
        const at = performance.now() - t0
        settle = setTimeout(() => finish(at), 500)
      }
    }
    const observer = new MutationObserver(check)
    observer.observe(document.body, { childList: true, subtree: true })
    const timeout = setTimeout(() => {
      observer.disconnect()
      fail(new Error(`only ${count()} of ${expected} rows after 10 s`))
    }, 10_000)
    const t0 = performance.now()
    document.querySelector(pill).click()
    check()
  })
}

/** `--time`: AC-12 in the built app (see the header). */
async function timeOpen() {
  const mainJs = join(ROOT, 'out/main/index.js')
  const stale = staleBuild(ROOT)
  if (stale) {
    console.error(`verify-automations: ${stale}`)
    return 2
  }
  const { _electron } = await import('playwright-core')
  const userData = await seedUserData(join(ROOT, 'tests/e2e/ci/fixtures/automations/fifty'))
  const app = await _electron.launch({
    args: [mainJs, `--user-data-dir=${userData}`, '--no-sandbox', '--disable-gpu'],
    env: cleanEnv({ ...process.env, HOME: userData })
  })
  const pill = '[data-dsqa=automations-footer-pill]'
  const frame = '[data-dsqa=automations-takeover]'
  const row = `${frame} [data-dsqa-part=automation-row]`
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1480, 900)
    })
    await page.locator(pill).waitFor()
    const close = async () => {
      await page.locator(pill).click()
      await page.locator(frame).waitFor({ state: 'detached' })
      await page.waitForTimeout(150)
    }
    const fn = openInPage.toString()
    const open = (expected) =>
      page.evaluate(({ src, arg }) => (0, eval)(`(${src})`)(arg), {
        src: fn,
        arg: { pill, row, expected }
      })
    const warm = await open(0)
    const expected = warm.rows
    await close()
    for (let i = 1; i < OPEN_WARMUPS; i++) {
      await open(expected)
      await close()
    }
    const times = []
    for (let i = 0; i < OPEN_RUNS; i++) {
      times.push((await open(expected)).ms)
      await close()
    }
    const sorted = [...times].sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)]
    const list = sorted.map((t) => t.toFixed(1)).join(', ')
    console.log(
      `Automations open, built app, 50 automations (${expected} rows): median ${median.toFixed(1)} ms over ${OPEN_RUNS} after ${OPEN_WARMUPS} warm-up (${list})`
    )
    if (median > OPEN_LIMIT_MS) {
      console.log(`✗ above the ${OPEN_LIMIT_MS} ms limit (AC-12).`)
      return 1
    }
    console.log(`✓ within the ${OPEN_LIMIT_MS} ms limit (AC-12).`)
    return 0
  } finally {
    await app.close().catch(() => {})
    rmSync(userData, { recursive: true, force: true })
  }
}

/** One navigation step of app-map.json: click, press, fill or wait. */
async function runStep(page, step) {
  if (step.click) await page.locator(step.click).first().click()
  else if (step.press) await page.keyboard.press(step.press)
  else if (step.fill) await page.locator(step.fill[0]).first().fill(step.fill[1])
  else if (step.wait) await page.locator(step.wait).first().waitFor()
  else throw new Error(`unknown app-map step ${JSON.stringify(step)}`)
  if (step.settleMs) await page.waitForTimeout(step.settleMs)
}

/** Resizes the window until the takeover (`frameSelector`) is exactly `width` wide. */
async function sizeFrame(app, page, frameSelector, width) {
  for (let i = 0; i < 3; i++) {
    const [winW, frameW] = await Promise.all([
      page.evaluate(() => window.innerWidth),
      page
        .locator(frameSelector)
        .first()
        .evaluate((el) => el.getBoundingClientRect().width)
    ])
    if (Math.abs(frameW - width) <= 0.5) return
    const next = Math.round(winW + (width - frameW))
    await app.evaluate(({ BrowserWindow }, w) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(w, 860)
    }, next)
    await page.waitForTimeout(150)
  }
}

/** The environment of a child Electron, without the Wayland variables (BUG-199). */
function cleanEnv(env) {
  const out = { ...env }
  delete out.WAYLAND_DISPLAY
  delete out.XDG_SESSION_TYPE
  delete out.ELECTRON_RUN_AS_NODE
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined))
}
