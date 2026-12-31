import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '../../src/renderer/src/i18n/en.json'
import ptBR from '../../src/renderer/src/i18n/pt-BR.json'
import { i18n } from '../../src/renderer/src/i18n'
import { noticeI18nOf } from '../../src/renderer/src/stores/command-router'
import { useSessionsStore } from '../../src/renderer/src/stores/sessions'

/**
 * Memory U3 S-4 — turning consolidation on sends transcript excerpts out of the machine, so the
 * folder menu says so, in both locales, before the switch flips.
 */

const REPO = '/repos/example-web'
const root = path.join(__dirname, '../..')
const file = (name: string): string => readFileSync(path.join(root, name), 'utf8')

type Menu = Record<string, string>

describe('the turn-on path discloses transcript egress in both locales', () => {
  let rows: Array<{ path: string; memoryConsolidation?: boolean }>
  const set = vi.fn(async (folder: string, on: boolean) => {
    const row = rows.find((r) => r.path === folder)
    if (row) row.memoryConsolidation = on
    else rows.push({ path: folder, memoryConsolidation: on })
    return { ok: true, enabled: on }
  })

  beforeEach(() => {
    setActivePinia(createPinia())
    rows = []
    set.mockClear()
    ;(globalThis as unknown as { window: unknown }).window = {
      api: {
        foldersLoad: vi.fn(async () => []),
        userProjectsList: vi.fn(async () => ({ projects: rows, hiddenPaths: [] })),
        orchestratorListArmed: vi.fn(async () => []),
        memoryConsolidationSet: set
      }
    }
  })
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window
  })

  it('states what is sent, where, through what, that it is off, and how to turn it off', () => {
    const text = (en.folderMenu as Menu).memoryConsolidationDisclosure
    expect(text).toMatch(/transcript excerpts/i)
    expect(text).toMatch(/this repo's sessions/i)
    // The call loads no settings file: it goes to Anthropic, or where Harnu's own environment says.
    expect(text).toMatch(/to Anthropic/)
    expect(text).toMatch(/own environment/i)
    expect(text).not.toMatch(/your configured model provider/i)
    expect(text).toMatch(/folder's name/i)
    expect(text).toMatch(/titles of its existing decisions and pages/i)
    expect(text).toMatch(/another provider, endpoint or key, it does not run/i)
    expect(text).toMatch(/claude CLI/)
    expect(text).toMatch(/off until you turn it on/i)
    expect(text).toMatch(/turn it off/i)

    const translated = (ptBR.folderMenu as Menu).memoryConsolidationDisclosure
    expect(translated).toMatch(/claude/)
    expect(translated).toMatch(/Anthropic/)
    expect(translated).toMatch(/endpoint/)
    expect(translated).toMatch(/nome da pasta/)
    expect(translated).not.toBe(text)
  })

  it('says that old digests move into weekly pages, where to, and that nothing is deleted', () => {
    const text = (en.folderMenu as Menu).memoryConsolidationRollupDisclosure
    expect(text).toMatch(/older than 30 days into weekly pages/i)
    expect(text).toMatch(/moves the originals to the archive folder/i)
    expect(text).toMatch(/nothing is deleted/i)
    expect(text).toMatch(/turning it off moves nothing back/i)

    const translated = (ptBR.folderMenu as Menu).memoryConsolidationRollupDisclosure
    expect(translated).toMatch(/\b30\b/)
    // The paragraph above says another provider means it does not run; this part does.
    expect(text).toMatch(
      /calls no model, so it also happens with another provider, except for summaries still waiting to be read\.$/i
    )
    expect(translated).not.toBe(text)
    expect(`${text}${translated}`).not.toContain('`')
  })

  it('says in the guide that a repo with another provider still gets its rollups', () => {
    expect(file('docs/user/project-memory.md')).toMatch(
      /Weekly rollups still happen there, since they call no model/
    )
  })

  it('shows that sentence in the same dialog, inside what a screen reader is told', () => {
    const menu = file('src/renderer/src/components/FolderMenu.vue')
    const body = menu.slice(menu.indexOf(':id="consolidationBodyId"'))
    expect(body.slice(0, body.indexOf('<template #footer>'))).toContain(
      "$t('folderMenu.memoryConsolidationRollupDisclosure')"
    )
  })

  it('writes the disclosure as plain text, with no markup the dialog would show as characters', () => {
    for (const locale of [en, ptBR]) {
      expect((locale.folderMenu as Menu).memoryConsolidationDisclosure).not.toContain('`')
    }
  })

  it('words every reason a sweep can be skipped for, in both locales', () => {
    const reasons = [
      'nothing-new',
      'repo-working',
      'repo-recently-active',
      'runner-busy',
      'daily-budget',
      'global-budget',
      'consolidation-off',
      'digests-off',
      'blocked',
      'state-unreadable',
      'other-provider',
      'settings-unreadable',
      'transcripts-unreadable',
      'check-failed',
      'log-unreadable'
    ]
    for (const locale of [en, ptBR]) {
      expect(Object.keys(locale.memoryPane.sweep.skipped).sort()).toEqual([...reasons].sort())
    }
  })

  it('labels the menu entry in both locales, the turn-on one as a step that asks', () => {
    expect((en.folderMenu as Menu).memoryConsolidationOn).toBe('Turn on memory consolidation…')
    expect((en.folderMenu as Menu).memoryConsolidationOff).toBe('Turn off memory consolidation')
    expect((ptBR.folderMenu as Menu).memoryConsolidationOn).toMatch(/…$/)
    expect((ptBR.folderMenu as Menu).memoryConsolidationOff).toBeTruthy()
  })

  it('asks first, and leaves the switch off when cancelled', async () => {
    const store = useSessionsStore()
    await store.reloadModel()

    await store.toggleMemoryConsolidation(REPO)
    expect(store.consolidationPrompt).toBe(REPO)
    expect(set).not.toHaveBeenCalled()

    store.cancelMemoryConsolidation()
    expect(store.consolidationPrompt).toBeNull()
    expect(set).not.toHaveBeenCalled()
    expect(store.memoryConsolidationPaths.has(REPO)).toBe(false)
  })

  it('turns on only on confirm, and off again without asking', async () => {
    const store = useSessionsStore()
    await store.reloadModel()

    await store.toggleMemoryConsolidation(REPO)
    await store.confirmMemoryConsolidation()
    expect(set).toHaveBeenLastCalledWith(REPO, true)
    expect(store.consolidationPrompt).toBeNull()
    expect(store.memoryConsolidationPaths.has(REPO)).toBe(true)

    await store.toggleMemoryConsolidation(REPO)
    expect(store.consolidationPrompt).toBeNull()
    expect(set).toHaveBeenLastCalledWith(REPO, false)
    expect(store.memoryConsolidationPaths.has(REPO)).toBe(false)
  })

  it('shows the disclosure in the folder menu dialog, the only way to confirm', () => {
    const menu = file('src/renderer/src/components/FolderMenu.vue')
    expect(menu).toContain("id: 'memory-consolidation'")
    expect(menu).toContain("$t('folderMenu.memoryConsolidationDisclosure')")
    expect(menu).toContain('sessions.consolidationPrompt')
    expect(menu).toContain('sessions.confirmMemoryConsolidation()')
    expect(menu).toContain('sessions.cancelMemoryConsolidation()')
  })

  it('says the same in the user guide, and takes a page back by retracting it only', () => {
    const guide = file('docs/user/project-memory.md')
    const from = guide.indexOf('## Memory consolidation')
    const section = guide.slice(from, guide.indexOf('\n## ', from + 3))
    expect(section).toMatch(/to Anthropic/)
    expect(section).toMatch(/does not run/i)
    expect(section).not.toMatch(/your custom endpoint|your model provider/i)
    expect(section).toMatch(/folder's name/i)
    expect(section).toMatch(/retracted: YYYY-MM-DD/)
    expect(section).toMatch(/organization's managed settings set/i)
    expect(section).toMatch(/any of its worktrees/i)
    expect(section).toMatch(/worktree that has been removed since is treated like any other/i)
    expect(section).toMatch(/not answered by Anthropic directly/i)
    expect(section).toMatch(/could not be read/i)
    expect(section).toMatch(/Amazon Bedrock or Google Vertex AI/i)
    expect(section).toMatch(/gateway that passes on Anthropic's own names and ids/i)
    expect(section).toMatch(/transcript that is gone/i)
    expect(section).toMatch(/Microsoft Foundry or Claude Platform on AWS/i)
    expect(section).toMatch(/may answer with the same names and ids/i)
    expect(section).toMatch(/cannot open a folder of Claude Code's transcripts/i)
    expect(section).toMatch(/titles of decisions and pages are sent whichever session wrote them/i)
    expect(section).not.toMatch(/model that is not Anthropic's/i)
    // Deleting the file is not the same: a page it had replaced stays replaced, with no successor.
    expect(section).not.toMatch(/delete the file or/i)
  })

  it('README lists consolidation as opt-in network activity', () => {
    const readme = file('README.md')
    const section = readme.slice(readme.indexOf('## Network activity'))
    const optIn = section.slice(section.indexOf('**Opt-in:**'))
    const row = optIn.split('\n').find((l) => /memory consolidation/i.test(l)) ?? ''
    expect(row).not.toMatch(/or your custom endpoint/i)
    expect(row).toMatch(/folder's name.*titles/i)
    expect(row).toMatch(/does not run.*another provider/i)
    expect(row).toMatch(/organization's managed settings set/i)
    expect(row).toMatch(/Harnu's own environment sets/i)
    expect(row).toMatch(/not answered by Anthropic directly/i)
    expect(row).toMatch(/`claude`/)
    expect(row).toMatch(/transcript excerpts and digests/i)
    expect(row).toMatch(/only for a repo where you turned (it|consolidation) on/i)
  })
})

/** Memory chapter 6, first use S-1 (AC-1): the design contract and the words the later slices use. */
describe('every state of the Memory chapter has its words', () => {
  /** A line of each new or renamed screen, by the key the slice that draws it reads. */
  const words: Record<string, string> = {
    'scheduler.notice.memoryImportBody':
      'Past sessions of {folder} added to its memory: {count}. They were added on this computer only, no model read them. Open Project memory to read them.',
    'scheduler.notice.memoryImportTitle': 'Past sessions added to memory',
    'keybindings.actions.folder_projectMemory': 'Project memory',
    'memoryPane.global.toast.accepted': 'Shared with every project',
    'memoryPane.global.refused.PROPOSAL_ACCEPTED':
      'This one was already accepted. Press Accept again to clear this copy. To take its page away, open Shared with every project and press Retire.',
    'memoryPane.history.buttonHeldMixed':
      'History: {count} page disappeared or lost most of its text | History: {count} pages disappeared or lost most of their text',
    'memoryPane.tab.hot': 'now',
    'memoryPane.tab.timeline': 'sessions',
    'memoryPane.tab.review': 'review',
    'tabs.viewsMenu.projectMemory': 'Project memory',
    'folderMenu.projectMemory': 'Project memory',
    'memoryPane.announce.title': 'Harnu keeps a memory of each project',
    'memoryPane.announce.body': 'What was decided and where you left off.',
    'memoryPane.announce.open': 'Open memory',
    'memoryPane.import.offer': 'Older sessions may not be in memory.',
    'memoryPane.import.dismiss': 'Dismiss',
    'memoryPane.turnOn': 'Turn on',
    'memoryPane.turnOnFailed': "Couldn't turn it on. Try again.",
    'memoryPane.injection.notGiven':
      'New sessions in this folder are not given the “where we left off” note.',
    'memoryPane.injection.bothOff':
      'Session summaries are off for this folder, and new sessions are not given the “where we left off” note.',
    'memoryPane.empty.off':
      'Session summaries are off for this folder, so nothing is being written.',
    'memoryPane.review.off':
      'Off for this project. Harnu can read past sessions and propose decisions and rules.',
    'memoryPane.review.turnOn': 'Turn on…',
    'memoryPane.review.turnOff': 'Turn off',
    'memoryPane.review.turnFailed': "Couldn't turn this on or off. Try again.",
    'memoryPane.review.thisProject': 'This project',
    'memoryPane.review.everyProject': 'Every project · from {folder} · saves as {page}',
    'memoryPane.review.nothing': 'Nothing waits for you.',
    'memoryPane.review.appliedHere': 'Applied here',
    'memoryPane.review.shared': 'Shared with every project',
    'memoryPane.review.appliedEmpty': 'Nothing applied here yet.',
    'memoryPane.review.sharedEmpty': 'Nothing shared yet.',
    'memoryPane.review.tabCount': '{count} to review',
    'memoryPane.checks.count': '{count} entry needs a look | {count} entries need a look',
    'memoryPane.checks.none': 'No entry needs a look.',
    'memoryPane.checks.noGit':
      'Missing code is not checked: git is not installed on this computer.',
    'memoryPane.checks.checking': 'Checking entries…',
    'memoryPane.checks.failed': "Couldn't check the entries.",
    'memoryPane.checks.title.clash': 'Two decisions may disagree',
    'memoryPane.checks.title.clashEntries': 'Two entries may disagree',
    'memoryPane.checks.title.code-gone': 'Something it names is gone',
    'memoryPane.checks.title.expired': 'Past its date',
    'memoryPane.checks.chip.clash': 'Conflict',
    'memoryPane.checks.chip.code-gone': 'Code gone',
    'memoryPane.checks.chip.expired': 'Expired',
    'memoryPane.checks.older': 'Older:',
    'memoryPane.checks.newer': 'Newer:',
    'memoryPane.checks.movedTo': 'Moved to {path}',
    'memoryPane.checks.expiredOn': 'Expired on {date}',
    'memoryPane.checks.open': 'Open',
    'memoryPane.checks.dismiss': 'Dismiss',
    'memoryPane.checks.dismissHint': 'Sessions stop seeing this flag too',
    'memoryPane.checks.dismissFailed': "Couldn't dismiss that flag. Try again.",
    'memoryPane.checks.entryGone': 'That entry is gone.',
    'memoryPane.checks.fixHint': 'To fix one, ask a session.',
    'memoryPane.history.title': 'History',
    'memoryPane.history.buttonHeld':
      'History: {count} page disappeared | History: {count} pages disappeared',
    'memoryPane.history.buttonFailed': 'History: the last save failed',
    'memoryPane.history.back': 'Back',
    'memoryPane.history.scope.label': 'History of',
    'memoryPane.history.scope.project': 'This project',
    'memoryPane.history.scope.global': 'Every project',
    'memoryPane.history.lastSaved': 'Last saved {when}.',
    'memoryPane.history.neverSaved': 'Not saved yet.',
    'memoryPane.history.when.today': 'today at {time}',
    'memoryPane.history.when.yesterday': 'yesterday at {time}',
    'memoryPane.history.when.date': '{date} at {time}',
    'memoryPane.history.saveFailed': 'The last save failed: {reason}',
    'memoryPane.history.leftOut': 'Not kept in history: {files}.',
    'memoryPane.history.off': 'History is off: git is not installed on this computer.',
    'memoryPane.history.loading': 'Loading history…',
    'memoryPane.history.error': "Couldn't read the history.",
    'memoryPane.history.empty': 'No changes recorded yet.',
    'memoryPane.history.today': 'Today',
    'memoryPane.history.yesterday': 'Yesterday',
    'memoryPane.history.change.added': 'added',
    'memoryPane.history.change.changed': 'changed',
    'memoryPane.history.change.removed': 'removed',
    'memoryPane.history.filter': 'Show only {page}',
    'memoryPane.history.filtered': 'Showing {page} only.',
    'memoryPane.history.clearFilter': 'Show all pages',
    'memoryPane.history.filterEmpty': 'No changes to {page} recorded.',
    'memoryPane.history.more': 'Show older changes',
    'memoryPane.history.restore': 'Restore previous',
    'memoryPane.history.restoring': 'Restoring…',
    'memoryPane.history.restored': 'Restored {page}',
    'memoryPane.history.restoredAll': '{count} page restored | {count} pages restored',
    'memoryPane.history.restoredNone': 'Nothing to restore.',
    'memoryPane.history.restoreFailed':
      "Couldn't finish restoring. History still has the earlier text.",
    'memoryPane.history.confirm.title': 'Restore an older version?',
    'memoryPane.history.confirm.body':
      '{count} line of the current {page} would go. History keeps it, so you can bring it back. | {count} lines of the current {page} would go. History keeps them, so you can bring them back.',
    'memoryPane.history.confirm.run': 'Restore',
    'memoryPane.history.confirm.cancel': 'Cancel',
    'memoryPane.history.held':
      '{count} page disappeared. It is kept here. | {count} pages disappeared. They are kept here.',
    'memoryPane.history.heldMixed':
      '{count} page disappeared or lost most of its text. It is kept here. | {count} pages disappeared or lost most of their text. They are kept here.',
    'memoryPane.history.restoreAll': 'Restore memory',
    'memoryPane.history.acceptRemoval':
      'Accept removal of {count} page | Accept removal of {count} pages',
    'memoryPane.history.acceptRemovalHint':
      'History records these pages as they are now. Older versions stay.',
    'memoryPane.history.acceptRemovalFailed': "Couldn't accept the removal. Try again.",
    'memoryPane.history.emptyHolds':
      'The history holds {count} page, last saved {when}. | The history holds {count} pages, last saved {when}.',
    'memoryPane.backup.save': 'Save backup…',
    'memoryPane.backup.restore': 'Restore from backup…',
    'memoryPane.backup.clear': 'Clear history…',
    'memoryPane.backup.clearBlocked':
      "You can't clear it while pages are missing or cut short: history has the only copy of their text.",
    'memoryPane.backup.saving': 'Saving backup…',
    'memoryPane.backup.restoring': 'Restoring from backup…',
    'memoryPane.backup.clearing': 'Clearing history…',
    'memoryPane.backup.saveDialog': 'Save memory backup',
    'memoryPane.backup.openDialog': 'Choose a memory backup',
    'memoryPane.backup.saved': 'Backup saved',
    'memoryPane.backup.leftOut': 'Left out of the backup: {files}.',
    'memoryPane.backup.saveFailed': "Couldn't save the backup.",
    'memoryPane.backup.restored':
      '{count} page brought back from the backup | {count} pages brought back from the backup',
    'memoryPane.backup.restoredNone': 'No page was missing, so nothing was written.',
    'memoryPane.backup.badFile': 'That file is not a memory backup.',
    'memoryPane.backup.restoreFailed':
      "Couldn't finish restoring. History still has the earlier text.",
    'memoryPane.backup.confirm.titleProject': "Clear this project's history?",
    'memoryPane.backup.confirm.titleGlobal': 'Clear the history of what every project shares?',
    'memoryPane.backup.confirm.body':
      "This removes every earlier version, so a page you deleted can no longer be brought back. Today's pages stay. A backup file you saved before still holds the old text.",
    'memoryPane.backup.confirm.run': 'Clear history',
    'memoryPane.backup.confirm.cancel': 'Cancel',
    'memoryPane.backup.cleared': 'History cleared',
    'memoryPane.backup.clearFailed': "Couldn't clear the history.",
    'memoryPane.kept.row':
      'Deleted text from {count} session is still searchable | Deleted text from {count} sessions is still searchable',
    'memoryPane.kept.forget': 'Forget',
    'memoryPane.kept.forgetHint': 'Erase the deleted text Harnu kept',
    'memoryPane.kept.confirm':
      "Forget it? The deleted prompts, Claude's replies and command output from this session are erased for good. Session summaries and “Where we left off” stay, and can quote a reply. | Forget it? The deleted prompts, Claude's replies and command output from these sessions are erased for good. Session summaries and “Where we left off” stay, and can quote a reply.",
    'memoryPane.kept.cancel': 'Cancel',
    'memoryPane.kept.forgetting': 'Forgetting…',
    'memoryPane.kept.failed': "Couldn't forget. Try again.",
    'memoryLocation.capture.eyebrow': 'Capture',
    'memoryLocation.capture.label': 'Capture sessions by default',
    'memoryLocation.capture.hint':
      "Off: only folders where you chose “{item}” are captured. Turning it off also erases the prompts, Claude's replies and command output kept from every other folder.",
    'memoryLocation.capture.failed': "Couldn't change the capture setting. Try again.",
    'approvalInbox.memory.lessons':
      '{count} lesson to share with every project waits for you | {count} lessons to share with every project wait for you',
    'approvalInbox.memory.lessonsFrom': 'from {folder}',
    'approvalInbox.memory.openLessons': 'Open the lessons waiting for you'
  }
  const read = (locale: unknown, key: string): unknown =>
    key.split('.').reduce<unknown>((at, part) => (at as Menu | undefined)?.[part], locale)
  const placeholders = (text: string): string[] => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort()

  it('has each line in English, as the screens read it', () => {
    for (const [key, text] of Object.entries(words))
      expect([key, read(en, key)]).toEqual([key, text])
  })

  it('has each line in Portuguese, with the same values and plural forms', () => {
    for (const [key, text] of Object.entries(words)) {
      const translated = read(ptBR, key)
      expect([key, typeof translated]).toEqual([key, 'string'])
      const value = translated as string
      expect([key, value.split(' | ').map(placeholders)]).toEqual([
        key,
        text.split(' | ').map(placeholders)
      ])
      expect([key, value === text]).toEqual([key, false])
    }
  })

  it('writes lines vue-i18n can read, with nothing left unfilled', () => {
    const values = { folder: 'a', page: 'b', time: 'c', date: 'd', when: 'e', reason: 'f' }
    const more = { files: 'g', path: 'h', item: 'i' }
    for (const locale of ['en', 'pt-BR'] as const) {
      i18n.global.locale.value = locale
      for (const key of Object.keys(words)) {
        const out = i18n.global.t(key, { ...values, ...more, count: 2 }, 2)
        expect([locale, key, out === key, /[{}|]/.test(out)]).toEqual([locale, key, false, false])
      }
    }
    i18n.global.locale.value = 'en'
  })

  it('no longer sends the reader back to a menu to turn consolidation off', () => {
    const text = (en.folderMenu as Menu).memoryConsolidationDisclosure
    expect(text).not.toMatch(/open this menu again/i)
    expect(text).toMatch(/turn it off, press Turn off in the review tab of Project memory\.$/i)
    const translated = (ptBR.folderMenu as Menu).memoryConsolidationDisclosure
    expect(translated).not.toMatch(/abra este menu de novo/i)
    // The same ending, built from the tab's and the pane's own names.
    const { tab, label } = ptBR.memoryPane
    expect(translated).toMatch(new RegExp(`${tab.review} .*${label}\\.$`))
  })

  it('names the tabs, the review sections, the strip, history, checks and the menu row', () => {
    const design = file('design.md').replace(/\s+/g, ' ')
    for (const said of [
      'now · decisions · sessions · graph · review',
      '**The "review" tab.**',
      '**Applied here**',
      '**Shared with every project**',
      '**Import strip',
      '**The history button.**',
      '**The checks line.**',
      'Roadmap board, Project memory, PR stack',
      'Capture sessions by default',
      'lesson to share with every project',
      '**First day.**',
      '**Tab strip (',
      '**The "now" line',
      'ends with a "Turn on" button',
      'then says what it would have said',
      '**The consolidation line, on and off.**',
      '**The kept-sessions row (',
      '**History view (',
      '**Restore memory**',
      '**Accept removal**',
      '**Save backup…**',
      'History: a page disappeared or lost most of its text',
      '**This project / Every project**',
      'a toggle button (`chevron-right`',
      '"Replaces “…”"',
      '**source summary**',
      'Something it names is gone'
    ])
      expect([said, design.includes(said)]).toEqual([said, true])
    expect(design).not.toContain('hot · decisions · timeline')
  })

  it('keys the import notice where main-built notices can be translated', () => {
    const keys = {
      titleKey: 'scheduler.notice.memoryImportTitle',
      descriptionKey: 'scheduler.notice.memoryImportBody'
    }
    const params = { folder: 'example-web', count: 25 }
    expect(noticeI18nOf({ ...keys, params })).toEqual({ ...keys, params })
  })
})
