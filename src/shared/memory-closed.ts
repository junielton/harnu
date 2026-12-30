/**
 * Why a project memory is closed, and the one sentence it answers with. The memory stays inside
 * its project; a tracked link is not followed. No imports, so the main process and the renderer
 * share it: what a screen shows travels as these fields, never read back out of the sentence.
 */

/**
 * A link the memory is not followed through. `tracked`: git tracks it. `unknown`: it could not be
 * looked at, git or a folder giving no answer. A reader or writer tells the two apart.
 */
export interface NotFollowed {
  /** From the project's top folder. It holds no control character. */
  link: string
  why: 'tracked' | 'unknown'
  /** The path `git rm --cached --` takes in the project's repository: only a plain one is given. */
  untrack?: string
  /** The repository that holds the link, when it is not the project's own. */
  folder?: string
}

export function memoryClosedMessage({ link, why, untrack, folder }: NotFollowed): string {
  if (why === 'unknown') {
    return (
      `MEMORY_LINK_UNKNOWN: could not check "${link}", so this project's memory was not read ` +
      'or written. Try again.'
    )
  }
  const what =
    `MEMORY_LINK_TRACKED: "${link}" is a link git tracks${folder ? ` in ${folder}` : ''}, so ` +
    "this project's memory is not read or written: the memory stays inside its project. "
  if (folder) {
    return `${what}Replace it with a real file or folder there, or stop tracking it in that repository.`
  }
  const stop = untrack
    ? `stop tracking it: git rm --cached -- ${untrack}`
    : 'stop tracking it in the repository that holds it.'
  return `${what}Replace the link with a real file or folder, or ${stop}`
}
