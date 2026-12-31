/**
 * T545 D4 (spec §5.14, RFC §5.13): the rows of Settings → Clients' capability matrix. Built only
 * from each client's gates, the same ones every feature reads, so the table cannot disagree with
 * what the app does. A client whose manifest has not landed yet reads `unknown` in every cell: the
 * degradation rule's "never a wrong state".
 */
import type { ClientInfo, ProviderId } from '../../../shared/agent-adapter'
import { capabilityGates, type Gate, type WhenOff } from '../../../shared/capability-gates'
import { CLIENT_FEATURES, type ClientFeature } from './client-choice'

export interface MatrixCell {
  provider: ProviderId
  on: boolean
  /** Why the feature is off for this client; absent when it is on. `until-trusted`: a session of it can have it. */
  whenOff?: WhenOff | 'until-trusted'
}

export interface MatrixRow {
  key: ClientFeature
  cells: MatrixCell[]
}

export function matrixRows(infos: readonly ClientInfo[]): MatrixRow[] {
  const gates = infos.map((info) => ({
    provider: info.provider,
    untilTrusted: info.hookNeedsTrust === true,
    gates: info.manifest ? capabilityGates(info.manifest) : null
  }))
  return CLIENT_FEATURES.map((key) => ({
    key,
    cells: gates.map(({ provider, gates: g, untilTrusted }): MatrixCell => {
      if (!g) return { provider, on: false, whenOff: 'unknown' }
      const gate = g[key] as Gate
      if (gate.on) return { provider, on: true }
      const trust = untilTrusted && key === 'orchestratorGuard'
      return { provider, on: false, whenOff: trust ? 'until-trusted' : gate.whenOff }
    })
  }))
}
