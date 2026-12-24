/**
 * Automations P6 S-8 — the permission mode a new session of a folder starts with, for the places
 * that disclose it before a worker starts. It reads the argv Harnu would really launch
 * (`buildClaudeArgs` of the merged boot config) and, when that sets no mode, the
 * `permissions.defaultMode` of the settings files Claude Code would read. A file that could set it
 * and cannot be read makes the answer `unknown`: a disclosure never understates.
 *
 * Electron-free.
 */
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildClaudeArgs, type ClaudeBootConfig } from './claude-args'
import { claudeSettingsPath } from './claude-settings'

export type StartupMode =
  { kind: 'mode'; mode: string } | { kind: 'own-default' } | { kind: 'unknown' }

export interface SettingsFiles {
  user: string
  managed: string
}

const MANAGED: Partial<Record<NodeJS.Platform, string>> = {
  darwin: '/Library/Application Support/ClaudeCode/managed-settings.json',
  win32: 'C:\\Program Files\\ClaudeCode\\managed-settings.json'
}

function defaultFiles(): SettingsFiles {
  const dir = process.env.CLAUDE_CONFIG_DIR
  return {
    user: dir ? join(dir, 'settings.json') : claudeSettingsPath(),
    managed: MANAGED[process.platform] ?? '/etc/claude-code/managed-settings.json'
  }
}

/** Every value of `flag` in the option part of an argv. */
function valuesOf(args: readonly string[], flag: string): string[] {
  return args.flatMap((arg, i) => {
    if (arg === flag) return args[i + 1] === undefined ? [] : [args[i + 1]!]
    return arg.startsWith(`${flag}=`) ? [arg.slice(flag.length + 1)] : []
  })
}

/** `permissions.defaultMode` of one settings text; `''` when it sets none, `null` if unreadable. */
function modeIn(text: string): string | null {
  if (!text.trim()) return ''
  try {
    const mode = (JSON.parse(text) as { permissions?: { defaultMode?: unknown } })?.permissions
      ?.defaultMode
    return typeof mode === 'string' ? mode : ''
  } catch {
    return null
  }
}

/** The same of a file; a missing one sets none unless it was asked for by name. */
async function modeOfFile(file: string, asked = false): Promise<string | null> {
  try {
    return modeIn(await readFile(file, 'utf8'))
  } catch (err) {
    return !asked && (err as NodeJS.ErrnoException).code === 'ENOENT' ? '' : null
  }
}

export async function startupModeOf(
  config: ClaudeBootConfig,
  folder: string,
  files: SettingsFiles = defaultFiles()
): Promise<StartupMode> {
  const argv = buildClaudeArgs([], { ...config, prePrompt: undefined })
  if (argv.includes('--dangerously-skip-permissions')) {
    return { kind: 'mode', mode: 'bypassPermissions' }
  }
  const flag = valuesOf(argv, '--permission-mode').at(-1)
  if (flag) return { kind: 'mode', mode: flag }

  const sources = valuesOf(argv, '--setting-sources').at(-1)
  const reads = (source: string): boolean =>
    sources === undefined || sources.split(',').some((s) => s.trim() === source)
  const named = valuesOf(argv, '--settings').at(-1)?.trim()
  // Highest precedence first; the first one that sets a mode, or cannot be read, decides.
  const layers: Array<() => Promise<string | null>> = [
    () => modeOfFile(files.managed),
    ...(named
      ? [
          async () =>
            named.startsWith('{') ? modeIn(named) : modeOfFile(resolve(folder, named), true)
        ]
      : []),
    ...(reads('local') ? [() => modeOfFile(join(folder, '.claude', 'settings.local.json'))] : []),
    ...(reads('project') ? [() => modeOfFile(join(folder, '.claude', 'settings.json'))] : []),
    ...(reads('user') ? [() => modeOfFile(files.user)] : [])
  ]
  for (const layer of layers) {
    const mode = await layer()
    if (mode === null) return { kind: 'unknown' }
    if (mode) return { kind: 'mode', mode }
  }
  return { kind: 'own-default' }
}
