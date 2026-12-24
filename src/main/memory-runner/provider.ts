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

/** Why settings hold a repository: they name one of them, or nobody can say what they name. */
type Found = 'provider' | 'unreadable'

/** What these settings hold the repository for, if anything. Blank text is no settings. */
function namesOne(text: string): Found | null {
  const written = text.replace(/^\uFEFF/, '')
  if (written.trim() === '') return null
  let settings: unknown
  try {
    settings = JSON.parse(written)
  } catch {
    return 'unreadable'
  }
  if (!isObject(settings)) return 'unreadable'
  const env = settings.env ?? {}
  if (!isObject(env)) return 'unreadable'
  const named =
    PROVIDER_ENV_NAMES.some((name) => Object.hasOwn(env, name)) ||
    PROVIDER_SETTINGS_KEYS.some((key) => Object.hasOwn(settings, key))
  return named ? 'provider' : null
}

/** A file that is not there says nothing; one that is there and cannot be read counts. */
async function fileNamesOne(file: string): Promise<Found | null> {
  try {
    return namesOne(await fs.readFile(file, 'utf8'))
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : 'unreadable'
  }
}

/** The values of every `--settings` of an argv, in either form. */
function settingsArgs(args: readonly string[]): string[] {
  return args.flatMap((arg, i) => {
    if (arg === '--settings') return args[i + 1] ? [args[i + 1]] : []
    return arg.startsWith('--settings=') ? [arg.slice('--settings='.length)] : []
  })
}

type ReadSettings = (file: string) => Promise<Found | null>
type Startup = Awaited<ReturnType<typeof claudeBootResolver>>

/** What holds a session started in `folder`: its Startup options, or its settings files. */
async function folderNamesOne(
  folder: string,
  startup: Startup,
  read: ReadSettings
): Promise<Found | null> {
  const { args, env } = startup(folder)
  if (Object.keys(env).length > 0) return 'provider'
  for (const value of settingsArgs(args)) {
    const inline = value.trimStart().startsWith('{')
    const found = inline ? namesOne(value) : await read(path.resolve(folder, value))
    if (found) return found
  }
  for (const name of ['settings.json', 'settings.local.json']) {
    const found = await read(path.join(folder, '.claude', name))
    if (found) return found
  }
  return null
}

/** The name the sidebar row of `at` shows: the operator's own for it counts. */
export async function nameOf(at: string, listed: readonly FolderEntry[]): Promise<string> {
  const folder = listed.find((f) => f.path === at)
  const saved = (await readUserProjects()).projects.find((p) => p.path === at)
  const alias = saved?.alias || folder?.alias || path.basename(at)
  return checkoutLabel({ gitBranch: folder?.gitBranch, alias })
}

/** Where one was found: `folder` names it, when it is not the folder the switch is on. */
export interface OtherProvider {
  folder?: string
  /** Its settings could not be read: whether it names one is not known. */
  unreadable?: true
}

const heldBy = (found: Found, folder?: string): OtherProvider => ({
  ...(folder ? { folder } : {}),
  ...(found === 'unreadable' ? { unreadable: true as const } : {})
})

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
  const files = new Map<string, Promise<Found | null>>()
  const read: ReadSettings = (file) => {
    const known = files.get(file) ?? fileNamesOne(file)
    files.set(file, known)
    return known
  }
  const user = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  const own =
    (await read(path.join(user, 'settings.json'))) ?? (await folderNamesOne(folder, startup, read))
  if (own) return heldBy(own)
  const listed = await repoFolders(checkout)
  for (const at of new Set([checkout, ...listed.map((f) => f.path)])) {
    if (at === folder) continue
    const found = await folderNamesOne(at, startup, read)
    if (found) return heldBy(found, await nameOf(at, listed))
  }
  return null
}
