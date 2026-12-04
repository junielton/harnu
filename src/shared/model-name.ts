/**
 * A model id as the footer names it. Pure and framework-free: the renderer (transcript fallback)
 * and main (the telemetry composition, T577) must agree on the wording, so both import this file.
 */

/**
 * The Claude model families Harnu recognises. One list for both the footer name and the context
 * window (`contextWindowForModel` in main), so a new family can't land in only one of them.
 */
export const MODEL_FAMILIES = ['opus', 'sonnet', 'haiku', 'fable', 'mythos'] as const

const MODEL_ID_RE = new RegExp(`^claude-(${MODEL_FAMILIES.join('|')})-(\\d+)(?:-(\\d+))?`, 'i')

/** `claude-opus-4-8[1m]` → `Opus 4.8`. An id this does not recognise is shown as it is. */
export function prettyModelName(modelId: string): string {
  const m = MODEL_ID_RE.exec(modelId)
  if (!m) return modelId
  const family = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1).toLowerCase()
  return `${family} ${m[3] ? `${m[2]}.${m[3]}` : m[2]}`
}

/** `claude-opus-5-5` → `5`: the major version of a known family, or null. */
export function modelGeneration(modelId: string): number | null {
  const m = MODEL_ID_RE.exec(modelId)
  return m ? Number(m[2]) : null
}

/** `claude-opus-4-8[1m]` → `claude-opus-4-8`: the id without the context-window suffix. */
export const baseModelId = (modelId: string): string => modelId.replace(/\[[^\]]*\]$/, '')
