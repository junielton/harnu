/**
 * Who opened an artifact (spec docs/specs/2026-12-30-artifacts, "Owner icon" and design.md §6): the rules shared
 * by the pane bar's owner icon, the terminal seal and the mark on a session's tab.
 */
import { useI18n } from 'vue-i18n'
import { useSessionsStore } from '../stores/sessions'
import { sessionTitle } from './session-label'
import { useTabsStore } from '../stores/tabs'
import { useUiStore } from '../stores/ui'
import { canResume } from './provider-gates'
import { sessionTabOf } from './tab-groups'
import type { Tab } from './tab-layout'

/** Against the selected session: it is its owner, another session is, or nobody is proven. */
export type OwnerState = 'mine' | 'other' | 'unknown'

/** `open`: a process; `parked`: none, wakes when selected; `closed`: no tab either; `lost`: no longer listed. */
export type OwnerPresence = 'open' | 'parked' | 'closed' | 'lost'

/** An agent opened this tab, or opened its target again. A tab only the operator opened has no owner to show. */
export function agentOpened(tab: Pick<Tab, 'openedBy' | 'openedAt' | 'ownerSessionId'>): boolean {
  return !!tab.ownerSessionId || tab.openedBy === 'agent' || tab.openedAt !== undefined
}

export function ownerState(
  owner: string | null | undefined,
  selectedId: string | null
): OwnerState {
  if (!owner) return 'unknown'
  return owner === selectedId ? 'mine' : 'other'
}

export function ownerPresence(facts: {
  listed: boolean
  live: boolean
  parked: boolean
  hasTab: boolean
}): OwnerPresence {
  if (!facts.listed) return 'lost'
  if (facts.live) return 'open'
  return facts.parked || facts.hasTab ? 'parked' : 'closed'
}

/** A session an artifact points at: its name, how it stands, and the one way to go to it. */
export function useSessionLink() {
  const sessions = useSessionsStore()
  const tabs = useTabsStore()
  const ui = useUiStore()
  const { t } = useI18n()

  function name(id: string): string {
    const session = sessions.findSessionById(id)
    return (session && sessionTitle(session, sessions.allSessions, t)) || id.slice(0, 8)
  }

  function presence(id: string): OwnerPresence {
    const session = sessions.findSessionById(id)
    return ownerPresence({
      listed: !!session,
      live: sessions.isSessionLive(id),
      parked: !!session?.hibernated,
      hasTab: Object.keys(tabs.layouts).some((f) => !!sessionTabOf(tabs.layoutOf(f), id))
    })
  }

  /** Select the session. A closed one is opened again only when its provider can resume it. */
  async function goTo(id: string): Promise<void> {
    const now = presence(id)
    if (now !== 'lost' && (now !== 'closed' || (await canResume(id)))) sessions.select(id)
    else ui.pushToast({ kind: 'warning', title: t('artifactOwner.cannotResume') })
  }

  return { name, presence, goTo }
}
