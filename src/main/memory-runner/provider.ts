/**
 * Memory U3 S-4 — whether a session of a repository would reach another provider, or use another
 * account, than the closed call. The call loads no settings file and no Startup option
 * (`policy.ts`), so where one of them names either, the call would send transcripts somewhere the
 * operator did not: it must not run. A variable in Harnu's own environment is used by the call, and
 * is no reason. Neither are managed settings: an organization's settings apply to every session,
 * the closed call's too (code.claude.com/docs/en/settings, "Settings precedence").
 *
 * Presence only: no value is kept, logged or shown.
 */

import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FolderEntry } from '../folder-model'
import { repoFolders } from './idle'
import { checkoutLabel, claudeBootResolver, readUserProjects } from './seam'

/**
 * The variables that, in the `env` of a settings file, choose another endpoint, provider or
 * credential. From the CLI's documentation (code.claude.com/docs/en: env-vars, authentication),
 * read 2026-12-23.
 */
export const PROVIDER_ENV_NAMES: readonly string[] = [
  // Where the requests go.
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_BEDROCK_MANTLE_BASE_URL',
  'ANTHROPIC_VERTEX_BASE_URL',
  'ANTHROPIC_FOUNDRY_BASE_URL',
  'ANTHROPIC_FOUNDRY_RESOURCE',
  'ANTHROPIC_AWS_BASE_URL',
  'ANTHROPIC_GOOGLE_CLOUD_BASE_URL',
  // Another provider.
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  // Another account or credential.
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_AWS_API_KEY',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'ANTHROPIC_PROFILE',
  'ANTHROPIC_CONFIG_DIR',
  'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_CLIENT_CERT'
]

/** The settings keys that do the same (settings-reference, read 2026-12-23). */
export const PROVIDER_SETTINGS_KEYS: readonly string[] = [
  'apiKeyHelper',
  'customHeadersHelper',
  'awsAuthRefresh',
  'awsCredentialExport',
  'gcpAuthRefresh',
  'forceLoginGatewayUrl'
]

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Whether these settings name one of them. What is not settings at all counts: it says nothing. */
function namesOne(text: string): boolean {
  let settings: unknown
  try {
    settings = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return true
  }
  if (!isObject(settings)) return true
  const env = settings.env ?? {}
  if (!isObject(env)) return true
  return (
    PROVIDER_ENV_NAMES.some((name) => Object.hasOwn(env, name)) ||
    PROVIDER_SETTINGS_KEYS.some((key) => Object.hasOwn(settings, key))
  )
}

/** A file that is not there says nothing; one that is there and cannot be read counts. */
async function fileNamesOne(file: string): Promise<boolean> {
  try {
    return namesOne(await fs.readFile(file, 'utf8'))
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code !== 'ENOENT' && code !== 'ENOTDIR'
  }
}

/** The values of every `--settings` of an argv, in either form. */
function settingsArgs(args: readonly string[]): string[] {
  return args.flatMap((arg, i) => {
    if (arg === '--settings') return args[i + 1] ? [args[i + 1]] : []
    return arg.startsWith('--settings=') ? [arg.slice('--settings='.length)] : []
  })
}

type ReadSettings = (file: string) => Promise<boolean>
type Startup = Awaited<ReturnType<typeof claudeBootResolver>>

/** Whether a session started in `folder` would get one, from its Startup options or its files. */
async function folderNamesOne(
  folder: string,
  startup: Startup,
  read: ReadSettings
): Promise<boolean> {
  const { args, env } = startup(folder)
  if (Object.keys(env).length > 0) return true
  for (const value of settingsArgs(args)) {
    const inline = value.trimStart().startsWith('{')
    if (inline ? namesOne(value) : await read(path.resolve(folder, value))) return true
  }
  for (const name of ['settings.json', 'settings.local.json']) {
    if (await read(path.join(folder, '.claude', name))) return true
  }
  return false
}

/** The name the sidebar row of `at` shows: the operator's own for it counts. */
async function nameOf(at: string, listed: readonly FolderEntry[]): Promise<string> {
  const folder = listed.find((f) => f.path === at)
  const saved = (await readUserProjects()).projects.find((p) => p.path === at)
  const alias = saved?.alias || folder?.alias || path.basename(at)
  return checkoutLabel({ gitBranch: folder?.gitBranch, alias })
}

/** Where one was found: `folder` names it, when it is not the folder the switch is on. */
export interface OtherProvider {
  folder?: string
}

/**
 * Whether a session of the repository would use an endpoint, provider or credential the closed call
 * does not: the user's settings, then the folder the switch is on, then the main checkout and every
 * worktree the fleet model lists. Each file is read once, however many folders share it.
 */
export async function usesAnotherProvider(
  folder: string,
  checkout: string
): Promise<OtherProvider | null> {
  const startup = await claudeBootResolver()
  const files = new Map<string, Promise<boolean>>()
  const read: ReadSettings = (file) => {
    const known = files.get(file) ?? fileNamesOne(file)
    files.set(file, known)
    return known
  }
  const user = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  if (await read(path.join(user, 'settings.json'))) return {}
  if (await folderNamesOne(folder, startup, read)) return {}
  const listed = await repoFolders(checkout)
  for (const at of new Set([checkout, ...listed.map((f) => f.path)])) {
    if (at === folder) continue
    if (await folderNamesOne(at, startup, read)) return { folder: await nameOf(at, listed) }
  }
  return null
}
