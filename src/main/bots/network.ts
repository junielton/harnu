/**
 * What the commands of a bot may reach on this computer (ADR-0030, contracts §3): never this computer itself,
 * and of its sockets only the operator's SSH agent. `gate-core.ts` is pure and turns this into settings, so the
 * looking is here, and it is done again at every start, resume, fork and child.
 *
 * Nothing here stops a session: what cannot be looked up leaves the agent closed.
 */

import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { managedSettingsPaths } from '../companion/external-install-core'
import { openPlain } from '../plain-file'
import { nearestReal } from './files'
import type { NetworkFacts } from './gate-core'

const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code

/**
 * Every address of this computer, as the sandbox compares it: IPv6 in brackets, with no zone. macOS also takes
 * a link-local address with the number of its interface inside, `fe80:1::1` for `fe80::1%lo0`, and the
 * sandbox reads that as another address (measured, 2.1.358), so both are named. One whose second form is not
 * known is named in the first, and `allAddresses` is false, as it is when there are none or they cannot be told.
 */
export function ownAddresses(
  interfaces = os.networkInterfaces
): Pick<NetworkFacts, 'ownAddresses' | 'allAddresses'> {
  try {
    let allAddresses = true
    const found = Object.values(interfaces()).flatMap((list) => list ?? [])
    const named = found.flatMap((a) => {
      if (a.family === 'IPv4') return [a.address]
      const address = a.address.replace(/%.*$/, '').toLowerCase()
      if (!/^fe[89ab]/.test(address)) return [`[${address}]`]
      if (address.startsWith('fe80::') && a.scopeid)
        return [`[${address}]`, `[fe80:${a.scopeid.toString(16)}::${address.slice(6)}]`]
      allAddresses = false
      return [`[${address}]`]
    })
    return { ownAddresses: [...new Set(named)], allAddresses: allAddresses && named.length > 0 }
  } catch (e) {
    console.warn('[bots] the addresses of this computer could not be read', errorCode(e) ?? e)
    return { ownAddresses: [], allAddresses: false }
  }
}

/** A proxy, by the name of its variable or of its setting, anywhere in the text of a settings file. */
const NAMES_PROXY = /(?:https?|all)_proxy|proxyport|parentproxy|policyhelper/i
const PROXY_VARIABLE = /^(?:https?|all)_proxy$/i
const variablesName = (env: unknown): boolean =>
  typeof env === 'object' &&
  env !== null &&
  Object.entries(env).some(([k, v]) => PROXY_VARIABLE.test(k) && Boolean(v))

/** Whether `test` holds for the file. One that is there and cannot be read may say anything. */
async function says(file: string, test: (text: string) => boolean): Promise<boolean> {
  try {
    const handle = await openPlain(file)
    if (!handle) return true
    try {
      // A property list of macOS may be binary, with a zero before every letter.
      return test((await handle.readFile('utf8')).replaceAll('\0', ''))
    } finally {
      await handle.close()
    }
  } catch (e) {
    return !['ENOENT', 'ENOTDIR'].includes(errorCode(e) ?? '')
  }
}

/**
 * Whether the session's traffic goes through another proxy. That one looks names up by itself, so a name that
 * leads back to this computer passes the sandbox (measured, 2.1.358). Claude Code takes one from its
 * environment, from `env` in its own `.claude.json`, which it reads whatever `--setting-sources` says, and
 * from the settings of an administrator.
 */
export async function proxyNamed(
  env: NodeJS.ProcessEnv,
  configDir?: string,
  managed: readonly string[] = managedPlaces()
): Promise<boolean> {
  if (variablesName(env)) return true
  const claude = configDir ?? path.join(os.homedir(), '.claude')
  const own = [
    path.join(configDir ?? os.homedir(), '.claude.json'),
    path.join(claude, '.config.json')
  ]
  const inOwn = (text: string): boolean =>
    variablesName((JSON.parse(text) as { env?: unknown }).env)
  for (const file of own) if (await says(file, inOwn)) return true

  for (const place of [...managed, path.join(claude, 'remote-settings.json')]) {
    const files = await fs.readdir(place).catch((e) => {
      return errorCode(e) === 'EACCES' || errorCode(e) === 'EPERM' ? null : ['']
    })
    if (files === null) return true
    for (const f of files) {
      if (await says(path.join(place, f), (text) => NAMES_PROXY.test(text))) return true
    }
  }
  return false
}

function managedPlaces(): string[] {
  const plist = 'com.anthropic.claudecode.plist'
  const preferences = '/Library/Managed Preferences'
  return [
    ...managedSettingsPaths(process.platform),
    ...(process.platform === 'darwin'
      ? [path.join(preferences, plist), path.join(preferences, os.userInfo().username, plist)]
      : [])
  ]
}

