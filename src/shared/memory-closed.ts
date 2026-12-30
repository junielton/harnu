/**
 * The one sentence a closed project memory answers with, and its way back to the parts a screen
 * translates. The memory stays inside its project; a tracked link is not followed. No imports, so
 * the main process and the renderer share it.
 */

/**
 * A link the memory is not followed through. `tracked`: git tracks it. `unknown`: git could not be
 * asked, being missing, broken or too slow. A reader or writer tells the two apart.
 */
export interface NotFollowed {
  /** From the project's top folder. */
  link: string
  why: 'tracked' | 'unknown'
}

export function memoryClosedMessage({ link, why }: NotFollowed): string {
  return why === 'tracked'
    ? `MEMORY_LINK_TRACKED: "${link}" is a link git tracks, so this project's memory is not read ` +
        'or written: the memory stays inside its project. Replace the link with a real file or ' +
        `folder, or stop tracking it (git rm --cached "${link}").`
    : `MEMORY_LINK_UNKNOWN: could not check the link "${link}" (git gave no answer), so this ` +
        "project's memory was not read or written. Try again."
}

/** What an error that crossed a process boundary says was closed, or null for any other text. */
export function parseMemoryClosed(text: string): NotFollowed | null {
  const found = /MEMORY_LINK_(TRACKED|UNKNOWN):[^"]*"([^"]+)"/.exec(text)
  if (!found) return null
  return { link: found[2]!, why: found[1] === 'TRACKED' ? 'tracked' : 'unknown' }
}
