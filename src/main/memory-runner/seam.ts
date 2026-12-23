/**
 * Memory U3 — the memory runner's one door to the rest of the app: the only file of
 * `memory-runner/` that imports a value from a project module outside the runner and the memory
 * modules. A type-only import is allowed anywhere.
 *
 * Each value it imports has its type written out here and asserted EXACTLY equal (both
 * directions, unlike assignability, which accepts an added optional parameter), so a change of
 * signature fails `npm run typecheck` in the change that makes it. A change of behaviour behind
 * the same type is not caught.
 */

import { sanitizeSpawnEnv } from '../appimage-env'
import { resolveClaudePath } from '../claude-cli'
import { headlessArgv, headlessFlag, type HeadlessSpec } from '../claude-headless'
import { getTaskState } from '../detect/task-state-hub'
import { getFleetFolders } from '../fleet-model'
import type { FolderEntry } from '../folder-model'
import type { TaskState } from '../hook-state'
import { resolveFolderRouting, type ResolvedRouting } from '../routing-policy'
import { spawnChild, type SpawnChildOptions, type SpawnedChild } from '../spawn-runner'
import { isChainParticipant, isNoiseEntry, type TranscriptEntry } from '../transcript-truth'
import { readFrom, type ReadResult } from '../your-move/transcript'

type Exact<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

type IsNoiseEntry = (entry: TranscriptEntry | null | undefined) => boolean
type IsChainParticipant = (entry: TranscriptEntry | null | undefined) => boolean

type SanitizeSpawnEnv = (
  input: Record<string, string | undefined>,
  opts?: { execPath?: string }
) => Record<string, string>
type HeadlessArgv = (spec: HeadlessSpec) => string[]
type HeadlessFlag = {
  pluginDir: (dir: string) => string[]
  strictMcpConfig: () => string[]
  mcpConfig: (path: string) => string[]
  settingSources: (sources: string) => string[]
  noSessionPersistence: () => string[]
  sessionId: (id: string) => string[]
  outputFormat: (format: 'json') => string[]
  disableSlashCommands: () => string[]
  tools: (names: readonly string[]) => string[]
  allowedTools: (rules: readonly string[]) => string[]
  disallowedTools: (rules: readonly string[]) => string[]
  permissionMode: (mode: 'bypassPermissions') => string[]
  systemPrompt: (text: string) => string[]
  systemPromptFile: (path: string) => string[]
  appendSystemPrompt: (text: string) => string[]
}
type ResolveFolderRouting = (
  folderPath: string,
  kind: string | undefined
) => Promise<ResolvedRouting>

type ReadFrom = (path: string, offset: number | { tail: number }) => Promise<ReadResult>
type GetFleetFolders = () => Promise<FolderEntry[]>
type GetTaskState = (sessionId: string) => TaskState | undefined
type ResolveClaudePath = () => Promise<string | null>
type SpawnChild = (file: string, args: readonly string[], opts?: SpawnChildOptions) => SpawnedChild

export const readFromPinned: Exact<typeof readFrom, ReadFrom> = true
export const getFleetFoldersPinned: Exact<typeof getFleetFolders, GetFleetFolders> = true
export const getTaskStatePinned: Exact<typeof getTaskState, GetTaskState> = true
export const resolveClaudePathPinned: Exact<typeof resolveClaudePath, ResolveClaudePath> = true
export const spawnChildPinned: Exact<typeof spawnChild, SpawnChild> = true
export const sanitizeSpawnEnvPinned: Exact<typeof sanitizeSpawnEnv, SanitizeSpawnEnv> = true
export const headlessArgvPinned: Exact<typeof headlessArgv, HeadlessArgv> = true
export const headlessFlagPinned: Exact<typeof headlessFlag, HeadlessFlag> = true
export const resolveFolderRoutingPinned: Exact<typeof resolveFolderRouting, ResolveFolderRouting> =
  true
export const isNoiseEntryPinned: Exact<typeof isNoiseEntry, IsNoiseEntry> = true
export const isChainParticipantPinned: Exact<typeof isChainParticipant, IsChainParticipant> = true

export {
  getFleetFolders,
  getTaskState,
  headlessArgv,
  headlessFlag,
  isChainParticipant,
  isNoiseEntry,
  readFrom,
  resolveClaudePath,
  resolveFolderRouting,
  sanitizeSpawnEnv,
  spawnChild
}
