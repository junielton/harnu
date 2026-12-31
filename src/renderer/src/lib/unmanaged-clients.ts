import { ref } from 'vue'
import type { ClientInfo } from '../../../shared/agent-adapter'

/**
 * The terminal-only tier (T544, spec docs/specs/2026-12-09-t544-terminal-only-tier/spec.md). A
 * folder terminal running an agent CLI Harnu has no adapter for (the screen detector names `codex`,
 * `aider`, an override id, or `other`) is shown as Unmanaged while this setting is on: no state, no
 * approvals, an `unknown` dot. Off by default; off keeps the screen-derived state as before.
 */

/** The `localStorage` key: `'true'` when on, absent when off. */
export const UNMANAGED_CLIENTS_KEY = 'om2tab.unmanagedClients'

function readEnabled(): boolean {
  try {
    return localStorage.getItem(UNMANAGED_CLIENTS_KEY) === 'true'
  } catch {
    return false
  }
}

/** Whether detected CLIs are shown as Unmanaged. Read once at load; written only by the setter. */
export const unmanagedClientsEnabled = ref(readEnabled())

/** Turn the setting on or off and persist it (absent means off). */
export function setUnmanagedClientsEnabled(on: boolean): void {
  unmanagedClientsEnabled.value = on
  try {
    if (on) localStorage.setItem(UNMANAGED_CLIENTS_KEY, 'true')
    else localStorage.removeItem(UNMANAGED_CLIENTS_KEY)
  } catch {
    /* private mode: in memory only */
  }
}

/** The i18n function a component passes in (vue-i18n's `t`, or a stub in tests). */
export type Translate = (key: string, params?: Record<string, unknown>) => string

const BUILTIN_NAMES: Readonly<Record<string, string>> = { codex: 'Codex', aider: 'Aider' }

/** The agent CLIs the screen detector names on its own. */
const BUILTIN_UNMANAGED_IDS: readonly string[] = Object.keys(BUILTIN_NAMES)

/**
 * The Unmanaged list of the client menu and Settings → Clients (T545 D4, D-7), empty while the setting
 * is off. A client that is on has its own row there, so it is not listed again (F7).
 */
export function unmanagedClientList(
  clients: readonly ClientInfo[],
  t: Translate
): Array<{ id: string; name: string }> {
  if (!unmanagedClientsEnabled.value) return []
  const on = new Set(clients.filter((c) => c.enabled).map((c) => c.provider))
  return BUILTIN_UNMANAGED_IDS.filter((id) => !on.has(id)).map((id) => ({
    id,
    name: clientDisplayName(id, t)
  }))
}

/** The name shown for a detected CLI: a builtin's product name, "Other CLI", or the raw id. */
export function clientDisplayName(id: string, t: Translate): string {
  if (id === 'other') return t('unmanaged.otherClient')
  return BUILTIN_NAMES[id] ?? id
}

/**
 * The label and tooltip of a folder terminal's sidebar row and tab. An Unmanaged terminal is named
 * by its CLI ("Codex · 2") and its tooltip says what Harnu does not do; any other terminal keeps
 * today's "Terminal N".
 */
export function terminalView(args: { client: string | undefined; n: number; t: Translate }): {
  label: string
  tooltip: string
} {
  const { client, n, t } = args
  if (client === undefined) {
    const label = t('sidebar.terminalLabel', { n })
    return { label, tooltip: label }
  }
  const label = t('unmanaged.rowLabel', { client: clientDisplayName(client, t), n })
  return { label, tooltip: `${label} · ${t('unmanaged.tabHint')}` }
}
