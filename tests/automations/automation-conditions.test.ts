// @vitest-environment jsdom
/**
 * Automations P5 S-6 — the _Only if_ conditions: the open small form follows its condition, not a
 * position in the list, so a condition removed before it (here or by the dialog) leaves the same
 * form open.
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import AutomationConditions from '../../src/renderer/src/components/AutomationConditions.vue'
import { i18n } from '../../src/renderer/src/i18n'
import type {
  AutomationCondition,
  AutomationTrigger
} from '../../src/renderer/src/lib/automations-view'

const triggers: AutomationTrigger[] = [{ kind: 'pr', on: 'opened' } as AutomationTrigger]

function make(conditions: AutomationCondition[]) {
  return mount(AutomationConditions, {
    props: { modelValue: conditions, triggers, folders: [], hasHours: true },
    global: { plugins: [i18n] }
  })
}

const editor = (w: ReturnType<typeof make>) => w.find('[data-dsqa-part="condition-editor"]')

describe('the open condition form follows its condition', () => {
  it('stays on the branch form when the dialog removes the hours before it', async () => {
    const hours = { kind: 'hours', from: '09:00', to: '18:00' } as AutomationCondition
    const label = { kind: 'label', name: 'bug', has: true } as AutomationCondition
    const branch = { kind: 'branch', glob: 'release/*' } as AutomationCondition
    const w = make([hours, label, branch])
    const chips = w.findAll('[data-test="condition-chip"] button[aria-expanded]')
    await chips[1].trigger('click') // the branch chip
    expect(editor(w).find('[data-test="branch-glob"]').exists()).toBe(true)

    // The dialog's own hours field is cleared: the list shifts by one.
    await w.setProps({ modelValue: [label, branch], hasHours: false })
    expect(editor(w).find('[data-test="branch-glob"]').exists()).toBe(true)
    expect(editor(w).find('[data-test="label-name"]').exists()).toBe(false)
  })

  it('stays on the branch form when a condition before it is removed here', async () => {
    const label = { kind: 'label', name: 'bug', has: true } as AutomationCondition
    const branch = { kind: 'branch', glob: 'release/*' } as AutomationCondition
    const w = make([label, branch])
    await w.findAll('[data-test="condition-chip"] button[aria-expanded]')[1].trigger('click')
    await w.findAll('[data-test="condition-remove"]')[0].trigger('click')
    const next = w.emitted('update:modelValue')!.at(-1)![0] as AutomationCondition[]
    await w.setProps({ modelValue: next })
    expect(editor(w).find('[data-test="branch-glob"]').exists()).toBe(true)
  })
})
