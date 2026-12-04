import { reactive } from 'vue'

/**
 * Each folder's "Pull requests on GitHub" page (the `origin` remote as its github.com `/pulls` URL, resolved in main),
 * kept once read: the folder menu always draws its row and enables it only for a folder with a GitHub origin (tabs shell
 * S-10, the Topbar's button moved there), so a folder read before opens the menu with its row already enabled. `null` = no GitHub
 * origin; absent = not read yet.
 */
const urls = reactive(new Map<string, string | null>())
const inFlight = new Map<string, Promise<string | null>>()

/** The folder's pulls page as last read: a URL, `null` (no GitHub origin), or `undefined` (not read yet). */
export function githubPullsUrlOf(folder: string): string | null | undefined {
  return urls.get(folder)
}

/** Read (or read again) the folder's pulls page. Never throws: a failed read is `null`. */
export function probeGithubPulls(folder: string): Promise<string | null> {
  const pending = inFlight.get(folder)
  if (pending) return pending
  const read = (async (): Promise<string | null> => {
    let url: string | null = null
    try {
      url = (await window.api.githubPullsUrl(folder)) ?? null
    } catch {
      url = null
    }
    urls.set(folder, url)
    inFlight.delete(folder)
    return url
  })()
  inFlight.set(folder, read)
  return read
}