const LINKS_LIMIT = 40
const within = (root: string, p: string): boolean =>
  p === root || p.startsWith(root === path.sep ? root : root + path.sep)
/** On macOS upper and lower case are one name, and the disk has a second name for every path. */
const fold = (p: string): string =>
  p
    .normalize('NFC')
    .toLowerCase()
    .replace(/^\/system\/volumes\/data(?=\/)/, '')

/** Whether `at` lies in one of `roots`, or is one. */
export const inOneOf = (roots: readonly string[], at: string): boolean =>
  roots.some((root) => within(fold(root), fold(at)))

/**
 * Where `named` leads, one link at a time, or null when `refused` says so of a step on the way. `..` goes up from
 * where the links before it lead, as the system does it, and not by the name. `look` says what is there: `lstat`.
 */
export async function leadsTo(
  named: string,
  refused: (at: string, isLink: boolean) => boolean,
  look: (at: string) => Promise<{ isSymbolicLink: () => boolean }> = fs.lstat
): Promise<string | null> {
  const parts = (p: string): string[] => p.split(path.sep).filter((n) => n !== '' && n !== '.')
  let left = parts(named)
  let at: string = path.sep
  for (let links = 0; left.length > 0;) {
    const [name] = left
    left = left.slice(1)
    if (name === '..') {
      at = path.dirname(at)
      continue
    }
    const next = path.join(at, name)
    const isLink = (await look(next)).isSymbolicLink()
    if (refused(next, isLink)) return null
    if (!isLink) {
      at = next
      continue
    }
    if (++links > LINKS_LIMIT) return null
    const target = await fs.readlink(next)
    left = [...parts(target), ...left]
    if (path.isAbsolute(target)) at = path.sep
  }
  return at
}

/**
 * Where an SSH agent loads a library from when it is asked to add a key of a token (OpenSSH's own default). The
 * agent is outside the sandbox, so a bot that can put a file there would run it there (measured, with an agent
 * that allows every place).
 */
const mayAddLibrary = (root: string): boolean =>
  ['/usr/lib', '/usr/local/lib'].some(
    (lib) => fold(root).startsWith(lib) || within(fold(root), lib)
  )

/**
 * The real path of the socket of the operator's SSH agent, or null to leave it closed. Only macOS can open one
 * socket: on Linux the sandbox opens all or none. It must be a socket of this user, and lie where no bot can
 * write. A link is followed, because password managers and macOS itself use them, and what it leads to is
 * opened, never the link.
 */
export async function sshAgentSocket(
  env: NodeJS.ProcessEnv,
  mayWrite: readonly string[],
  platform: NodeJS.Platform = process.platform
): Promise<string | null> {
  const named = env.SSH_AUTH_SOCK
  if (platform !== 'darwin' || !named || !path.isAbsolute(named)) return null
  if (mayWrite.some(mayAddLibrary)) return null
  try {
    // A bot could put a link there that leads to another socket, Docker's for one, and have it opened at its next start.
    const at = await leadsTo(named, (step) => inOneOf([...mayWrite, ...SANDBOX_TEMP], step))
    // The setting is a path, but nothing in it may ever be read as a pattern.
    if (at === null || /[*?[\]{}]/.test(at)) return null
    const s = await fs.lstat(at)
    return s.isSocket() && s.uid === process.getuid?.() ? at : null
  } catch (e) {
    console.warn('[bots] the SSH agent stays closed', errorCode(e) ?? e)
    return null
  }
}

/** Where the sandbox lets every command write, and Claude Code keeps what it needs to run one (measured on macOS, 2.1.358). */
export const SANDBOX_TEMP = ['/tmp', '/private/tmp'].flatMap((t) => [
  path.join(t, 'claude'),
  path.join(t, `claude-${process.getuid?.() ?? 0}`)
])
/** Every folder that the sandbox opens to the commands of all bots (measured, 2.1.358): these, and npm's logs. */
export async function sandboxPlaces(): Promise<string[]> {
  const tmp = process.env.CLAUDE_CODE_TMPDIR
  return [
    ...SANDBOX_TEMP,
    await nearestReal(path.join(os.homedir(), '.npm', '_logs')),
    ...(tmp ? [path.join(await nearestReal(tmp), `claude-${process.getuid?.() ?? 0}`)] : [])
  ]
}

/** All of it, for one start. `env` is the environment the session really starts with. */
export async function networkFacts(input: {
  env: NodeJS.ProcessEnv
  configDir?: string
  /** Real paths of the folders bots may write in. */
  mayWrite: readonly string[]
}): Promise<NetworkFacts> {
  const { env, configDir, mayWrite } = input
  const [agentSocket, proxy] = await Promise.all([
    sshAgentSocket(env, mayWrite),
    proxyNamed(env, configDir)
  ])
  return { agentSocket, proxy, ...ownAddresses() }
}
