/**
 * Memory U3 S-4 — whether a session of a repository would reach another provider, or use another
 * account, than the closed call. The call loads no settings file and no Startup option
 * (`policy.ts`), so where one of them names either, the call would send transcripts somewhere the
 * operator did not: it must not run. A variable in Harnu's own environment is used by the call, and
 * is no reason.
 *
 * Presence only: no value is kept, logged or shown.
 */

import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveClaudeBootArgs } from './seam'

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

/** What a session started in `folder` would get from its Startup options. */
async function startupNamesOne(folder: string): Promise<boolean> {
  const { args, env } = await resolveClaudeBootArgs(folder, [])
  if (Object.keys(env).length > 0) return true
  for (const value of settingsArgs(args)) {
    const inline = value.trimStart().startsWith('{')
    if (inline ? namesOne(value) : await fileNamesOne(path.resolve(folder, value))) return true
  }
  return false
}

/** The user's, then those of each folder a session would start in. */
function settingsFiles(folders: readonly string[]): string[] {
  const user = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  return [
    path.join(user, 'settings.json'),
    ...folders.flatMap((folder) =>
      ['settings.json', 'settings.local.json'].map((name) => path.join(folder, '.claude', name))
    )
  ]
}

/**
 * Whether a session of the repository, started in its main checkout or in the folder the switch is
 * on, would use an endpoint, provider or credential the closed call does not.
 */
export async function usesAnotherProvider(folder: string, checkout: string): Promise<boolean> {
  const folders = [...new Set([checkout, folder])]
  for (const at of folders) if (await startupNamesOne(at)) return true
  for (const file of settingsFiles(folders)) if (await fileNamesOne(file)) return true
  return false
}
