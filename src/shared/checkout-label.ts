/** The name of a checkout's sidebar row: its branch, or the folder's alias. */
export function checkoutLabel(folder: { gitBranch?: string; alias: string }): string {
  return folder.gitBranch || folder.alias
}
