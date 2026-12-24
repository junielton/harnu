import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '../../src/renderer/src/i18n/en.json'
import ptBR from '../../src/renderer/src/i18n/pt-BR.json'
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
      /calls no model, so it also happens with another provider, except for digests still waiting to be read\.$/i
    )
    expect(translated).toMatch(/menos com os resumos que ainda esperam leitura\.$/)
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
