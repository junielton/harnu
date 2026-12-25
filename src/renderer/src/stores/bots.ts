/**
 * Automations P8 S-4 — the window's bots: the rows `bots:list` gives, the homes the sidebar shows for the
 * general ones, and Talk. The sessions store holds it from the app's start; the screens of the later
 * slices hold it too, and the push stays subscribed until the last holder lets go.
 */
import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'
import type { BotRow } from '../../../preload'
import { i18n } from '../i18n'
import { refusalText } from '../lib/automations-view'
import { useSessionsStore } from './sessions'
import { useUiStore, type Toast } from './ui'

/** What main says about a Talk: a key of `automations.bot.*`, what fills it, and a second line. */
interface Said {
  params?: Record<string, string>
  more?: { key: string; params: Record<string, string> }
}

export const useBotsStore = defineStore('bots', () => {
  const rows = shallowRef<BotRow[]>([])
  /** The home of each general bot and its present name. A bot of a project works in the project. */
  const homes = computed<ReadonlyMap<string, string>>(
    () =>
      new Map(rows.value.filter((r) => r.bot.home === 'general').map((r) => [r.path, r.bot.name]))
  )

  let reads = 0
  async function refresh(): Promise<void> {
    const read = ++reads
    try {
      const list = await window.api.botsList()
      if (read === reads) rows.value = Array.isArray(list) ? list : []
    } catch (err) {
      // What was read before stands.
      console.warn('[bots] the list could not be read', err)
    }
  }

  let holders = 0
  let unsubscribe: (() => void) | null = null
  /** Hold the store live and read it; the answer lets go again, and is no action of the store. */
  function wire(): () => void {
    if (typeof window.api.botsList !== 'function') return () => {}
    holders++
    if (!unsubscribe) {
      const offs = [
        window.api.onBotsChanged(() => void refresh()),
        window.api.onBotReadOnly((n) => say('warning', n.notice, n))
      ]
      unsubscribe = () => offs.forEach((off) => off())
    }
    void refresh()
    let held = true
    return () => {
      if (!held) return
      held = false
      if (--holders > 0) return
      unsubscribe?.()
      unsubscribe = null
    }
  }

  const words = (key: string, params: Record<string, string> = {}): string =>
    i18n.global.t(`automations.bot.${key}`, params)
  function say(kind: Toast['kind'], key: string, { params, more }: Said): void {
    useUiStore().pushToast({
      kind,
      title: words(key, params),
      ...(more ? { description: words(more.key, more.params) } : {})
    })
  }

  /** The bots a Talk is being opened with: a second press meanwhile does nothing. */
  const opening = new Set<string>()

  /**
   * Open a session with a bot, in a tab. Main runs the checks and mints the id; the row carries that id to
   * the spawn. Returns the row's id, or null when nothing opened, which a toast explains. That it is read
   * only comes with the start (`onBotReadOnly`), as it does for a resume.
   */
  async function talk(id: string): Promise<string | null> {
    if (opening.has(id)) return null
    opening.add(id)
    try {
      const talk = await window.api.botsTalk(id)
      if (!talk.ok) {
        say('danger', talk.error, talk)
        return null
      }
      const sessions = useSessionsStore()
      // A bot saved a moment ago: its home may not be listed yet.
      if (!sessions.findFolderByPath(talk.folder)) await refresh()
      const row = await sessions.openTalk(talk.folder, talk.sessionId)
      if (row === null) throw new Error(talk.folder)
      return row
    } catch (err) {
      useUiStore().pushToast({
        kind: 'danger',
        title: i18n.global.t('terminalPane.spawnFailed'),
        description: refusalText(err)
      })
      return null
    } finally {
      opening.delete(id)
    }
  }

  return { rows, homes, wire, refresh, talk }
})
