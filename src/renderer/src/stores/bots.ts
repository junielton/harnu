/**
 * Automations P8 S-4 — the window's bots: the rows `bots:list` gives, the homes the sidebar shows for the
 * general ones, Talk, and which bot the form is open for. The sessions store holds it from the app's start; the
 * Automations screen holds it too, and the push stays subscribed until the last holder lets go.
 */
import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import type { BotDraft, BotRefusal, BotRow } from '../../../preload'
import { i18n } from '../i18n'
import { refusalText } from '../lib/automations-view'
import { causeOf, todayIsOld } from '../lib/bots-view'
import { folderHue, type FolderHue } from '../lib/folder-hue'
import { useSessionsStore } from './sessions'
import { useUiStore, type Toast } from './ui'

/** What main says about a Talk: a key of `automations.bot.*`, what fills it, and a second line. */
interface Said {
  params?: Record<string, string>
  more?: { key: string; params: Record<string, string> }
}

type BotProposal = BotRow['proposals'][number]

/** The bot form: a new bot (in `folder`, from New here) or one to edit. */
export type BotsDialog = { kind: 'new'; folder?: string } | { kind: 'edit'; id: string }

export const useBotsStore = defineStore('bots', () => {
  const rows = shallowRef<BotRow[]>([])
  /** The home of each general bot and its present name. A bot of a project works in the project. */
  const homes = computed<ReadonlyMap<string, string>>(
    () =>
      new Map(rows.value.filter((r) => r.bot.home === 'general').map((r) => [r.path, r.bot.name]))
  )

  /** Each bot's name and colour, for the avatar on its routines' rows. */
  const owners = computed<ReadonlyMap<string, { name: string; hue: FolderHue }>>(
    () =>
      new Map(rows.value.map(({ bot }) => [bot.id, { name: bot.name, hue: folderHue(bot.folder) }]))
  )

  /** The list was read at least once: a bot that is not in it is gone. */
  const loaded = ref(false)
  let reads = 0
  /** When `rows` were read: what they say of today is out of date after a while (`todayIsOld`). */
  let readAt = 0
  async function refresh(): Promise<void> {
    const read = ++reads
    try {
      const list = await window.api.botsList()
      if (read !== reads) return
      rows.value = Array.isArray(list) ? list : []
      readAt = Date.now()
      loaded.value = true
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
      // Until it has a name of its own, its row says whose session it is (`sessionTitle`).
      const session = sessions.allSessions.find((s) => s.sessionId === row)
      const bot = rows.value.find((r) => r.bot.id === id)?.bot.name
      if (session && bot) Object.assign(session, { talkWith: bot })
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

  /** Read them again when a time of today has come, or the day changed (the screen's minute tick). */
  function tick(now: number): void {
    if (rows.value.length > 0 && todayIsOld(rows.value, readAt, now)) void refresh()
  }

  // ── The form ─────────────────────────────────────────────────────────────────────────────────
  const dialog = ref<BotsDialog | null>(null)
  function openNew(folder?: string): void {
    dialog.value = { kind: 'new', ...(folder ? { folder } : {}) }
  }
  function openEdit(id: string): void {
    dialog.value = { kind: 'edit', id }
  }
  function closeDialog(): void {
    dialog.value = null
  }

  const get = (id: string): Promise<{ row: BotRow; who: string } | BotRefusal> =>
    window.api.botsGet(id)

  /** Save the form. Null when it is saved, and the rows are read again; else what main refused. */
  async function save(draft: BotDraft): Promise<BotRefusal | null> {
    const saved = await window.api.botsSave(draft)
    if (!saved.ok) return saved
    await refresh()
    return null
  }

  /** Take a bot off the list: its routines turn off, and its folder stays. */
  async function remove(id: string): Promise<BotRefusal | null> {
    const removed = await window.api.botsRemove(id)
    if (!removed.ok) return removed
    await refresh()
    return null
  }

  // ── Its suggestions ──────────────────────────────────────────────────────────────────────────
  /** The bot whose screen is to open at Suggested changes (**Review** in Needs you). */
  const reviewing = ref<string | null>(null)

  /**
   * Answer a suggestion as it is on the screen. Gives it back as main left it: still waiting when what it
   * would change is not what was shown, and then nothing was applied. Null when main refused, which a toast says.
   */
  async function answer(
    { id, botId, targetHash: seenHash }: BotProposal,
    what: 'accept' | 'refuse'
  ): Promise<BotProposal | null> {
    const row = rows.value.find((r) => r.bot.id === botId)
    try {
      const got = await window.api.botsProposal({ id, answer: what, seenHash })
      if (got.ok) return got.proposal
      if (got.error === 'gone') {
        useUiStore().pushToast({
          kind: 'danger',
          title: i18n.global.t('automations.bot.suggestionGone')
        })
        return null
      }
      say('danger', got.error, {
        params: { bot: row?.bot.name ?? '', path: row?.path ?? '', ...got.params }
      })
      return null
    } catch (err) {
      useUiStore().pushToast({
        kind: 'danger',
        title: i18n.global.t('automations.notSaved'),
        description: causeOf(err)
      })
      return null
    } finally {
      await refresh()
    }
  }

  return {
    rows,
    loaded,
    reviewing,
    answer,
    homes,
    owners,
    wire,
    refresh,
    tick,
    talk,
    dialog,
    openNew,
    openEdit,
    closeDialog,
    get,
    save,
    remove
  }
})
