import type { Toast } from '../stores/ui'

/**
 * The toast of a create that succeeded but left something undone, shown by every screen that cuts a
 * worktree. It stays until dismissed: a warning can mean the worktree lacks a protection.
 */
export function worktreeWarningsToast(title: string, warnings: string[]): Omit<Toast, 'id'> {
  return { kind: 'warning', title, description: warnings.join('\n'), timeoutMs: 0 }
}
