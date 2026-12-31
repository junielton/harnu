// What a confirm has to say of the bots in a worktree, and when one no longer covers what is there. Pure
// and free of node, because the dialog (renderer) and `gc:clean` (main) make the same comparison.

/** One bot as a confirm holds it: which one, and whether its own files are in the folder. */
export interface BotRef {
  id: string
  notes: boolean
}

export interface BotFactsSeen {
  bots?: readonly BotRef[]
  /** The list of bots could not be read. */
  botsUnread?: boolean
}

/**
 * Whether `now` holds anything `seen` did not name: another bot (names are not unique, so by id), the
 * notes of one that only had a routine there, or a list that no longer reads. Less than was named is
 * no surprise.
 */
export function botsBeyond(now: BotFactsSeen, seen: BotFactsSeen): boolean {
  if (now.botsUnread === true && seen.botsUnread !== true) return true
  return (now.bots ?? []).some(
    (b) => !(seen.bots ?? []).some((s) => s.id === b.id && (s.notes || !b.notes))
  )
}
