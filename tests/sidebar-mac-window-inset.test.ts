// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

/**
 * The sidebar filter input used to slide under the macOS traffic lights because
 * the `hiddenInset` title bar lets the renderer paint that corner. The header
 * now reserves `macWindowControlsInset` (78px) of left padding on macOS.
 *
 * `lib/platform.ts` snapshots `navigator.platform` at module load, so this file
 * stubs the global and imports everything dynamically, per case.
 */
async function mountSidebar(platform: string) {
  vi.resetModules()
  vi.stubGlobal('navigator', { platform })
  localStorage.clear()

  const { mount } = await import('@vue/test-utils')
  const { i18n } = await import('@renderer/i18n')
  const Sidebar = (await import('../src/renderer/src/components/Sidebar.vue')).default
  const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')

  ;(window as unknown as { api: unknown }).api = {
    foldersLoad: vi.fn(async () => []),
    userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
    orchestratorListArmed: vi.fn(async () => []),
    getPathForFile: vi.fn(() => null)
  }

  const sessions = useSessionsStore()
  await sessions.reloadModel()
  const w = mount(Sidebar, { global: { plugins: [i18n] } })
  return w.get('header').element as HTMLElement
}

describe('Sidebar header — macOS window-controls inset', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => {
    delete (window as unknown as { api?: unknown }).api
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('reserves 78px + 12px of left padding on macOS so the filter clears the traffic lights', async () => {
    expect((await mountSidebar('MacIntel')).style.paddingLeft).toBe('90px')
  })

  it('keeps the plain 12px left padding on non-macOS', async () => {
    expect((await mountSidebar('Linux x86_64')).style.paddingLeft).toBe('12px')
  })

  // BUG-4: with the sidebar shown, the header (the traffic-light corner included) is the only top chrome on the
  // left, so on macOS it must drag the window; its controls punch no-drag holes.
  it('drags the window from the header on macOS, never from its controls', async () => {
    const header = await mountSidebar('MacIntel')
    expect(header.classList.contains('app-drag')).toBe(true)
    expect(header.querySelectorAll('button').length).toBeGreaterThan(0)
    const { readFileSync } = await import('node:fs')
    const css = readFileSync('src/renderer/src/styles/main.css', 'utf8')
    expect(css).toMatch(/\.app-drag\s*\{[^}]*-webkit-app-region:\s*drag/)
    expect(css).toMatch(
      /\.app-drag\s*:is\([^)]*\bbutton\b[^)]*\binput\b[^)]*\)\s*\{[^}]*-webkit-app-region:\s*no-drag/
    )
  })

  // BUG-4 review: Chromium builds drag regions from CSS whatever is painted on top, so a modal scrim over the
  // header (or a strip filler) would drag the window instead of taking the click that closes it. Every scrim
  // carries `anim-overlay-fade`, and that class punches a no-drag hole over the whole window.
  it('keeps every modal scrim no-drag, so a click on it never drags the window', async () => {
    const { readFileSync, readdirSync } = await import('node:fs')
    const css = readFileSync('src/renderer/src/styles/main.css', 'utf8')
    expect(css).toMatch(/\.anim-overlay-fade\s*\{[^}]*-webkit-app-region:\s*no-drag/)
    const dir = 'src/renderer/src/components'
    const files = [
      ...readdirSync(dir).map((f) => `${dir}/${f}`),
      ...readdirSync(`${dir}/ui`).map((f) => `${dir}/ui/${f}`)
    ].filter((f) => f.endsWith('.vue'))
    const scrims = files.flatMap((f) =>
      (readFileSync(f, 'utf8').match(/class="[^"]*\bfixed inset-0\b[^"]*"/g) ?? []).map((c) => ({
        f,
        c
      }))
    )
    expect(scrims.length).toBeGreaterThan(0)
    for (const { f, c } of scrims) expect(c, f).toContain('anim-overlay-fade')
  })

  it('leaves the header alone on Linux and Windows, which keep the system title bar', async () => {
    expect((await mountSidebar('Linux x86_64')).classList.contains('app-drag')).toBe(false)
    expect((await mountSidebar('Win32')).classList.contains('app-drag')).toBe(false)
  })
})
