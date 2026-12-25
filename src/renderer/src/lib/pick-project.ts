import { useSessionsStore } from '../stores/sessions'

/**
 * "Choose another folder…" of a form that takes a project: the native picker, then the sidebar pin. The path, or
 * undefined when the operator picked none.
 */
export async function pickProject(): Promise<string | undefined> {
  const { path } = await window.api.dialogOpenDirectory()
  if (!path) return undefined
  const alias =
    path
      .replace(/[/\\]+$/, '')
      .split(/[/\\]/)
      .pop() ?? path
  try {
    await window.api.userProjectsAdd({
      path,
      alias,
      addedAt: new Date().toISOString(),
      worktrees: []
    })
    await useSessionsStore().reloadModel()
  } catch {
    // Best effort: the form still gets the folder if the sidebar pin failed.
  }
  return path
}
