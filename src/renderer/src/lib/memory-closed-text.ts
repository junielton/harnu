/** The translated sentence a screen shows for a closed memory (design.md, "Closed memory"). */
import type { NotFollowed } from '../../../shared/memory-closed'

export function closedMemoryText(
  t: (key: string, named: Record<string, string>) => string,
  { link, why, untrack, folder }: NotFollowed
): string {
  const tracked = folder ? 'trackedElsewhere' : untrack ? 'trackedCommand' : 'tracked'
  return t(`memoryPane.closed.${why === 'unknown' ? 'unknown' : tracked}`, {
    link,
    folder: folder ?? '',
    command: untrack ? `git rm --cached -- ${untrack}` : ''
  })
}
