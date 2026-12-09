import type { Folder } from '../stores/sessions'
import type { RailState, TreeFolder } from './sidebar-tree'

/**
 * The Worktrees group of the sidebar tree (Settings → Sidebar → Group worktrees under main, design.md §6
 * "Worktrees group"): under `main`, one disclosure row folds every other checkout, the idle worktrees row and the
 * Shelved section. Pure helpers, so the tree, the keyboard cursor and the tests read one answer.
 */

export interface WorktreeGroupSplit {
  /** The main checkouts: they stay above the group row, drawn as ever. */
  main: Folder[]
  /** Every other checkout the tree lists (the ones with session rows). */
  rest: Folder[]
  /** The worktrees with no rows, drawn as the idle worktrees row. */
  idle: Folder[]
  /** How many worktrees Harnu shelved for this repo. */
  shelved: number
  /** What the row counts: the other checkouts, the idle worktrees and the shelved ones. */
  count: number
}

/**
 * Which rows of a repo go inside the group, or null when there is nothing to group: not a git folder, no main
 * checkout to stay above the group, or no other worktree at all.
 */
export function splitWorktreeGroup(tree: TreeFolder): WorktreeGroupSplit | null {
  if (!tree.git) return null
  const main = tree.checkouts.filter((folder) => folder.isMainWorktree)
  if (!main.length) return null
  const rest = tree.checkouts.filter((folder) => !folder.isMainWorktree)
  const shelved = tree.group?.shelved?.length ?? 0
  const count = rest.length + tree.idle.length + shelved
  return count > 0 ? { main, rest, idle: tree.idle, shelved, count } : null
}

/** The keyboard cursor id of a repo's group row (`group` kind), beside the idle row's `idle:<key>`. */
export const worktreeGroupCursorId = (key: string): string => `worktrees:${key}`

/** Bits of a checkout's state mask: which states at least one of its sessions is in. */
export const STATE_WORKING = 1
export const STATE_FAILED = 2
export const STATE_NEEDS_INPUT = 4

/**
 * The rail of the group row: the worst state among the given checkouts' masks. Failed first, then needs input, then
 * working; none when every session is idle.
 */
export function groupRailState(masks: readonly number[]): RailState | undefined {
  const all = masks.reduce((acc, mask) => acc | mask, 0)
  if (all & STATE_FAILED) return 'failed'
  if (all & STATE_NEEDS_INPUT) return 'needs-input'
  if (all & STATE_WORKING) return 'working'
  return undefined
}
