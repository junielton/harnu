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

import type { RmOptions } from 'node:fs'
import { sanitizeSpawnEnv } from '../appimage-env'
import { claudeBootResolver, type ClaudeBootSpawn } from '../claude-config'
import { resolveClaudePath } from '../claude-cli'
import { headlessArgv, headlessFlag, type HeadlessSpec } from '../claude-headless'
import { addTaskEventObserver, getTaskState, type HookTaskEvent } from '../detect/task-state-hub'
import { fleetProjectsRoot, getFleetFolders } from '../fleet-model'
import type { FolderEntry } from '../folder-model'
import type { TaskState } from '../hook-state'
import { atomicWriteFile } from '../mcp/atomic-write'
import { digestMark } from '../mcp/handoff-core'
import { isFolderDenied } from '../mcp/permission-core'
import { maskFound } from '../mcp/prompt-mask-core'
import { readMissionsDeduped, type DedupedMissions } from '../missions/store'
import { parseCard, type RoadmapCard } from '../roadmap-core'
import { rawRm } from '../raw-fs'
import { digestRefusal } from '../session-digests'
import type { DigestRefusal, DigestSource } from '../mcp/digest-core'
import { readLastMessageAt } from '../mcp/digest-import-date'
import { resolveFolderRouting, type ResolvedRouting } from '../routing-policy'
import { spawnChild, type SpawnChildOptions, type SpawnedChild } from '../spawn-runner'
import { isChainParticipant, isNoiseEntry, type TranscriptEntry } from '../transcript-truth'
import { readFrom, type ReadResult } from '../your-move/transcript'
import {
  getUserProjectMemoryApproval,
  getUserProjectMemoryConsolidation,
  readUserProjects,
  setUserProjectMemoryConsolidation,
  type UserProjectsFile
} from '../user-projects'
import { checkoutLabel } from '../../shared/checkout-label'
import {
  comparedBody,
  normalizeBreaks,
  normalizedTitle,
  stripHidden
} from '../../shared/memory-duplicate'

type Exact<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

type IsNoiseEntry = (entry: TranscriptEntry | null | undefined) => boolean
type IsChainParticipant = (entry: TranscriptEntry | null | undefined) => boolean

type SanitizeSpawnEnv = (
  input: Record<string, string | undefined>,
  opts?: { execPath?: string }
) => Record<string, string>
type HeadlessArgv = (spec: HeadlessSpec) => string[]
type DigestMark = (content: string) => 'brief' | 'local only' | null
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
type ClaudeBootResolver = () => Promise<(cwd: string) => ClaudeBootSpawn>
type CheckoutLabel = (folder: { gitBranch?: string; alias: string }) => string
type ResolveFolderRouting = (
  folderPath: string,
  kind: string | undefined
) => Promise<ResolvedRouting>

type TextRule = (text: string) => string
type ReadFrom = (path: string, offset: number | { tail: number }) => Promise<ReadResult>
type GetFleetFolders = () => Promise<FolderEntry[]>
type FleetProjectsRoot = () => string
type GetTaskState = (sessionId: string) => TaskState | undefined
type ResolveClaudePath = () => Promise<string | null>
type SpawnChild = (file: string, args: readonly string[], opts?: SpawnChildOptions) => SpawnedChild

export const readFromPinned: Exact<typeof readFrom, ReadFrom> = true
type AddTaskEventObserver = (cb: (ev: HookTaskEvent) => void) => () => void
type AtomicWriteFile = (targetPath: string, body: string, mode: number) => Promise<void>
type IsFolderDenied = (folder: string, denyFolders: readonly string[], homeDir?: string) => boolean
type ReadMissionsDeduped = (
  roots: readonly string[],
  opts: { includeClosed: boolean }
) => Promise<DedupedMissions>
type RawRm = (target: string, opts: RmOptions) => Promise<void>
type ParseCard = (content: string, slug: string) => RoadmapCard
type ReadUserProjects = () => Promise<UserProjectsFile>
type GetConsolidation = (targetPath: string) => Promise<boolean>
type SetConsolidation = (targetPath: string, enabled: boolean) => Promise<UserProjectsFile>
type DigestRefusalOf = (source: DigestSource) => Promise<DigestRefusal | null>
type ReadLastMessageAt = (path: string) => Promise<number | null>

