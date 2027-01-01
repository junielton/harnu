/**
 * The renderer's mirror of the experiment switches (T1088). Main owns the values; this store
 * reads them once and follows every change main pushes, so all windows agree without a restart.
 */

import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { ExperimentId, ExperimentResult, ExperimentsState } from '../../../shared/experiments'
import { i18n } from '../i18n'
import { useUiStore } from './ui'

export const useExperimentsStore = defineStore('experiments', () => {
  const enabled = ref<Record<string, boolean>>({})
  const results = ref<Record<string, ExperimentResult>>({})
  let pushed = false

  function apply(state: ExperimentsState): void {
    enabled.value = state.enabled
    results.value = state.results
  }

  window.api.onExperimentsChanged((state) => {
    pushed = true
    apply(state)
  })
  void window.api
    .experimentsGet()
    .then((state) => {
      // A push that arrived meanwhile is newer than this answer.
      if (!pushed) apply(state)
    })
    .catch(() => {})

  function isOn(id: ExperimentId): boolean {
    return enabled.value[id] === true
  }

  async function set(id: string, on: boolean): Promise<void> {
    try {
      apply(await window.api.experimentsSet(id, on))
    } catch {
      // The write failed and main took the value back: show what it holds, and say so.
      apply(await window.api.experimentsGet())
      useUiStore().pushToast({
        kind: 'danger',
        title: i18n.global.t('settings.experimental.saveFailed'),
        key: 'experiments-save-failed'
      })
    }
  }

  return { enabled, results, isOn, set }
})
