/** The glyph of each kind of link in the popover; a box's chips draw the same four. */
import type { Component } from 'vue'
import { FileText, GitPullRequest, Globe, SquareKanban } from '@lucide/vue'
import type { LinkKind } from '../../../../shared/canvas-box-extras'

export const LINK_ICONS: Record<LinkKind, Component> = {
  card: SquareKanban,
  pr: GitPullRequest,
  file: FileText,
  url: Globe
}
