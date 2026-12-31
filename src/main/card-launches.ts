/**
 * T545 F7: the cards whose session is starting now. A card on another client is bound to its session only
 * once that client took the launch, so until then nothing on the card says that it is taken. Whoever
 * starts one (the board, the drain) holds it first, and a second dispatch is refused. A Claude card is
 * bound at once and is never held.
 *
 * In memory only, so a restart leaves no card held. A window that goes takes its holds with it.
 */
import { randomUUID } from 'node:crypto'

interface Hold {
  id: string
  /** The window the board that holds it runs in; none for the drain. */
  windowId?: number
}

/** By card file: every worktree of a repo shares its board, so the file is the card. */
const holds = new Map<string, Hold>()

export function isCardHeld(file: string): boolean {
  return holds.has(file)
}

/** The id that lets the card go again, or null when somebody holds it. */
export function holdCardFile(file: string, windowId?: number): string | null {
  if (holds.has(file)) return null
  const id = randomUUID()
  holds.set(file, { id, ...(windowId === undefined ? {} : { windowId }) })
  return id
}

/** Lets go of that hold alone: a late answer never takes a newer one. */
export function letGoOfCard(id: string): void {
  for (const [file, h] of holds) if (h.id === id) holds.delete(file)
}

export function letGoOfWindowCards(windowId: number): void {
  for (const [file, h] of holds) if (h.windowId === windowId) holds.delete(file)
}

/** The refusal of a second dispatch, for an agent and the drain's notice. */
export const cardStartingRefusal = (slug: string): string =>
  `CARD_STARTING: card "${slug}" is starting a session now`
