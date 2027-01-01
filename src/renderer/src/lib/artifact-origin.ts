/**
 * Who opened an artifact (spec docs/specs/2026-12-30-artifacts, "Owner icon" and design.md §6): the rules shared
 * by the pane bar's owner icon, the terminal seal and the mark on a session's tab.
 */
import { computed, reactive, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useI18n } from 'vue-i18n'
import { useSessionsStore } from '../stores/sessions'
import { sessionTitle } from './session-label'
import { useTabsStore } from '../stores/tabs'
import { useUiStore } from '../stores/ui'
import { canResume } from './provider-gates'
import { sessionTabOf } from './tab-groups'
import { groupsInOrder } from './tab-layout'
import { agentOpened, artifactTargetOf } from './artifacts-view'
import { folderOnScreen } from './tab-sync'

// The pure tab rules live in `artifacts-view`: the artifacts store reads them without reaching the terminal.
export {
  agentOpened,
  artifactKind,
  artifactTabs,
  artifactTabsOf,
  artifactTargetOf,
  type ArtifactTab
} from './artifacts-view'
export type { ArtifactKind } from '../../../shared/artifacts'

/** Against the selected session: it is its owner, another session is, or nobody is proven. */
export type OwnerState = 'mine' | 'other' | 'unknown'

/** `open`: a process; `parked`: none, wakes when selected; `closed`: no tab either; `lost`: no longer listed. */
export type OwnerPresence = 'open' | 'parked' | 'closed' | 'lost'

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

/**
 * Whose agent-opened tabs are on screen (the shown tab of each group of the folder shown). The seal of the selected
 * session and the mark on the owner's tab both read it.
 */
export const useArtifactScreen = defineStore('artifact-screen', () => {
  const sessions = useSessionsStore()
  const tabs = useTabsStore()
  void tabs.loadSaved()
  sessions.registerMigrateHandler((fromId, toId) => tabs.rekeySaved(fromId, toId))

  const shown = computed<Array<{ key: string; owner: string }>>(() => {
    const folder = folderOnScreen(sessions)
    const layout = folder ? tabs.layouts[folder] : undefined
    if (!folder || !layout || tabs.isFolderViewHeld(folder)) return []
    const only = tabs.maximizedGroupOf(folder) ?? tabs.expandedGroupOf(folder)
    return groupsInOrder(layout).flatMap((group) => {
      if (only && group.id !== only) return []
      const tab = group.activeTabId ? layout.tabs[group.activeTabId] : undefined
      if (!tab?.ownerSessionId || !agentOpened(tab) || !artifactTargetOf(tab)) return []
      return [{ key: `${folder}\0${tab.id}`, owner: tab.ownerSessionId }]
    })
  })

  /** The order each tab came on screen in. */
  const since = ref(new Map<string, number>())
  let sequence = 0
  watch(
    shown,
    (list) => {
      since.value = new Map(list.map(({ key }) => [key, since.value.get(key) ?? ++sequence]))
    },
    { immediate: true, flush: 'sync' }
  )

  /** Owners on screen other than the selected session, the one whose tab was shown last first. */
  const foreign = computed(() =>
    shown.value
      .filter(({ owner }) => owner !== sessions.selectedId)
      .sort((a, b) => (since.value.get(b.key) ?? 0) - (since.value.get(a.key) ?? 0))
      .map(({ owner }) => owner)
  )

  return { foreign }
})

export interface SessionLink {
  name: (id: string) => string
  presence: (id: string) => OwnerPresence
  /**
   * Whether a click on a link to this session would reach it, or `null` until its provider has answered: words
   * promise a click only on `true`, and say it cannot be resumed only on `false`.
   */
  reachable: (id: string) => boolean | null
  goTo: (id: string) => Promise<void>
}

/** By session id, whether its provider can open it again. Filled as ids are asked about. */
const resumable = reactive(new Map<string, boolean>())
const askedResume = new Set<string>()

function canResumeNow(id: string): boolean | null {
  if (!askedResume.has(id)) {
    askedResume.add(id)
    void canResume(id).then((yes) => resumable.set(id, yes))
  }
  return resumable.get(id) ?? null
}

/** A session an artifact points at: its name, how it stands, and the one way to go to it. */
export function useSessionLink(): SessionLink {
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
      hasTab: Object.values(tabs.everyLayout).some((layout) => !!sessionTabOf(layout, id))
    })
  }

  function reachable(id: string): boolean | null {
    const now = presence(id)
    if (now === 'open') return true
    return now === 'lost' ? false : canResumeNow(id)
  }

  /**
   * Select the session. One with no process, parked or closed, is opened again only when its provider can resume
   * it: the rule a reply to it is held by.
   */
  async function goTo(id: string): Promise<void> {
    const now = presence(id)
    if (now !== 'lost' && (now === 'open' || (await canResume(id)))) sessions.select(id)
    else ui.pushToast({ kind: 'warning', title: t('artifactOwner.cannotResume') })
  }

  return { name, presence, reachable, goTo }
}
