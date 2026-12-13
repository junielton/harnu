// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { h } from 'vue'
import { Crown, Tag, TriangleAlert } from '@lucide/vue'
import { i18n } from '@renderer/i18n'
import SidebarRowTray, { type TrayItem } from '../src/renderer/src/components/SidebarRowTray.vue'

const crown: TrayItem = {
  id: 'orchestrator-default',
  label: 'New sessions start as Orchestrator',
  icon: Crown,
  tone: 'accent',
  fold: 'overflow'
}

const panes: TrayItem = { id: 'agent-panes', label: 'New panes', count: 2, fold: 'never' }

function mountTray(items: TrayItem[]) {
  return mount(SidebarRowTray, {
    props: { items },
    global: { plugins: [i18n] },
    slots: { 'item-agent-panes': () => h('span', 'Custom panes'), end: () => h('span', '4') }
  })
}

describe('SidebarRowTray', () => {
  it('uses a single fixed-width cell for an icon and end slot, and a double for compound content', () => {
    const tray = mountTray([crown, panes])
    const cell = (id: string) => tray.get(`[data-tray-item="${id}"]`)
    expect(cell(crown.id).classes()).toEqual(
      expect.arrayContaining(['w-4', 'items-center', 'justify-center'])
    )
    expect(cell(panes.id).classes()).toEqual(
      expect.arrayContaining(['w-9', 'items-center', 'justify-center'])
    )
    expect(cell(panes.id).text()).toBe('Custom panes')
    expect(cell('end').classes()).toContain('w-4')
  })

  it('lists only foldable signals and gives the chip the most urgent folded tone', () => {
    const tray = mountTray([
      crown,
      {
        id: 'waiting',
        label: 'Waiting for approval',
        icon: TriangleAlert,
        tone: 'warn',
        fold: 'overflow'
      },
      panes
    ])
    const list = tray.get('[popover]')
    const chip = tray.get('[data-tray-item="overflow"] button')
    expect(chip.attributes('popovertarget')).toBe(list.attributes('id'))
    expect(chip.attributes('aria-label')).toBe('Show 2 more signals')
    expect(chip.text()).toBe('+2')
    expect(chip.classes()).toContain('text-warning')
    expect(list.findAll('li').map((row) => row.text())).toEqual([
      crown.label,
      'Waiting for approval'
    ])
    expect(tray.get(`[data-tray-item="${crown.id}"]`).classes()).toContain(
      '@max-[240px]/sidebar-row:hidden'
    )
    expect(tray.get(`[data-tray-item="${panes.id}"]`).classes()).not.toContain(
      '@max-[240px]/sidebar-row:hidden'
    )
  })

  it('adds a new status using the same cell and overflow behaviour', async () => {
    const tray = mountTray([panes])
    expect(tray.find('[data-tray-item="overflow"]').exists()).toBe(false)
    await tray.setProps({
      items: [{ id: 'planning', label: 'Planning', icon: Tag, fold: 'overflow' }, panes]
    })
    expect(
      tray.findAll('[data-tray-cell]').map((cell) => cell.attributes('data-tray-item'))
    ).toEqual(['overflow', 'planning', panes.id, 'end'])
    expect(tray.get('[data-tray-item="planning"]').classes()).toContain('w-4')
    expect(tray.get('[popover] li').text()).toBe('Planning')
  })
})
