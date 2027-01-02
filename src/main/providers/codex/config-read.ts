/**
 * What the Config tab shows of Codex's `config.toml` (T545 F8). Codex reads the file (`config/read`),
 * so Harnu needs no TOML parser and shows what Codex itself understood.
 *
 * The answer holds the whole file, tokens and headers of MCP servers included. Only the values of the
 * descriptor's keys leave this module, each in the form its control shows.
 */
import type { ClientConfigReading } from '../../../shared/agent-adapter'
import type { ConfigKeyDef } from '../../../shared/client-settings'
import { CODEX_KNOWN_KEYS } from './config-descriptor'
import type { CodexAsk } from './listing'
import { CodexRpcError } from './rpc-client'

const isTable = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** The value as its control shows it, or undefined for one of a kind the control has no form for. */
function shown(def: ConfigKeyDef, value: unknown): string | number | boolean | undefined {
  switch (def.type) {
    case 'toggle':
      // `tui.notifications` can also name the events it is on for.
      return typeof value === 'boolean'
        ? value
        : Array.isArray(value)
          ? value.length > 0
          : undefined
    case 'select':
      // `approval_policy` can also be a table with one key, `granular`.
      if (isTable(value)) return Object.hasOwn(value, 'granular') ? 'granular' : undefined
      return typeof value === 'string' ? value : undefined
    default:
      if (Array.isArray(value)) return value.filter((v) => typeof v === 'string').join(', ')
      return typeof value === 'string' ? value : undefined
  }
}

/** The operator's own file in the answer to `config/read`: not a project's, a profile's or a policy. */
export function shownConfig(
  answer: unknown
): { path: string | undefined; settings: Record<string, unknown> } | undefined {
  const layers = isTable(answer) && Array.isArray(answer.layers) ? answer.layers : []
  const own = layers.find(
    (l) => isTable(l) && isTable(l.name) && l.name.type === 'user' && l.name.profile == null
  ) as { name: { file?: unknown }; config?: unknown } | undefined
  if (!own) return undefined
  const settings: Record<string, unknown> = {}
  for (const def of CODEX_KNOWN_KEYS) {
    const parts = def.path.split('.')
    const leaf = parts.pop()!
    const table = parts.reduce<unknown>((t, k) => (isTable(t) ? t[k] : undefined), own.config)
    const value = isTable(table) ? shown(def, table[leaf]) : undefined
    if (value === undefined) continue
    const into = parts.reduce<Record<string, unknown>>(
      (t, k) => (t[k] ??= {}) as Record<string, unknown>,
      settings
    )
    into[leaf] = value
  }
  return { path: typeof own.name.file === 'string' ? own.name.file : undefined, settings }
}

const NO_ANSWER =
  'Codex CLI did not say what its settings are. Close this tab and open it again to ask once more.'

/** An error of Codex can quote a line of the file, so none is passed on. */
export async function readCodexConfig(ask: CodexAsk): Promise<ClientConfigReading> {
  let answer: unknown
  try {
    // From `/`, no project's settings are among them.
    answer = await ask('config/read', { cwd: '/', includeLayers: true })
  } catch (err) {
    if (err instanceof CodexRpcError && err.code === 'RPC_ERROR')
      return { path: undefined, settings: {}, corrupt: true }
    throw new Error(NO_ANSWER)
  }
  const read = shownConfig(answer)
  if (!read) throw new Error(NO_ANSWER)
  return { ...read, corrupt: false }
}
