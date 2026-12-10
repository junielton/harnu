/**
 * T545 D3: how the board launches a card's session, by the card's client. The default client takes
 * the routing table's model and effort, as it always did; another client launches with the model
 * and effort its manifest entry wrote on the card (D-5), else its own defaults, and is named on the
 * spawn. The `dispatched-with` line mirrors `manifest-drain.ts`.
 */
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'

export interface CardDispatchLaunch {
  /** The routing table's knobs for the default client; the card's own for another client (D-5). */
  bootOverride?: { model?: string; effort?: string }
  /** Another client, by id; absent for the default one. */
  provider?: string
  /** The `dispatched-with` audit line bound to the card. */
  note: string
}

/** The card's client when it is not the default one (its launch skips the routing table), else null. */
export function otherClientOf(card: { provider?: string }): string | null {
  const provider = card.provider
  return provider !== undefined && provider !== DEFAULT_SESSION_PROVIDER ? provider : null
}

export function cardDispatchLaunch(
  card: { provider?: string; clientModel?: string; clientEffort?: string },
  routing: { model: string; effort: string }
): CardDispatchLaunch {
  const provider = otherClientOf(card)
  if (provider) {
    const { clientModel: model, clientEffort: effort } = card
    if (!model && !effort) return { provider, note: `dispatched-with: ${provider} · default` }
    return {
      provider,
      bootOverride: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) },
      note: `dispatched-with: ${provider} · ${model ?? 'default'}·${effort ?? 'default'}`
    }
  }
  return {
    bootOverride: { model: routing.model, effort: routing.effort },
    note: `dispatched-with: ${routing.model}·${routing.effort}`
  }
}
