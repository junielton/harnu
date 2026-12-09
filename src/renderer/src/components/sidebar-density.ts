/** Sidebar row geometry for the two density presets (design.md §4). */
export type SidebarDensity = 'comfortable' | 'compact'

export function isSidebarDensity(value: unknown): value is SidebarDensity {
  return value === 'comfortable' || value === 'compact'
}

interface SidebarMetrics {
  folderRowHeight: number
  checkoutRowHeight: number
  sessionRowHeight: number
  terminalRowHeight: number
  childRowHeight: number
  eyebrowHeight: number
  gap: number
  /** `padding-left` of a checkout row (and of the idle-worktree rows, which sit at the same level). */
  checkoutIndent: number
  sessionIndent: number
  childIndent: number
}

/** Settings → Sidebar → Deeper indent: checkouts and their sessions sit this many px further in (design.md §6). */
export const DEEPER_INDENT_STEP = 4

/**
 * `deeperIndent` is the Settings → Sidebar switch. Off (the default) returns today's geometry; on adds
 * {@link DEEPER_INDENT_STEP} to the checkout and session padding. The tree guide and the session bar follow in
 * main.css (`--sidebar-guide-left` and friends), so the density presets keep their own row heights.
 */
export function densityMetrics(density: SidebarDensity, deeperIndent = false): SidebarMetrics {
  const compact = density === 'compact'
  const step = deeperIndent ? DEEPER_INDENT_STEP : 0
  return {
    folderRowHeight: compact ? 26 : 30,
    checkoutRowHeight: compact ? 23 : 26,
    sessionRowHeight: compact ? 23 : 26,
    terminalRowHeight: compact ? 23 : 26,
    childRowHeight: compact ? 22 : 24,
    eyebrowHeight: compact ? 20 : 22,
    gap: 8,
    checkoutIndent: 14 + step,
    sessionIndent: 24 + step,
    childIndent: compact ? 38 : 40
  }
}
