/**
 * T545 D3: how the board launches a card's session, by the card's client. The default client takes
 * the routing table's model and effort, as it always did; another client launches with its own
 * defaults and is named on the spawn. The `dispatched-with` line mirrors `manifest-drain.ts`.
 */
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'

export interface CardDispatchLaunch {
  /** The routing table's knobs, for the default client only. */
  bootOverride?: { model: string; effort: string }
  /** Another client, by id; absent for the default one. */
  provider?: string
  /** The `dispatched-with` audit line bound to the card. */
  note: string
}

export function cardDispatchLaunch(
  card: { provider?: string },
  routing: { model: string; effort: string }
): CardDispatchLaunch {
  const provider = card.provider
  if (provider !== undefined && provider !== DEFAULT_SESSION_PROVIDER) {
    return { provider, note: `dispatched-with: ${provider} · default` }
  }
  return {
    bootOverride: { model: routing.model, effort: routing.effort },
    note: `dispatched-with: ${routing.model}·${routing.effort}`
  }
}
