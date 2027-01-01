/**
 * Every open of a path the operator picks goes through here (artifacts S-3, spec "HTML is a page, not code"):
 * Explorer, a path, a link. An `.html` artifact opens rendered, in a live panel of the operator's; anything
 * else, and anything main refuses, opens as the caller opens it today. A tracked `.html` source file is not an
 * artifact, so it shows its text.
 */
import { artifactKindOfFile, isArtifactTarget } from '../../../shared/artifact-rule'
import { useHelpersStore, type AddHelperOpts } from '../stores/helpers'

export function opensAsPage(path: string): boolean {
  return artifactKindOfFile(path) === 'page' && isArtifactTarget({ type: 'file', path })
}

/** `asToday` runs at once for a file that is not a page, so nothing changes for it. */
export async function openFileTab(
  folder: string,
  path: string,
  asToday: () => void,
  opts?: AddHelperOpts
): Promise<void> {
  if (!opensAsPage(path)) return asToday()
  const res = await window.api.browserOpenPage({ folder, path }).catch(() => null)
  if (!res?.ok) return asToday()

  const helpers = useHelpersStore()
  const held = helpers.byWorktree.get(folder)?.panes.some((p) => p.id === res.paneId)
  // A pane the folder already has is only brought forward.
  if (held) return helpers.revealPane(folder, res.paneId)
  helpers.addBrowserHelper(
    folder,
    {
      paneId: res.paneId,
      name: res.pagePath.slice(res.pagePath.lastIndexOf('/') + 1),
      url: res.url,
      openedBy: 'operator',
      partition: 'operator',
      ownerSessionId: null,
      pagePath: res.pagePath,
      ...(res.pageRoot ? { pageRoot: res.pageRoot } : {})
    },
    opts
  )
}
