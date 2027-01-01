/**
 * The links of a canvas box on the renderer side (canvas links S-3, `design.md` §6 "Opening a
 * link"): what is typed in the popover's field, and what a press on a link does. The pane sends the
 * board's path and the reference; the main process says what it leads to (`src/main/canvas-links.ts`)
 * and nothing here opens anything else.
 */
import { parseGithubPrUrl } from '../../../main/github-remote'
import { linkRefProblem, type BoxLink } from '../../../shared/canvas-box-extras'
import { displayAlias } from '../components/folder-alias'
import { i18n } from '../i18n'
import { useHelpersStore } from '../stores/helpers'
import { usePrStackStore } from '../stores/pr-stack'
import { useRoadmapStore } from '../stores/roadmap'
import { useSessionsStore } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { hasCanvasSuffix } from './canvas-suffix'

export type LinkRef = Pick<BoxLink, 'kind' | 'ref'>

/** The board a link is written on, and the folder of the pane that shows it. */
export interface LinkBoard {
  path: string
  folder: string
}

/**
 * What the field's text is: a pull request or a page to add as it is, words to search for, or
 * nothing to offer. `repo` is the project's `owner/name`.
 */
export function typedLink(text: string, repo: string | null): LinkRef | 'search' | null {
  const typed = text.trim()
  if (typed === '') return null
  const number = /^#(\d{1,7})$/.exec(typed)
  if (number) return { kind: 'pr', ref: number[1] }
  if (!/^https?:\/\//i.test(typed)) return 'search'
  if (linkRefProblem('url', typed) !== null) return null
  const url = new URL(typed)
  if (url.username !== '' || url.password !== '') return null
  const pr = parseGithubPrUrl(typed)
  const ours = pr !== null && repo?.toLowerCase() === `${pr.owner}/${pr.repo}`.toLowerCase()
  if (ours && linkRefProblem('pr', String(pr.number)) === null) {
    return { kind: 'pr', ref: String(pr.number) }
  }
  return { kind: 'url', ref: typed }
}

const say = (key: string, named: Record<string, string> = {}): void => {
  useUiStore().pushToast({
    kind: 'warning',
    title: i18n.global.t(`diagramPane.links.${key}`, named)
  })
}

function showPr(folder: string, number: number): void {
  const sessions = useSessionsStore()
  const known = sessions.findFolderByPath(folder)
  const label = known
    ? displayAlias(known, sessions.aliasFromBranchPaths.has(known.path))
    : (folder.split('/').filter(Boolean).pop() ?? folder)
  usePrStackStore().focusPr(number, folder)
  useUiStore().openPrStack(folder, label)
}

async function openPage(folder: string, url: string): Promise<void> {
  const opened = await window.api.browserOpen({ folder, url })
  if (!opened.ok) {
    useUiStore().pushToast({ kind: 'danger', title: i18n.global.t('browserPane.openFailed') })
    return
  }
  useHelpersStore().addBrowserHelper(folder, {
    paneId: opened.paneId,
    name: '',
    url,
    openedBy: 'operator',
    partition: 'operator',
    ownerSessionId: null
  })
}

/** Open what `link` leads to, or say why it cannot be. */
export async function openBoardLink(link: LinkRef, board: LinkBoard): Promise<void> {
  const { kind, ref } = link
  let found
  try {
    found = (await window.api.canvasLinks(board.path, [{ kind, ref }], board.folder)).links[0]
  } catch {
    return say('cantOpen')
  }
  switch (found?.status) {
    case 'ok':
      break
    case 'archived':
      return say('noCard', { id: ref })
    case 'missing':
      return kind === 'card'
        ? say('noCard', { id: ref })
        : say('gone', { name: ref.split(/[/\\]/).filter(Boolean).at(-1) ?? ref })
    case 'outside':
      return say('outside')
    case 'no-repo':
      return say('noRepo')
    default:
      return say('cantOpen')
  }
  const { folder } = board
  if (kind === 'card' && found.elsewhere) {
    say('otherProject')
  } else if (kind === 'card' && found.slug) {
    // The main process has just read this card: the board may be a moment behind.
    useRoadmapStore().openCard(folder, found.slug, ref, { justFound: true })
  } else if (kind === 'pr' && found.url) {
    // The stack's own card, when it holds the request as open; nothing is looked up for it.
    const ofStack = !found.elsewhere && usePrStackStore().holdsOpenPr(folder, Number(ref))
    if (ofStack) showPr(folder, Number(ref))
    else await window.api.shellOpenExternal(found.url)
  } else if (kind === 'file' && found.path) {
    const helpers = useHelpersStore()
    if (hasCanvasSuffix(found.path)) helpers.addCanvasHelper(folder, found.path, folder)
    else helpers.addMarkdownHelper(folder, found.path, folder)
  } else if (kind === 'url' && found.url) {
    await openPage(folder, found.url)
  } else {
    say('cantOpen')
  }
}
