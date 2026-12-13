// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import Sidebar from '../src/renderer/src/components/Sidebar.vue'
const none = (): (() => void) => () => {}

function stubApi(): void {
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {
      claudeChangelogGet: vi.fn(async () => ({
        releases: [],
        lastReadVersion: '',
        lastFetchedAt: 0
      })),
      mcpGrantsList: vi.fn(async () => []),
      foldersLoad: vi.fn(async () => []),
      userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
      helpersGet: vi.fn(async () => null)
    } as Record<string, unknown>,
    {
      get: (target, key: string) => {
        if (key in target) return target[key]
        return key.startsWith('on') ? none : vi.fn(async () => null)
      }
    }
  )
}

const ROOT = resolve(__dirname, '..')
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), 'utf8')

/** The floating block of main.css, between its two marker comments. */
function floatingCss(): string {
  const css = read('src/renderer/src/styles/main.css')
  const start = css.indexOf('/* floating-panels:start */')
  const end = css.indexOf('/* floating-panels:end */')
  expect(start, 'main.css has the floating-panels:start marker').toBeGreaterThanOrEqual(0)
  expect(end, 'main.css has the floating-panels:end marker').toBeGreaterThan(start)
  return css.slice(start, end)
}

interface Rule {
  selectors: string[]
  decls: Record<string, string>
}

/** A flat CSS reader: no nested at-rules are used inside the floating block. */
function parseRules(css: string): Rule[] {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: Rule[] = []
  for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls: Record<string, string> = {}
    for (const d of m[2].split(';')) {
      const i = d.indexOf(':')
      if (i > 0) decls[d.slice(0, i).trim()] = d.slice(i + 1).trim()
    }
    rules.push({ selectors: m[1].split(',').map((s) => s.replace(/\s+/g, ' ').trim()), decls })
  }
  return rules
}

/** Declarations of every rule that has a selector containing `fragment`, merged in source order. */
function declsFor(rules: Rule[], fragment: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const r of rules) {
    if (r.selectors.some((s) => s.includes(fragment))) Object.assign(out, r.decls)
  }
  return out
}

let wrapper: VueWrapper | null = null

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  setActivePinia(createPinia())
  stubApi()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('grid alignment', () => {
  it('defines the gap and band tokens, and a canvas for every theme family', () => {
    const themes = read('src/renderer/src/styles/themes.css')
    expect(themes).toMatch(/--float-gap:\s*4px/)
    expect(themes).toMatch(/--float-radius:\s*4px/)
    expect(themes).toMatch(/--float-band:\s*42px/)
    expect(themes).toMatch(/--color-canvas:\s*color-mix\(in oklab, var\(--color-bg\) 62%, black\)/)
    for (const light of ['light', 'github-light', 'catppuccin-latte', 'gruvbox-light']) {
      const block = themes.match(
        new RegExp(`:root\\[data-theme='${light}'\\]\\s*\\{[\\s\\S]*?\\n\\}`)
      )
      expect(block, `${light} block`).not.toBeNull()
      expect(block![0], `${light} hand-picked canvas`).toMatch(/--color-canvas:\s*#[0-9a-f]{6}/i)
    }
  })

  it('uses the same gap for the sidebar stack and window frame', () => {
    const rules = parseRules(floatingCss())
    expect(declsFor(rules, 'aside[data-column]').gap).toBe('var(--float-gap)')
    expect(declsFor(rules, '[data-columns]').padding).toBe('var(--float-gap)')
  })

  it('marks the sidebar toolbar as the band head (tabs shell S-10: the Topbar is gone)', async () => {
    wrapper = mount(Sidebar, { global: { plugins: [i18n] } })
    await flushPromises()
    const sidebarBand = wrapper.findAll('[data-island-band]')
    expect(sidebarBand).toHaveLength(1)
    // T659: the toolbar is the HEAD of the list island, not an island of its own.
    expect(sidebarBand[0].attributes('data-island')).toBeUndefined()
    expect(sidebarBand[0].attributes('data-island-head')).toBe('sidebar-toolbar')
    const list = wrapper.get('[data-island="sidebar-list"]')
    expect(list.element.firstElementChild).toBe(sidebarBand[0].element)
    expect(list.findAll('[data-island]')).toHaveLength(0)
    const islands = wrapper.findAll('[data-island]').map((n) => n.attributes('data-island'))
    expect(islands[0]).toBe('sidebar-list')
    expect(islands[islands.length - 1]).toBe('sidebar-dock')
    wrapper.unmount()
  })
})

describe('T658 gap, radius and joined heads', () => {
  it('takes every island corner from --float-radius and leaves the global radius alone', () => {
    const rules = parseRules(floatingCss())
    expect(declsFor(rules, '[data-island]')['border-radius']).toBe('var(--float-radius)')
    const themes = read('src/renderer/src/styles/themes.css')
    expect(themes).toMatch(/--radius:\s*7px/)
  })

  it('uses the gap token for the sidebar and both tab group divider orientations', () => {
    const rules = parseRules(floatingCss())
    expect(declsFor(rules, '[data-float-divider]').width).toBe('var(--float-gap)')
    expect(declsFor(rules, "[data-split-divider][aria-orientation='vertical']").width).toBe(
      'var(--float-gap)'
    )
    expect(declsFor(rules, "[data-split-divider][aria-orientation='horizontal']").height).toBe(
      'var(--float-gap)'
    )
  })

  it('sizes a joined head one px under the band, to account for the island border', () => {
    const rules = parseRules(floatingCss())
    const head = declsFor(rules, '[data-island-head]')
    expect(head.height).toBe('calc(var(--float-band) - 1px)')
    // The head paints no background or border of its own island.
    const bg = rules.find((r) =>
      r.selectors.some((s) => s.includes("[data-island='sidebar-list']"))
    )
    expect(bg?.selectors.join(' ')).not.toContain('sidebar-toolbar')
    expect(bg?.selectors.join(' ')).not.toContain('rail-header')
  })

  it('gives each dock section its own island between the list island and Add folder', () => {
    const sidebar = read('src/renderer/src/components/Sidebar.vue')
    const order = [
      'data-island="sidebar-list"',
      '<SidebarNeedsYou />',
      '<SidebarReturnZone />',
      'data-island="sidebar-dock"'
    ].map((marker) => sidebar.indexOf(marker))
    expect(order.every((index) => index > -1)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)

    const rules = parseRules(floatingCss())
    const painted = rules.find((r) =>
      r.selectors.some((s) => s.includes("[data-island='sidebar-dock']"))
    )
    const clipped = rules.find(
      (r) =>
        r.decls.overflow === 'hidden' &&
        r.selectors.some((s) => s.includes("[data-island='session']"))
    )
    for (const island of ['sidebar-needs-you', 'sidebar-return']) {
      expect(painted?.selectors.join(' '), `${island} background`).toContain(island)
      expect(clipped?.selectors.join(' '), `${island} clip`).toContain(island)
    }
    // The body is capped and scrolls inside, so an open section never pushes Add folder off.
    const section = read('src/renderer/src/components/SidebarDockSection.vue')
    expect(section).toContain('max-height: min(380px, 45vh)')
    expect(section).toContain('overflow-y-auto')
  })
})