export const addTaskEventObserverPinned: Exact<typeof addTaskEventObserver, AddTaskEventObserver> =
  true
export const atomicWriteFilePinned: Exact<typeof atomicWriteFile, AtomicWriteFile> = true
export const isFolderDeniedPinned: Exact<typeof isFolderDenied, IsFolderDenied> = true
export const readMissionsDedupedPinned: Exact<typeof readMissionsDeduped, ReadMissionsDeduped> =
  true
export const parseCardPinned: Exact<typeof parseCard, ParseCard> = true
export const rawRmPinned: Exact<typeof rawRm, RawRm> = true
export const readUserProjectsPinned: Exact<typeof readUserProjects, ReadUserProjects> = true
export const getUserProjectMemoryApprovalPinned: Exact<
  typeof getUserProjectMemoryApproval,
  GetConsolidation
> = true
export const getUserProjectMemoryConsolidationPinned: Exact<
  typeof getUserProjectMemoryConsolidation,
  GetConsolidation
> = true
export const setUserProjectMemoryConsolidationPinned: Exact<
  typeof setUserProjectMemoryConsolidation,
  SetConsolidation
> = true
export const fleetProjectsRootPinned: Exact<typeof fleetProjectsRoot, FleetProjectsRoot> = true
export const getFleetFoldersPinned: Exact<typeof getFleetFolders, GetFleetFolders> = true
export const getTaskStatePinned: Exact<typeof getTaskState, GetTaskState> = true
export const resolveClaudePathPinned: Exact<typeof resolveClaudePath, ResolveClaudePath> = true
export const spawnChildPinned: Exact<typeof spawnChild, SpawnChild> = true
export const sanitizeSpawnEnvPinned: Exact<typeof sanitizeSpawnEnv, SanitizeSpawnEnv> = true
export const headlessArgvPinned: Exact<typeof headlessArgv, HeadlessArgv> = true
export const headlessFlagPinned: Exact<typeof headlessFlag, HeadlessFlag> = true
export const claudeBootResolverPinned: Exact<typeof claudeBootResolver, ClaudeBootResolver> = true
export const checkoutLabelPinned: Exact<typeof checkoutLabel, CheckoutLabel> = true
export const comparedBodyPinned: Exact<typeof comparedBody, TextRule> = true
export const digestMarkPinned: Exact<typeof digestMark, DigestMark> = true
export const maskFoundPinned: Exact<typeof maskFound, TextRule> = true
export const normalizeBreaksPinned: Exact<typeof normalizeBreaks, TextRule> = true
export const normalizedTitlePinned: Exact<typeof normalizedTitle, TextRule> = true
export const stripHiddenPinned: Exact<typeof stripHidden, TextRule> = true
export const resolveFolderRoutingPinned: Exact<typeof resolveFolderRouting, ResolveFolderRouting> =
  true
export const isNoiseEntryPinned: Exact<typeof isNoiseEntry, IsNoiseEntry> = true
export const isChainParticipantPinned: Exact<typeof isChainParticipant, IsChainParticipant> = true
export const digestRefusalPinned: Exact<typeof digestRefusal, DigestRefusalOf> = true
export const readLastMessageAtPinned: Exact<typeof readLastMessageAt, ReadLastMessageAt> = true

export {
  addTaskEventObserver,
  atomicWriteFile,
  checkoutLabel,
  claudeBootResolver,
  comparedBody,
  fleetProjectsRoot,
  getFleetFolders,
  getTaskState,
  getUserProjectMemoryApproval,
  getUserProjectMemoryConsolidation,
  headlessArgv,
  headlessFlag,
  isChainParticipant,
  digestMark,
  isFolderDenied,
  isNoiseEntry,
  maskFound,
  normalizeBreaks,
  normalizedTitle,
  readFrom,
  parseCard,
  rawRm,
  readMissionsDeduped,
  readUserProjects,
  resolveClaudePath,
  resolveFolderRouting,
  sanitizeSpawnEnv,
  digestRefusal,
  readLastMessageAt,
  setUserProjectMemoryConsolidation,
  spawnChild,
  stripHidden
}
