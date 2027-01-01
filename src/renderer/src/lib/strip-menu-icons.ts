import {
  CheckSquare,
  Code2,
  ExternalLink,
  File,
  FolderTree,
  GitPullRequest,
  Globe,
  KanbanSquare,
  Library,
  MessageSquare,
  NotebookPen,
  NotebookText,
  Terminal,
  type LucideIcon
} from '@lucide/vue'
import type { StripMenuItemId } from './strip-menus'

/**
 * The glyph of each row of a strip's `+` and dots menus (tabs shell S-10, design.md §6 "Tab strip menus"), shared by
 * every tab strip and the window strip above the Folder View, so the two draw the same menus.
 */
export const STRIP_MENU_ICONS: Record<StripMenuItemId, LucideIcon> = {
  'new-session': MessageSquare,
  terminal: Terminal,
  browser: Globe,
  file: File,
  roadmap: KanbanSquare,
  'project-memory': NotebookText,
  'pr-stack': GitPullRequest,
  review: CheckSquare,
  walks: Library,
  explorer: FolderTree,
  'today-note': NotebookPen,
  'open-in-editor': Code2,
  'github-pulls': ExternalLink
}
