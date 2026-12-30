import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { ClientInfo, ProviderId } from '../../../shared/agent-adapter'
import {
  ALL_OFF_MANIFEST,
  DEFAULT_CLIENT_BEFORE_LOAD,
  capabilityGates,
  type CapabilityGates
} from '../../../shared/capability-gates'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'

/**
 * The clients Harnu ships an adapter for, and what each can do (T545 D2, D-2). A mirror of main's
 * `clients:list`, re-read on `clients:changed`. Every feature above the adapter line asks this store
 * for the gates of a row's client instead of asking which client the row runs (ADR-0028 §8).
 */
export const useClientsStore = defineStore('clients', () => {
  const infos = ref<ClientInfo[]>([])
  const loaded = ref(false)
  /** The last read of the list failed, so what a client offers may be missing. */
  const failed = ref(false)
  let unsubscribe: (() => void) | null = null

  /** The gates per provider, recomputed only when the list changes. */
  const gatesByProvider = computed(() => {
    const out = new Map<ProviderId, CapabilityGates>()
    for (const info of infos.value) {
      out.set(info.provider, capabilityGates(info.manifest ?? ALL_OFF_MANIFEST))
    }
    return out
  })
  const OFF = capabilityGates(ALL_OFF_MANIFEST)
  const BEFORE_LOAD = capabilityGates(DEFAULT_CLIENT_BEFORE_LOAD)

  /** Clients the operator can run now: every non-experimental one, and each the flag turned on. */
  const enabledClients = computed(() => infos.value.filter((c) => c.enabled))

  /** A saved choice the running app does not use yet (D-6): "Applies after you restart Harnu." */
  const pendingRestart = computed(() =>
    infos.value.some((c) => c.experimental && c.enabled !== c.enabledAfterRestart)
  )

  /** Save an experimental client as on or off for the next start; true when it was saved. */
  async function setEnabled(provider: ProviderId, on: boolean): Promise<boolean> {
    if (typeof window.api.clientsSetEnabled !== 'function') return false
    try {
      const res = await window.api.clientsSetEnabled({ provider, on })
      if (!res?.ok) return false
    } catch (err) {
      console.error('[clients] saving failed', err)
      return false
    }
    await load()
    return true
  }

  /** Check whether a client's CLI is installed (main runs its version check; no sync I/O here). */
  async function probe(provider: ProviderId): Promise<void> {
    if (typeof window.api.clientsProbe !== 'function') return
    try {
      await window.api.clientsProbe({ provider })
    } catch (err) {
      console.warn('[clients] probe failed', err)
    }
    await load()
  }

  async function load(): Promise<void> {
    if (!unsubscribe && typeof window.api.onClientsChanged === 'function') {
      unsubscribe = window.api.onClientsChanged(() => void load())
    }
    if (typeof window.api.clientsList !== 'function') return
    try {
      const list = await window.api.clientsList()
      // A main process that predates the list (an HMR-staggered reload) answers nothing usable.
      failed.value = !Array.isArray(list)
      if (!Array.isArray(list)) return
      infos.value = list
      loaded.value = true
    } catch (err) {
      failed.value = true
      console.error('[clients] list failed', err)
    }
  }

  function infoFor(provider: ProviderId | undefined): ClientInfo | undefined {
    const p = provider ?? DEFAULT_SESSION_PROVIDER
    return infos.value.find((c) => c.provider === p)
  }

  /**
   * The gates of a client. Unknown, disabled-and-unlisted or not-yet-probed clients read all-off
   * (Review Focus 1); the default client keeps every feature until the list first answers.
   */
  function gatesFor(provider: ProviderId | undefined): CapabilityGates {
    const p = provider ?? DEFAULT_SESSION_PROVIDER
    const gates = gatesByProvider.value.get(p)
    if (gates) return gates
    return !loaded.value && p === DEFAULT_SESSION_PROVIDER ? BEFORE_LOAD : OFF
  }

  /** The gates of a sidebar row: a row with no provider is the default client's. */
  function gatesForSession(s: { provider?: ProviderId }): CapabilityGates {
    return gatesFor(s.provider)
  }

  return {
    infos,
    loaded,
    failed,
    enabledClients,
    pendingRestart,
    load,
    setEnabled,
    probe,
    infoFor,
    gatesFor,
    gatesForSession
  }
})
