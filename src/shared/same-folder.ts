/**
 * Whether two folder paths name the same folder, the way the platform's filesystem reads them
 * (T545 D8, plan D-10). On Windows the default filesystem ignores case and takes either slash, so a
 * Copilot session started in `c:/work/x` belongs to Harnu's folder `C:\work\x`. On macOS and Linux
 * the compare stays exact, as it was before. Pure string work, no `node:path`, so the renderer can
 * share it.
 */

/** The form two paths are compared in: on win32 backslashes, no trailing separator except a drive root, case-folded. */
export function folderKey(p: string, platform: string): string {
  if (platform !== 'win32') return p
  let s = p.replace(/\//g, '\\')
  while (s.length > 3 && s.endsWith('\\')) s = s.slice(0, -1)
  return s.toLowerCase()
}

export function sameFolder(a: string, b: string, platform: string): boolean {
  return folderKey(a, platform) === folderKey(b, platform)
}
