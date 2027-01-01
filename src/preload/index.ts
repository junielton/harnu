import { contextBridge, ipcRenderer, webUtils, webFrame } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import { createPreloadLink, type PreloadPort } from './pty-link'
import { ptyHideEnabled, type RevealAnswer } from '../main/pty-host/protocol'
import type { SessionEntry, SessionStatus } from '../main/claude-reader'
import type { FolderEntry, GitMeta } from '../main/folder-model'
import type { EditorSetting } from '../main/editor-launch'
import type { OpenInEditorResult } from '../main/external'
import type {
  AvailableSkill,
  BundledSkillsView,
  UserLevelInstallResult
} from '../main/bundled-skills'
import type { ModRow, ModsAuditView } from '../main/mods-audit-core'
import type {
  DegradedCode,
  SessionUpdatePayload,
  SubagentUpdatePayload
} from '../main/claude-watcher'
import type { UserProject, UserProjectWorktree } from '../main/user-projects'
import type { WorktreeHelperState } from '../main/helpers-store'
import type { LibraryEntry, WalkIpcError, WalkLoad, WalkTick } from '../main/walk/walk-ipc'
import type { ExportResult } from '../main/walk/walk-export'
import type { UsageSnapshot } from '../main/usage-parse'
import type { TelemetryPayload } from '../main/statusline'
import type { TaskState, FailureReason } from '../main/hook-state'
import type { PtyExitReason } from '../main/pty'
import type { TerminalStatus } from '../main/terminal-lifecycle'
import type {
  BrowserActivityWord,
  BrowserEmulatePatch,
  BrowserOverlayRect,
  BrowserPaneState,
  BrowserPersistEvent,
  BrowserRect
} from '../main/browser/state-types'
import type { TerminalChipState } from '../main/terminal-registry'
import type { CardView } from '../main/your-move/core'
import type { MemoryImportAction, MemoryImportResult } from '../main/memory-import-ipc'
import type { ImportState as MemoryImportState } from '../main/mcp/digest-import'
export type { MemoryImportResult, MemoryImportState }
import type {
  InspectNowResult,
  YourMoveExitResult,
  YourMoveFreshPreview,
  YourMoveFreshResult,
  YourMovePrefsView
} from '../main/your-move/ipc'
import type { YourMovePrefs } from '../main/your-move/prefs'
import type { CommentPaneState, CommentSubmitResult, OverlayTheme } from '../shared/browser-comment'
import type {
  BrowserTabCloseResult,
  BrowserTabMoveResult,
  BrowserTabNewOptions,
  BrowserTabResult
} from '../shared/browser-tabs'
import type { SpawnKind } from '../shared/spawn-kind'
import type { ReviewCorrective } from '../main/review-corrective'
import type {
  BranchRef,
  WorktreePlanResult,
  WorktreeProgress,
  ExistingWorkMatch
} from '../main/worktree-core'
import type { IdentityBoundWire } from '../main/adapter-router-ipc'
import type { SessionSignalWire } from '../main/session-signal'
import type { NotifyPayload, PtyHostEvent, PtyHostNotice } from '../main/notifications'
import type { SpeechSayRequest, SpeechSayResult } from '../main/speech'
import type { KokoroInstallPlan, KokoroProgress, KokoroStatus } from '../main/speech-kokoro-plan'
import type { AgentSpeechPrefs } from '../main/speech-gate-core'
import type { ClaudeChangelogState } from '../main/claude-changelog-state'
import type { ClaudeStatusSnapshot } from '../main/claude-status-parse'
import type { StartupMode } from '../main/startup-mode'
export type { StartupMode }
import type { ClaudeBootConfig, EndpointProfile } from '../main/claude-args'
import type {
  AutomationList,
  AutomationsChange,
  AutomationView,
  NeedsActResult
} from '../main/automations/ipc'
import type {
  WorkerAnswer,
  WorkerDetailView,
  WorkerDraft,
  HandOffBrief,
  WorkersList
} from '../main/automations/jobs-ipc'
import type { NeedsActRequest, NeedsRow } from '../main/automations/needs-core'
import type { CollaboratorsRead } from '../main/automations/github-reader'
import type { Run as AutomationRun } from '../main/automations/types'
import type { WatchdogRow } from '../main/your-move/source-watchdogs'
import type { CompanionDiagnostics } from '../main/companion/host-core'
import type { CompanionStatus } from '../main/companion/companion-status'
import type { PingResult as CompanionPingResult } from '../main/companion/companion-ipc'
import type { ExternalPaneState, ExternalSetResult } from '../main/companion/external-host'
import type { ParityReport } from '../main/companion/parity-core'
import type { IdentityClaim, IdentityOutcome } from '../main/companion/identity-core'
import type { RoutingTable, ResolvedRouting } from '../main/routing-policy'
import type { PrStackSnapshot, WorktreeNode as PrStackWorktree } from '../main/pr-stack-core'
import type { PrStackPrefs } from '../main/pr-stack-prefs'
import type {
  BudgetPrefs as GithubBudgetPrefs,
  BudgetSnapshot as GithubBudgetSnapshot
} from '../main/github-budget-core'
import type { QuitDialogStrings, QuitGuardPrefs } from '../main/quit-guard'
import type {
  MissionDoor,
  MissionDoorResult,
  MissionHandOffReply,
  MissionListResult,
  MissionPathKind,
  MissionV4Door,
  MissionV4DoorReply,
  MissionV4ViewReply,
  MissionV4ViewRequest
} from '../main/mission-ipc'
import type {
  ReviewSnapshot,
  ReviewLoadArgs,
  ReviewSetViewedArgs,
  ReviewSetViewedResult,
  ReviewSubmitArgs,
  ReviewSubmitResult,
  BlastRadiusConfig
} from '../main/review-ipc'
import type {
  SelectionComposeRequest,
  SelectionComposeResult,
  SelectionSendRequest,
  SelectionSendResult,
  SelectionStateEvent
} from '../main/companion/review-selection-core'
import type { PushChannel, PushConfig, PushSendPayload, PushTestResult } from '../main/push'
import type { ResolvedKeybindings } from '../main/keybindings-core'
import type {
  ClaudeSettingsRead,
  ClaudeSettingsWire,
  ClaudeSettingsPatchResult
} from '../main/claude-settings-ipc'
import type { PlanFitResult, TierRecommendation } from '../main/usage-history-core'
import type {
  UsageHistoryPrefs,
  UsageHistorySummary,
  DailyBudgetBaseline
} from '../main/usage-history'
import type { UsageCostSummary } from '../main/usage-cost'
import type { UsageBiSnapshot, UsageBiRange } from '../main/usage-bi'
import type { HeapSample, MonitorSample } from '../main/monitor/types'
import {
  createSpanRing,
  type OwnerKind,
  type StallRecord as StallReportRecord
} from '../shared/stall-core'
import type { Policy } from '../main/fleet-policy'
import type { ImageEntry } from '../main/image-cache'
import type { FolderLinkGroup, SessionLink } from '../main/session-links'
import type {
  SubfolderEntry,
  SubfolderScan,
  ChildFolderEntry,
  ChildFolderScan
} from '../main/folder-ops'
import type { FolderGitStatus } from '../main/folder-git-status'
import type { ExplorerListing, ExplorerSearchResult, ResolvedPath } from '../main/explorer-ipc'
import type { MarkdownReadResult } from '../main/markdown-read'
import type { MarkdownWriteResult } from '../main/markdown-write'
import type { MarkdownAttachResult } from '../main/markdown-attach'
import type { NoteEntry, NotesErrorCode } from '../main/notes-core'
import type { CanvasAttachInput, CanvasAttachResult } from '../main/canvas-assets'
import type { CanvasReadResult } from '../main/canvas-read'
import type { CanvasWriteResult } from '../main/canvas-write'
import type { WorktreeMdProbeResult, WorktreeMdCreateResult } from '../main/worktree-md-ipc'
import type {
  ApprovalSetResult,
  ConsolidationSetResult,
  ConsolidationViewResult,
  GlobalAcceptResult,
  GlobalListResult,
  GlobalRejectResult,
  GlobalRetireResult,
  HandoffInjectionResult,
  KeptCountResult,
  KeptForgetResult,
  LastInjectionResult,
  MemoryChecksDismissResult,
  MemoryChecksResult,
  MemoryGraphResult,
  MemoryPageResult,
  MemoryReadResult,
  ProposalActionResult,
  ProposalsResult,
  SessionDigestsResult,
  CaptureDefaultResult,
  WaitingRepo
} from '../main/memory-ipc'
import type { CheckRow } from '../main/memory-checks'
import type { Accept } from '../main/memory-runner/proposals'
import type {
  AcceptRemovalResult,
  ClearHistoryResult,
  LoadBackupResult,
  SaveBackupResult,
  HistoryListResult,
  HistoryStatusResult,
  MemoryScope,
  RestoreMemoryResult,
  RestorePageResult
} from '../main/memory-history-ipc'
import type {
  FolderMemoryLocationResult,
  SetGlobalResult,
  SetOverrideResult,
  MigrateFolderResult,
  MigrateKnownResult
} from '../main/memory-location-ipc'
import type { MemoryLocationConfig } from '../main/mcp/memory-core'
import type {
  RoadmapCard,
  CardStatus,
  CardProvenance,
  BootPromptLabels,
  ArtifactKey,
  GeneratorPromptLabels
} from '../main/roadmap-core'
import type {
  RoadmapLoadResult,
  RoadmapMemoryEvent,
  RoadmapPeekResult,
  RoadmapWriteCode,
  RoadmapDispatchPlan,
  RoadmapMergeEvidence
} from '../main/roadmap-ipc'
// Reaper cleanup engine wire types (T5/T6). `scan-core.ts` and `reaper-core.ts`
// are pure modules; `executor-core.ts` and `journal.ts` are node modules whose
// TYPES are pure. All re-exported type-only for the renderer's Cleanup view.
import type { ReaperSnapshot } from '../main/reaper/scan-core'
import type {
  ReapItem,
  ReapItemKind,
  CheckpointId,
  CheckpointState,
  Checkpoint,
  ReapVerdict,
  MergeSignal,
  HydrationInfo,
  DehydrateSkip,
  DehydrateSkipReason
} from '../main/reaper/reaper-core'
import type { CleanResult, CleanStepId, CleanStepResult } from '../main/reaper/executor-core'
import type {
  DehydrateResult,
  RehydrateResult,
  RehydrateFailure
} from '../main/reaper/dehydrate-core'
import type { Tombstone } from '../main/reaper/journal'
import type { ReaperPrefs } from '../main/reaper/prefs'
import type { HarvestableAlert } from '../main/reaper/reaper-ipc'
import type { GcPrefs } from '../main/gc/gc-prefs'
import type { RemoteFacts } from '../main/gc/gc-remote-delete'
import type {
  CycleRecord as GcCycleRecord,
  DockerWatchRecord as GcDockerWatchRecord,
  GcCleanAck,
  GcRecheckResult,
  GcGuidance,
  GcRecoveryItem,
  GcRecoveryAction,
  GcCleanOptions,
  GcJobDone,
  GcJobInfo,
  GcJobProgress,
  GcOpinion,
  GcOpinionAck,
  GcOpinionDone,
  GcOpinionResult,
  GcSnapshot,
  ShelveRestoreAck
} from '../main/gc/gc-wire'
// Containers wire types (T320, ADR-0014 §1): the ONLY containers module the
// preload and the renderer may import — plain JSON-safe types, no main internals.
import type {
  ContainersSnapshot,
  ContainersTotals,
  PausedStack as ContainersPausedStack,
  StackRow,
  ContainerRow,
  VolumeRow as ContainersVolumeRow,
  Verdict as ContainersVerdict,
  Tombstone as ContainersTombstone,
  ActRequest as ContainersActRequest,
  ActResult as ContainersActResult,
  StackActResult as ContainersStackActResult,
  ActErrorCode as ContainersActErrorCode,
  ContainersPrefs,
  NewZombiesAlert as ContainersNewZombiesAlert
} from '../main/containers/containers-wire'

// Renderer-facing aliases. The shapes are defined once on the main side
// (claude-reader.ts) and re-exported under the renderer's preferred names so
// `import type { Session } from '../../../preload'` matches the vocabulary
// used in `src/renderer/src/stores/sessions.ts`.
//
// `UserProject` / `UserProjectWorktree` are the user-intent folder records
// owned by `src/main/user-projects.ts` (U-2.1). The renderer imports them as
// type-only — they are the wire format of the `userProjects:*` IPC payloads.
export type {
  DegradedCode,
  SessionStatus,
  SessionEntry as Session,
  UserProject,
  UserProjectWorktree
}

// Folder-first model wire types (spec 2026-06-11). `folder-model.ts` is a pure
// shaping module (no node deps beyond `node:path`), so the renderer imports
// `FolderEntry`/`GitMeta` directly. `FolderEntry` is the wire shape; the store
// enriches it into its own `Folder` (adds `expanded`/`pinned`).
export type { FolderEntry, GitMeta }
// T564 U1: the browser pane's wire types, so the renderer imports them from the barrel.
export type {
  BrowserActivityWord,
  BrowserDeviceState,
  BrowserEmulatePatch,
  BrowserEmulationState,
  BrowserNotice,
  BrowserOverlayRect,
  BrowserPaneState,
  BrowserPersistEvent,
  BrowserRect
} from '../main/browser/state-types'
// Browser tabs (browser-tabs S-2): the per-tab record and the tab operations' shapes.
export type {
  BrowserPersistedTab,
  BrowserTabCloseResult,
  BrowserTabError,
  BrowserTabHostView,
  BrowserTabLoadError,
  BrowserTabMoveResult,
  BrowserTabNewOptions,
  BrowserTabResult,
  BrowserTabState
} from '../shared/browser-tabs'
// T564 U6: the point-and-comment wire types.
export type {
  CommentPaneState,
  CommentPinView,
  CommentSubmitResult,
  OverlayTheme
} from '../shared/browser-comment'

// Bundled skills (T217). `bundled-skills.ts` is a node module (electron `app` +
// fs), so the renderer imports the pane's wire types type-only.
export type {
  AvailableSkill,
  BundledSkillsView,
  SkillOrigin,
  UserLevelInstallResult
} from '../main/bundled-skills'
export type { BundledSkill } from '../main/bundled-skills-core'

// Mods audit (T389 P4W1). The pure core owns the wire types; type-only here.
export type {
  CapabilityId,
  ModAnalysis,
  ModRow,
  ModSource,
  ModsAuditView,
  PolicyState
} from '../main/mods-audit-core'

// Folder-ops wire types (T69). `folder-ops.ts` is a node module (fs), so the
// renderer imports these as type-only — the shape of the "Open subfolder" picker
// rows (`SubfolderEntry`) and the capped scan result (`SubfolderScan`). T73 adds
// the lazy-tree pair (`ChildFolderEntry`/`ChildFolderScan`) — one level at a time.
export type { SubfolderEntry, SubfolderScan, ChildFolderEntry, ChildFolderScan }

// Explorer tree wire types (Cluster C). `explorer-ipc.ts` is a node module (fs),
// so the renderer imports these type-only: one child row (`ExplorerEntry`) and
// the capped, error-or-truncated listing (`ExplorerListing`).
export type {
  ExplorerEntry,
  ExplorerListing,
  ExplorerSearchResult,
  ResolvedPath
} from '../main/explorer-ipc'

// Folder git-status wire type (T52 Slice 3). The hover card's expensive fields.
export type { FolderGitStatus }

// Confined markdown-read result (T74). `markdown-read.ts` is a node module (fs),
// so the renderer imports the envelope shape as type-only.
export type { MarkdownReadResult } from '../main/markdown-read'
export type { WorktreeMdProbeResult, WorktreeMdCreateResult } from '../main/worktree-md-ipc'

// Confined markdown-WRITE result (T74 phase 2 — editor / New markdown). Same
// type-only re-export so the renderer never crosses the node boundary directly.
export type { MarkdownWriteResult } from '../main/markdown-write'
export type { MarkdownAttachResult } from '../main/markdown-attach'
// Quick notes wire shapes (type-only; `notes-core.ts` is a node module).
export type { NoteEntry, NotesErrorCode } from '../main/notes-core'
// Confined canvas read/write envelopes (T218 U1). `canvas-{read,write}.ts` are
// node modules (fs), so the renderer imports the wire shapes type-only. The
// document type itself comes from the PURE `canvas-core.ts`, which the renderer
// may import directly — it has no fs and no electron.
export type { CanvasAttachInput, CanvasAttachResult } from '../main/canvas-assets'
export type { CanvasReadResult } from '../main/canvas-read'
export type { CanvasWriteResult } from '../main/canvas-write'
export type {
  CanvasDocument,
  CanvasNode,
  CanvasEdge,
  CanvasOrigin,
  CanvasDenyCode
} from '../main/canvas-core'
// Confined project-memory read result (T79 S3). The memory UI's wire shape: the
// `{ ok, data }` bundle (hot/decisions/timeline) or a `{ ok:false, code }` steer.
// `DigestMeta` is the timeline row; `MemoryPaneData` the bundle.
export type { MemoryReadResult, MemoryGraphResult } from '../main/memory-ipc'
export type { InjectionRecord } from '../main/handoff-injection'
export type { CheckList, CheckRow } from '../main/memory-checks'
export type { CaptureDefaultResult, SessionDigestsResult } from '../main/memory-ipc'
export type {
  AcceptRemovalResult,
  ClearHistoryResult,
  LoadBackupResult,
  SaveBackupResult,
  HistoryListResult,
  HistoryStatusResult,
  MemoryScope,
  RestoreMemoryResult,
  RestorePageResult
} from '../main/memory-history-ipc'
export type { BringBack, HistoryRow, LeftWhy, Written } from '../main/memory-history-restore'
export type { HeldPage, HistoryStatus, LeftOutFile } from '../main/mcp/memory-history-core'
export type { MemoryGraph, MemoryGraphNode } from '../main/mcp/memory-store'
export type {
  GlobalListResult,
  GlobalAcceptResult,
  GlobalRejectResult,
  GlobalRetireResult
} from '../main/memory-ipc'
export type { AcceptedRow, PendingRow } from '../main/mcp/memory-global-store'
export type { ConsolidationView, TickReport } from '../main/memory-runner/runtime'
export type { LaneRow, Lane, ActionCode } from '../main/memory-runner/proposals'
export type { WaitingRepo } from '../main/memory-ipc'
export type { MemoryPaneData } from '../main/mcp/memory-store'
export type { DigestMeta } from '../main/mcp/memory-core'
// T89 configurable memory location: the config union + the IPC envelopes the
// Settings pane and folder dialog consume.
export type { MemoryLocationConfig, MemoryStorageMode } from '../main/mcp/memory-core'
export type { MemoryMigrationReport } from '../main/mcp/memory-store'
export type {
  FolderMemoryLocation,
  FolderMemoryLocationResult,
  SetGlobalResult,
  SetOverrideResult,
  MigrateFolderResult,
  MigrateKnownResult,
  MemoryLocationDenyCode
} from '../main/memory-location-ipc'
// Roadmap Kanban wire types (T80 S1). `roadmap-core.ts` is a pure module and
// `roadmap-ipc.ts` a node module (fs) — the renderer imports the card shape +
// column/status/provenance/labels + the load/write-code envelopes as type-only.
export type {
  RoadmapCard,
  ColumnKey,
  CardStatus,
  CardProvenance,
  BootPromptLabels,
  DispatchConfirmReason,
  CardSubstrate,
  ArtifactKey,
  GeneratorPromptLabels
} from '../main/roadmap-core'
export type {
  RoadmapLoadResult,
  RoadmapMemoryEvent,
  RoadmapPeekCard,
  RoadmapPeekResult,
  RoadmapWriteCode,
  RoadmapDispatchPlan,
  RoadmapMergeEvidence
} from '../main/roadmap-ipc'
export type {
  ReaperSnapshot,
  ReapItem,
  ReapItemKind,
  CheckpointId,
  CheckpointState,
  Checkpoint,
  ReapVerdict,
  MergeSignal,
  HydrationInfo,
  DehydrateSkip,
  DehydrateSkipReason,
  DehydrateResult,
  RehydrateResult,
  RehydrateFailure,
  CleanResult,
  CleanStepId,
  CleanStepResult,
  Tombstone,
  ReaperPrefs,
  HarvestableAlert
}
export type {
  ContainersSnapshot,
  ContainersTotals,
  ContainersPausedStack,
  StackRow,
  ContainerRow,
  ContainersVolumeRow,
  ContainersVerdict,
  ContainersTombstone,
  ContainersActRequest,
  ContainersActResult,
  ContainersStackActResult,
  ContainersActErrorCode,
  ContainersPrefs,
  ContainersNewZombiesAlert
}
// PR Stack Canvas wire types (T198). The snapshot and its worktree rows come
// from the pure core; the prefs are the Settings → PR Stack contract.
export type {
  PrStackSnapshot,
  PrStackWorktree,
  PrStackPrefs,
  GithubBudgetPrefs,
  GithubBudgetSnapshot
}
// Model routing policy wire types (T97). Pure module (no node deps beyond the
// JSON-file persistence, which never crosses the IPC boundary) — the renderer
// imports the table/resolution shapes as type-only for the dispatch confirm +
// the folder-settings routing editor.
export type { RoutingTable, RoutingEntry, ResolvedRouting } from '../main/routing-policy'

// Helpers (split layout) state — re-exported so renderer stores/components
// can `import type { HelperPane, WorktreeHelperState } from '../../../preload'`
// without crossing the main-process module boundary directly.
export type { WorktreeHelperState, HelperPane, HelperPaneType } from '../main/helpers-store'

// Guided walks (S-3): what the walk pane reads from main to draw a run, re-exported type-only so the renderer's
// view-model and store can name it without crossing the main-process boundary.
export type {
  WalkLoad,
  WalkIpcError,
  WalkTick,
  WalkCriterion,
  LibraryEntry,
  RunSummary
} from '../main/walk/walk-ipc'

// Branch list for the New-worktree dialog base-ref select (T48). Re-exported so
// the dialog can type its `<select>` options without crossing the main boundary.
export type { BranchRef } from '../main/worktree-core'

// BUG-40 §3.5 / BUG-50 absorbed: `worktreeCreate`'s non-blocking collision
// warning, re-exported so the renderer can type it without crossing the
// main-process boundary directly.
export type { ExistingWorkMatch } from '../main/worktree-core'

// Claude config (raw settings.json) wire types (issue #16). `claude-settings-ipc.ts`
// keeps these framework-free shapes so the renderer's config pane can import them.
export type {
  ClaudeSettingsRead,
  ClaudeSettingsWire,
  ClaudeSettingsPatchResult
} from '../main/claude-settings-ipc'

// Plan-usage wire types (plan-usage-widget spec). `usage-parse.ts` is a pure
// module (no node deps), so the renderer imports its shapes directly.
export type { UsageSnapshot, UsageBucket, UsageStatus } from '../main/usage-parse'
export type { SessionTelemetry, RateWindow, FleetTelemetry } from '../main/statusline-parse'
export type { TelemetryPayload } from '../main/statusline'

// Usage-history + BI wire types (issue #19). `usage-history-core.ts` and
// `plan-tiers.ts` are pure modules (no node deps), so the renderer imports their
// shapes directly; `usage-history.ts` only contributes the IPC payload shapes.
export type {
  UsageSample,
  WindowRecord,
  DailyRollup,
  UsageHeatmap,
  HeatCell,
  PlanFitResult,
  PlanFitWindowStat,
  PlanFitVerdict,
  TierRecommendation
} from '../main/usage-history-core'
export type { PlanTier } from '../main/plan-tiers'
export type {
  UsageHistoryPrefs,
  UsageHistorySummary,
  DailyBudgetBaseline
} from '../main/usage-history'
export type { UsageCostSummary } from '../main/usage-cost'
export type { ModelCostRollup, ProjectCostRollup, TokenBreakdown } from '../main/usage-cost-core'
export type {
  UsageBiSnapshot,
  UsageBiRange,
  UsageBiNow,
  UsageBiRateWindowNow,
  UsageBiDay,
  UsageBiSession
} from '../main/usage-bi'

// System Monitor wire types (T127 S1). `monitor/types.ts` is a pure module (no
// node deps), so the renderer imports its shapes directly; `Policy` is likewise
// plain data from the pure `fleet-policy.ts`.
export type {
  HeapSample,
  ProcSample,
  SessionSample,
  MonitorSample,
  StallsSample,
  ThreadStalls
} from '../main/monitor/types'
export type {
  Offender as StallOffender,
  StallRecord,
  OwnerKind as StallOwnerKind
} from '../main/monitor/stall-core'
export type { Policy } from '../main/fleet-policy'
export type { SessionAnatomy, EnrichedWindow, EnrichedWindowSession } from '../main/usage-bi-core'
// Pasted-images gallery: `image-cache.ts` keeps its type next to the pure core.
export type { ImageEntry } from '../main/image-cache'
export type { FolderLinkGroup, LinkKind, SessionLink } from '../main/session-links'

// Hook-derived task-state (session-state real-state spec). `hook-state.ts` is a
// pure module, so the renderer imports the type directly.
export type { TaskState, FailureReason } from '../main/hook-state'

// Transcript-derived turn-over state (T91). Ground truth read from the JSONL,
// consumed by the canonical fleet classifier when no live hook signal is present.
export type { TranscriptState } from '../main/claude-reader'

// Stagnation verdict (T175/T176): a repeated-tool-target fold over the tail,
// merged into `stuck` alongside the silence-only rule (`fleet-state.ts`).
export type { StagnationVerdict } from '../main/claude-reader'

export type { IdentityBoundWire } from '../main/adapter-router-ipc'
export type { SessionSignalWire } from '../main/session-signal'

export type { ClaudeRelease } from '../main/claude-changelog-parse'
export type { ClaudeChangelogState } from '../main/claude-changelog-state'

// Claude service-status wire types (issue #17). `claude-status-parse.ts` is a
// pure module (no node deps), so the renderer imports its shapes directly.
export type {
  ClaudeStatusSnapshot,
  StatusComponent,
  StatusIncident,
  StatusMaintenance,
  Severity
} from '../main/claude-status-parse'

// "Claude Boot" launch-options config (global + per-folder). `claude-args.ts`
// is a pure module (no node deps), so the renderer imports the shape directly.
// `EndpointProfile` is the custom-endpoint registry record (local-provider spec).
export type { ClaudeBootConfig, EndpointProfile } from '../main/claude-args'

// Scheduler workers (T294 / T291 U4): `scheduler-core.ts` is a pure module (no
// node deps), so the renderer imports its shape directly, the same way
// `claude-args.ts`'s Boot config does.
export type {
  Worker,
  Run,
  RunStatus,
  WorkerMode,
  Effort,
  NotifyOn,
  WorkerPause,
  PauseReason
} from '../main/scheduler-core'
export type {
  AutomationList,
  AutomationProject,
  AutomationsChange,
  AutomationView,
  NeedsActResult
} from '../main/automations/ipc'
export type { NeedsAction, NeedsActRequest, NeedsRow } from '../main/automations/needs-core'
/** Automations P6: the workers, as the screen reads and drives them. */
export type {
  WorkerAnswer,
  WorkerDetailView,
  WorkerDraft,
  HandOffBrief,
  WorkersList,
  WorkerView
} from '../main/automations/jobs-ipc'
/** Automations P4: one run as a run file holds it, with its project and what it counted as. */
export type { Run as AutomationRun } from '../main/automations/types'
export type { WatchdogRow } from '../main/your-move/source-watchdogs'

// Remote push notifications (remote-push spec): channel registry + send/test.
export type {
  PushChannel,
  PushChannelKind,
  PushChannelEvents,
  PushConfig,
  PushEventKind,
  PushSendPayload,
  PushTestResult
} from '../main/push'

/**
 * What the spawned process is: the `pty:create` wire format, the same type as
 * `PtyKind` in `src/main/pty.ts`. Both import it from `src/shared/spawn-kind.ts`,
 * so the IPC payload is type-checked on both sides.
 */
type PtyKind = SpawnKind

interface PtyCreateOpts {
  cwd?: string
  cols: number
  rows: number
  /** Default `'shell'` for back-compat. */
  kind?: PtyKind
  /**
   * Required when `kind === 'claude-resume'` or `'claude-fork'`: the session
   * uuid to resume (filename of the JSONL).
   *
   * Optional — and inverted — for `kind === 'claude-new'`, where it is a uuid
   * the RENDERER minted, emitted by main as `--session-id <uuid>` so the new
   * session's transcript lands at a filename the app already knows (T245).
   */
  claudeSessionId?: string
  /**
   * The renderer's logical session key (its `liveTerminals` map key). Lets the
   * main process dedup duplicate spawns for the same session (I1) and survive
   * renderer reloads. Mirrors `sessionKey` in `src/main/pty.ts`.
   */
  sessionKey?: string
  /** Only honored when `kind === 'shell'`. Ignored otherwise. */
  cmd?: string
  /** Only honored when `kind === 'shell'`. Ignored otherwise. */
  args?: string[]
  /**
   * When true, spawn with `CLAUDE_CODE_NO_FLICKER=1` in the env (alt-screen
   * Claude renderer; sidesteps the SIGWINCH scrollback leak — see
   * `findings/04-pty-xterm-production.md` §4). The env var is read by Claude
   * only at spawn time, so this only applies on the next PTY creation.
   */
  noFlicker?: boolean
  /**
   * One-shot per-session launch overrides (New session dialog). Merged on top of
   * the global + per-folder Claude Boot config in the main process. Not persisted.
   */
  bootOverride?: ClaudeBootConfig
  /**
   * `true` for an MCP **agent**-created session. Main then withholds the
   * app-managed `--mcp-config` (no recursive Conductor) and force-downgrades the
   * permission posture (never inherits skip-perms). Mirrors `agentControlled` in
   * `src/main/pty.ts`. Omitted (⇒ `false`) for every user-initiated spawn.
   */
  agentControlled?: boolean
  /**
   * `true` for T245's read-only review companion. Main forces
   * `--permission-mode plan`, hard-denies the file-writing tools, scrubs the
   * permission-bypass escape hatches out of the user's own Claude Boot config,
   * and withholds the app-managed `--mcp-config`. Mirrors `readOnly` in
   * `src/main/pty.ts`. Omitted (⇒ `false`) for every ordinary spawn.
   */
  readOnly?: boolean
  /**
   * T247: what a read-only REVIEW companion is told about the review it was
   * opened beside — base + head commit SHAs, the head's readability state,
   * whether the folder is a repo, and the PR number when there is one. Main
   * composes it into `--append-system-prompt` (never a positional pre-prompt,
   * never a `ptyWrite`) and re-narrows it on arrival. Five scalars wide by
   * design: nothing about the diff's CONTENT can cross this boundary. Mirrors
   * `reviewCorrective` in `src/main/pty.ts`.
   */
  reviewCorrective?: ReviewCorrective
  /**
   * T123/T138: boot mode — main resolves the mode's contract and injects it
   * into the preamble. `string`, not the closed `SessionModeId` union: an id
   * may name a builtin or an installed extension's `contributes.modes` entry
   * (see `SessionModeWire`, below).
   */
  mode?: string
  /**
   * T215 ownership marker: WHO caused this spawn. `'agent'` for an MCP
   * `create_session` synthetic and a board/manifest dispatch; `'operator'` for
   * "+ New session" and for a selection-driven resume. Mirrors `spawnedBy` in
   * `src/main/pty.ts`, which stamps it on the PTY record — `message_session`
   * reads it back and refuses an operator-owned recipient. Omitted ⇒ main
   * treats it as `'operator'` (fail closed).
   */
  spawnedBy?: 'operator' | 'agent'
  /**
   * T481: the operator's shell pane naming itself, so main's terminal registry knows it and an
   * agent may read it once the folder opts in. Only honored for `kind === 'shell'` with a `cwd`;
   * main forces the origin to `operator`, takes the folder from `cwd`, and refuses an id it holds
   * unless that is a dead operator record (a pane restored after a reload).
   */
  terminal?: { terminalId: string }
  /**
   * BUG-70 §4 park ledger: how this session is being woken. Threaded through
   * so an AGENT-driven wake (`message_session` on a parked recipient, T215) is
   * distinguishable from a human's selection in the ledger. Omitted ⇒
   * `'unknown'`.
   */
  wakeGesture?: 'select' | 'restart' | 'notification-click' | 'peer-message' | 'unknown'
}

interface PtyExitEvent {
  exitCode: number
  signal?: number
  /**
   * BUG-70 §3: `'park'` means the process was killed to reclaim memory, not a
   * lifecycle outcome — consumers that treat every exit as "session finished"
   * must gate on this. Absent means `'natural'` (back-compat wire shape).
   */
  reason?: PtyExitReason
  /** The PTY host process was lost, and this PTY with it: it did not end on its own. */
  hostRestart?: boolean
}

// Multiplexed PTY IPC payloads — see `findings/05-ipc-streaming-perf.md` §3.
// The main process emits a single `pty:data` / `pty:exit` channel and the
// preload-side dispatcher fans the payloads out to per-PTY callbacks
// registered via `onPtyData(id, …)` / `onPtyExit(id, …)`.
interface PtyDataPayload {
  id: string
  data: string
  /** Cumulative bytes emitted by this PTY after this chunk (for adoption dedup). */
  seq: number
  /** Sent at once by the echo fast path, not by the 16 ms coalesce. */
  fast?: boolean
}

interface PtyExitPayload {
  id: string
  exitCode: number
  signal?: number
  reason?: PtyExitReason
  hostRestart?: boolean
  /** Main's last applied output offset for the PTY: an exit follows the output through it (S-4a). */
  seq?: number
}

/** One live PTY as enumerated by `pty:list` (re-adoption on renderer mount). */
export interface LivePty {
  sessionKey: string
  ptyId: string
  kind: PtyKind
  cols: number
  rows: number
}

/** Result of `pty:replay`: the ring-buffer snapshot + its end byte offset. */
export interface PtyReplay {
  data: string
  seq: number
}

// Per-PTY callback sets. We keep a Set rather than a single function so the
// renderer can have multiple observers for the same PTY (e.g. the terminal
// host and a future devtools/stress probe) without trampling each other.
const ptyDataListeners = new Map<string, Set<(data: string, seq: number) => void>>()
const ptyExitListeners = new Map<string, Set<(evt: PtyExitEvent) => void>>()

/**
 * What an id printed, and how it ended, before the renderer could be listening. Electron sends
 * the `pty:create` answer and these events over different pipes, so a new PTY's first output, or
 * its exit, can arrive before the create that names it has resolved.
 */
interface KeptPtyEvents {
  data: PtyDataPayload[]
  /** Length of the data kept. */
  size: number
  exit: PtyExitEvent | null
}

const KEPT_PTY_DATA_MAX = 1024 * 1024
const keptPtyEvents = new Map<string, KeptPtyEvents>()
/** Ids whose first event was not kept, or whose keeping is over: nothing more is kept of them. */
const settledPtyIds = new Set<string>()
/** `ptyCreate` calls not yet answered, and ids answered whose turn to subscribe is still on. */
let ptyCreates = 0
const createdPtyIds = new Set<string>()
/**
 * How every PTY ended, for every observer that subscribes later: one small entry per PTY, until
 * `ptyDestroy`. A late subscriber (a pane that mounts after the exit) gets an ordinary exit too.
 */
const ptyExits = new Map<string, PtyExitEvent>()

/** The keeping of an id, when there is one: from its first event, while a create is in flight. */
function keptFor(id: string): KeptPtyEvents | undefined {
  let kept = keptPtyEvents.get(id)
  if (kept) return kept
  if (ptyCreates === 0 || settledPtyIds.has(id)) {
    settledPtyIds.add(id)
    return undefined
  }
  keptPtyEvents.set(id, (kept = { data: [], size: 0, exit: null }))
  return kept
}

function settlePtyId(id: string): void {
  keptPtyEvents.delete(id)
  settledPtyIds.add(id)
}

function ptyCreateAnswered(id: string | undefined): void {
  ptyCreates--
  if (id !== undefined) createdPtyIds.add(id)
  // What no create in flight can still name is nobody's.
  if (ptyCreates === 0) {
    for (const key of [...keptPtyEvents.keys()]) if (!createdPtyIds.has(key)) settlePtyId(key)
  }
  // One task for the caller to subscribe in.
  if (id !== undefined) {
    setTimeout(() => {
      createdPtyIds.delete(id)
      settlePtyId(id)
    }, 0)
  }
}

/** One chunk of output, from IPC or from the data port, to whoever listens (S-4a). */
function dispatchPtyData(payload: PtyDataPayload): void {
  const kept = keptFor(payload.id)
  if (kept) {
    kept.data.push(payload)
    kept.size += payload.data.length
    while (kept.size > KEPT_PTY_DATA_MAX && kept.data.length > 1) {
      kept.size -= kept.data.shift()!.data.length
    }
  }
  const set = ptyDataListeners.get(payload.id)
  if (!set) return
  for (const cb of set) cb(payload.data, payload.seq)
}

function dispatchPtyExit(payload: PtyExitPayload): void {
  const evt: PtyExitEvent = {
    exitCode: payload.exitCode,
    signal: payload.signal,
    reason: payload.reason,
    ...(payload.hostRestart ? { hostRestart: true } : {})
  }
  ptyExits.set(payload.id, evt)
  const kept = keptFor(payload.id)
  if (kept) kept.exit = evt
  const set = ptyExitListeners.get(payload.id)
  if (!set) return
  for (const cb of set) cb(evt)
}

/** Reveal answers, per PTY, and the loss of the route one may be in flight on (S-5b). */
const ptyRevealedListeners = new Map<string, Set<(answer: RevealAnswer) => void>>()
const ptyRouteListeners = new Set<() => void>()

/**
 * The data port to the PTY host (spec S-4a; on by default since S-4b, `HARNU_PTY_PORT=0` turns it off): output may arrive on
 * it, and input may leave on it, once main has switched the document over. Everything it delivers
 * goes through the two dispatchers above, so a page cannot tell the routes apart.
 */
const ptyLink = createPreloadLink({
  send: (channel, ...args) => ipcRenderer.send(channel, ...args),
  deliverData: (payload) => dispatchPtyData(payload),
  deliverExit: (payload) => dispatchPtyExit(payload),
  deliverRevealed: (answer) => {
    for (const cb of ptyRevealedListeners.get(answer.id) ?? []) cb(answer)
  },
  routeDropped: () => {
    for (const cb of ptyRouteListeners) cb()
  },
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  log: (message) => console.error(message),
  // S-5b: unless `HARNU_PTY_HIDE=0`, this document names itself and sends delivery sets.
  ...(ptyHideEnabled(process.env) ? { doc: crypto.randomUUID() } : {})
})

// Single, lifetime-scoped dispatchers — registered once at preload boot. This
// is the optimization called out in `findings/05` §3.2: it eliminates the
// "N listeners per PTY" pattern of the previous `pty:data:<id>` design.
ipcRenderer.on(
  'pty:data',
  ownedEvent('pty:data', (_e: unknown, payload: PtyDataPayload): void => ptyLink.onIpcData(payload))
)

ipcRenderer.on('pty:exit', (_e, payload: PtyExitPayload) => ptyLink.onIpcExit(payload))
ipcRenderer.on('pty:revealed', (_e, answer: RevealAnswer) => ptyLink.onIpcRevealed(answer))

ipcRenderer.on('pty:port', (event, info: { v: number; link: number }) => {
  const port = (event as unknown as { ports?: MessagePort[] }).ports?.[0]
  if (!port) return
  const wrapped: PreloadPort = {
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) => {
      port.onmessage = (e) => listener(e.data)
      port.start()
    },
    close: () => port.close()
  }
  ptyLink.onPort(info, wrapped)
})
ipcRenderer.on('pty:linkActive', (_e, message) => ptyLink.onLinkActive(message))
ipcRenderer.on('pty:linkDown', (_e, message) => ptyLink.onLinkDown(message))

// IPC payload shapes for watcher events. Kept inline (rather than importing
// from claude-watcher.ts) so the preload's contract is self-documenting and
// independent of internal watcher refactors. Match the `send()` calls in
// `src/main/claude-watcher.ts` exactly.
interface ProjectAddedEvent {
  slug: string
}
/**
 * `fleet:changed` (sidebar-liveness spec §4.A A3/A4): main's fleet model
 * refreshed and its membership (sessions per folder, git identity) moved.
 * `slugs`/`full` say what the model looked at since the previous push — the
 * renderer reloads on it and uses the coverage to settle migrated rows (D8).
 * Mirrors `FleetChange` in `src/main/fleet-model.ts`.
 */
export interface FoldersChunkEvent {
  /** 1-based, in emission order; a replayed chunk keeps its original number. */
  seq: number
  /** The folders one batch of slugs produced (a folder can reappear in a later chunk with more sessions). */
  folders: FolderEntry[]
}
/** The closing signal of a full scan: `ok: false` when it failed, so the streamed folders must stay. */
export interface FoldersDoneEvent {
  ok: boolean
}
export interface FleetChangedEvent {
  version: number
  /** Slugs whose refresh produced this change; empty when `full` is true. */
  slugs: string[]
  /** True when a full rescan (boot, ready, degraded poll, Rescan) produced it. */
  full: boolean
}
/**
 * One worktree of a tracked repo, as `worktrees:changed` carries it (T388,
 * sidebar-liveness spec §4.B B2). Mirrors `TrackedWorktree` in
 * `src/main/worktree-tracker.ts`: `path` is already reconciled to a folder path
 * the renderer knows when both name the same directory (D9).
 */
export interface TrackedWorktreeWire {
  path: string
  /** Branch name without `refs/heads/`; empty when detached. */
  branch: string
  isMainWorktree: boolean
  locked: boolean
}
/** `worktrees:changed` push: the full current listing of one tracked repo. */
export interface WorktreesChangedEvent {
  repoId: string
  entries: TrackedWorktreeWire[]
}
/** One repo the renderer asks main to track (`worktrees:track`), mirrors `TrackedRepo`. */
export interface TrackedRepoWire {
  /** Realpath'd git common dir (`GitMeta.repoId`). */
  repoId: string
  /** Any existing folder of the repo, for `git -C`. */
  probePath: string
  /** The repo's folder paths the renderer knows (D9 matching). */
  memberPaths: string[]
}
interface ProjectRemovedEvent {
  slug: string
}
interface SessionAddedEvent {
  slug: string
  sessionId: string
}
interface SessionRemovedEvent {
  slug: string
  sessionId: string
}
/**
 * `claude:session:updated` — fields the watcher DERIVED from the delta; the raw
 * transcript lines never cross IPC (sidebar-liveness C3). Optional fields are
 * present only when the delta determined them; the renderer keeps its prior value
 * otherwise (never a downgrade to `unknown`).
 */
type SessionUpdatedEvent = SessionUpdatePayload
interface IndexUpdatedEvent {
  slug: string
}
interface WatcherDegradedEvent {
  code: DegradedCode
  message: string
}
/** `claude:subagent:updated` — `meta` is read in main, first defined value per field. */
type SubagentUpdatedEvent = SubagentUpdatePayload
// Roadmap Kanban watcher events (T80 S1 §3.2). Match the `send()` calls in
// `src/main/roadmap-watcher.ts`. `repoKey` (the repo's memory dir) rides
// on every event so the store can ignore a late event from a since-closed board.
interface RoadmapCardEvent {
  repoKey: string
  card: RoadmapCard
}
interface RoadmapCardRemovedEvent {
  repoKey: string
  slug: string
}
/**
 * T113: one background manifest-drain progress tick. Mirrors `DrainEvent` in
 * `src/main/manifest-drain.ts` — `active: false` is the terminal tick of a pass.
 */
export interface RoadmapDrainEvent {
  folder: string
  total: number
  dispatched: number
  confirmNeeded: number
  confirmCards: Array<{ slug: string; reason: string }>
  /** BUG-62: how many stamped cards failed to dispatch this pass. */
  failed: number
  /** BUG-62: which cards failed and why — a rolled-back worktree is never silent. */
  failedCards: Array<{ slug: string; reason: string }>
  wipBlocked: number
  /**
   * BUG-197: present on a terminal tick that left stamped cards unattempted at the
   * ceiling — the ceiling, the live count and the live cards holding the slots.
   */
  wipPause?: {
    limit: number
    live: number
    holders: Array<{ slug: string; id: string }>
  }
  active: boolean
}

/**
 * BUG-197 (ADR-0021): main's verdict on a board's In Progress WIP ceiling — computed
 * by the same pure function the manifest drain acts on, so the board never keeps a
 * second copy of the live/stale rule. Mirror of `roadmap-core.WipVerdict`.
 */
export interface RoadmapWipVerdict {
  limit: number
  /** In Progress cards whose bound session is live — what the ceiling is measured on. */
  liveCount: number
  staleCount: number
  holders: Array<{ slug: string; id: string; live: boolean; reason: string }>
  staleSlugs: string[]
  atCeiling: boolean
  over: boolean
}
interface SubagentRemovedEvent {
  slug: string
  parentSessionId: string
  agentId: string
}

/**
 * A Claude Code hook event forwarded by the Hook Bridge (session-state spec
 * §4.1). `event` is the hook name (`Notification`, `Stop`, `StopFailure`, …) and
 * `matcher` is the semantic discriminator (`permission_prompt`/`idle_prompt`,
 * SessionEnd `reason`, …). Mirrors `BridgeEvent` in `src/main/hook-bridge.ts`.
 */
interface HookEvent {
  sessionId: string
  /** The folded task-state (reducer runs in main; the store just applies this). */
  taskState: TaskState
  /** Raw hook name, for debugging/telemetry. */
  event: string
  ts: number
  /** Only present on a StopFailure (taskState 'failed'): classified error_type. */
  failureReason?: FailureReason
  /** Epoch-ms of the rate-limit reset, when the StopFailure body carries it. */
  resetsAt?: number
  /** T389 P1W4: which writer produced the event (additive; absent from an older main). */
  source?: 'hook' | 'companion'
}

/**
 * BUG-54 (D8): the terminal ledger's last-shutdown record — sessions still
 * `working` at the previous quit. Written in `before-quit`; `null` before the
 * first quit ever recorded one. Mirrors `LastShutdown` in
 * `src/main/terminal-ledger.ts`. T167 will consume this to render an
 * `interrupted` fleet state; this wire only exposes the record.
 */
interface LastShutdownWire {
  at: number
  sessionIds: string[]
}

/**
 * A Claude PID session-registry update (T92 §3), from `~/.claude/sessions/<pid>.json`.
 * `taskState` is the mapped `busy|waiting|idle` (or `null` to CLEAR the override
 * when the file was removed / the process exited). Layered BELOW injected hooks in
 * the fleet classifier — it's the cheap signal for external sessions. Mirrors
 * `SessionRegistryWire` in `src/main/session-registry-watch.ts`.
 */
interface SessionRegistryEvent {
  sessionId: string
  taskState: TaskState | null
  /** When waiting: what it's waiting for (`approve <tool>`, `input needed`, …). */
  waitingFor?: string
  /** Freshness anchor (epoch ms) for the stuck timer. */
  updatedAt?: number
}

/**
 * The bottom-buffer snapshot the renderer pushes to main for screen-mode panes
 * (A2 two-tier state detection). Only folder terminals (`isShellTerminal`) emit
 * these — a hooked Claude pane is never scraped. `lines` are the normalized
 * bottom rows of the xterm grid; `title` is the pane's OSC title (or `null`).
 */
interface ScreenSnapshotWire {
  sessionId: string
  lines: string[]
  title: string | null
}

/**
 * Main's screen-derived dot for a pane (mirrors `ScreenStateMessage` in
 * `src/main/detect/screen-detect.ts`). `taskState: null` means "revert to the
 * legacy activity heuristic" — the recognized agent exited back to a plain shell.
 */
interface ScreenStateWire {
  sessionId: string
  taskState: TaskState | null
  /** The wire id of the CLI the pane is classified as, or `null` (T544: makes it Unmanaged). */
  agent: string | null
}

/**
 * A validated `contributes.themes` entry from an installed extension (T137).
 * Mirrors `ExtensionTheme` in `src/main/extensions/extension-manifest-core.ts` —
 * kept duplicated as the wire format so the renderer doesn't reach into
 * main-process modules. `id` is already namespaced (`ext-<extensionId>-<rawId>`),
 * so the renderer never needs to compute it.
 */
export interface ExtensionThemeWire {
  id: string
  rawId: string
  extensionId: string
  extensionLabel: string
  label: string
  dark: boolean
  tokens: {
    bg: string
    sidebar: string
    surface: string
    surface2: string
    border: string
    border2: string
    text: string
    text2: string
    text3: string
    text4: string
    textDisabled: string
    accent: string
    accentSoft: string
    accentLine: string
    accentInk: string
    green: string
    greenSoft: string
    red: string
    redSoft: string
    warning: string
    /**
     * T291 — badge-token grammar (design.md §2). Optional: an extension
     * manifest predates these four tokens, so absence is the norm, not an
     * error. `deriveOptionalTokens` (extension-themes.ts) alpha-blends them
     * from the theme's declared green/red/warning base when missing.
     */
    greenLine?: string
    redLine?: string
    warningSoft?: string
    warningLine?: string
    ansi: {
      black: string
      red: string
      green: string
      yellow: string
      blue: string
      magenta: string
      cyan: string
      white: string
      brightBlack: string
      brightRed: string
      brightGreen: string
      brightYellow: string
      brightBlue: string
      brightMagenta: string
      brightCyan: string
      brightWhite: string
    }
  }
}

/**
 * The builtin `SESSION_MODES` ∪ every installed extension's `contributes.modes`,
 * merged main-side (T138) — mirrors `extensions-loader.ts`'s `SessionModeWire`,
 * kept duplicated as the wire format so the renderer doesn't reach into
 * main-process modules. `labelKey` is set for builtins (the renderer resolves
 * it via `$t()`); `label` is set for extension modes (a plain, self-localizing
 * string, ADR-0002 §2). `FolderMenu.vue` no longer imports `session-modes.ts`
 * directly — this wire type + `modesList()`/`onModesChanged()` are the only
 * contract.
 */
export interface SessionModeWire {
  id: string
  labelKey?: string
  label?: string
  icon: string
  origin: 'builtin' | 'extension'
  extensionId?: string
  extensionLabel?: string
}

/**
 * Result returned by `window.api.sessionDelete()`. Mirrors `DeleteResult` in
 * `src/main/session-ops.ts`; kept duplicated as the wire format so the
 * renderer doesn't reach into main-process modules.
 *
 * `ok: true` means the file is gone (or was already gone — idempotent).
 * `ok: false` is reserved for hard validation / I/O failures; the renderer
 * surfaces `error` in a toast.
 */
interface SessionDeleteResult {
  ok: boolean
  error?: string
}

/** One transcript turn in a context digest (T38). Mirrors `SessionTurn` in main. */
export interface SessionDigestTurn {
  role: 'user' | 'assistant'
  text: string
}

/** Result of `window.api.sessionDigest()`. Mirrors `DigestResult` in `session-ops.ts`. */
interface SessionDigestResult {
  ok: boolean
  turns?: SessionDigestTurn[]
  error?: string
}

/**
 * Payload returned by every `userProjects:*` IPC. Always `{ projects,
 * hiddenPaths }` so the renderer can refresh both pieces of persisted
 * state from a single round-trip — see the IPC handlers in
 * `src/main/index.ts` that funnel through `toUserProjectsPayload`.
 */
export interface UserProjectsPayload {
  projects: UserProject[]
  hiddenPaths: string[]
}

// T581: wire types of the configurable "Open in editor" button.
export type { EditorSetting, OpenInEditorResult }

/**
 * On-disk settings schema (terminal-font-settings spec §5). Mirrors
 * `SettingsData` in `src/main/settings.ts`; duplicated here as the wire format
 * so the renderer store can import it without crossing into main-process code.
 * Keep both definitions in sync — see CLAUDE.md.
 */
export interface SettingsData {
  terminalFontSize: number
  uiZoom: number
  /** T581: which editor the folder menu's "Open in {editor}" launches. Absent = VS Code. */
  editor?: EditorSetting
  /** T807: the guided walk pane's text size step (0.9 / 1 / 1.15 / 1.3). Absent means 1. */
  walkTextScale?: number
}

// ---- Harnu MCP control server wire types (2026-06-25 design) ---------------
// The agent-drives-Harnu surface. Kept inline (the preload's self-documenting
// wire-contract convention) so the renderer never crosses into `src/main/mcp`.
// Mirrors `McpRendererApi` in `stores/command-dispatch.ts` (the renderer half)
// and the channels registered by `command-bridge-ipc.ts` / `confirm-resolver.ts`
// / `worktree-ipc.ts` / `mcp/server.ts`.

/** A correlated command pushed from main's CommandBridge — the renderer routes it and acks `requestId`. */
interface RendererCommandMessage {
  requestId: string
  command: string
  payload: unknown
}
/** `pty:sessionReady` payload: a spawned session's REPL is up (gates agent-prompt injection). */
interface SessionReadyWire {
  sessionKey: string
  ptyId: string
}
/** `folders:adopted` payload: a just-created worktree + its probed git meta (groups under its repo). */
type FolderAdoptedWire = { path: string; select?: boolean } & GitMeta
/** `folders:removed` payload. */
interface FolderRemovedWire {
  path: string
}
/** `markdown:changed` payload: a watched MarkdownPane's backing file changed on disk. */
export interface MarkdownChangedWire {
  path: string
}
/** `canvas:changed` payload: a watched DiagramPane's backing canvas changed on disk. */
export interface CanvasChangedWire {
  path: string
  /** Set when the change is a pane's own Save echoed to the OTHER panes on the file:
   *  the pane whose `writerId` this is ignores it (BUG-209). */
  writerId?: string
}
/** Live MCP server status for the Settings pane. */
export interface McpServerStatus {
  enabled: boolean
  port: number
  connected?: boolean
  /**
   * T93: whether Harnu auto-registers its MCP server into spawned `claude` sessions
   * (inject `--mcp-config` + `--allowedTools mcp__harnu`). Default ON; independent of
   * `enabled` (injection needs BOTH the server running AND this on).
   */
  autoRegister?: boolean
  /**
   * ADR-0004 / BUG-35 (D3): non-null only when this boot had to fall back to a
   * fresh ephemeral port because the previously-stored one was taken. Sessions
   * spawned before the restart cannot reach the new port and must be resumed.
   */
  portFallbackWarning?: string | null
}
/** One audited MCP tool call (mirrors `AuditRecord` in `mcp/audit-log.ts`). */
export interface McpAuditRecord {
  ts: number
  tool: string
  folder?: string
  verdict: string
  disclosedPayloadSummary?: string
  result?: string
}
/** One active mission grant, redacted for the UI (mirrors `GrantView` in `mcp/grant-registry.ts`). */
export interface McpGrantView {
  id: string
  goal: string
  /** Folder basenames (paths aliased). */
  folders: string[]
  dynamicFolders: string[]
  verbs: string[]
  budget: number
  spent: number
  remaining: number
  /** Epoch ms the grant expires. */
  expiresAt: number
  revoked: boolean
  /** Whether the grant can still auto-allow (not revoked/expired/exhausted). */
  live: boolean
}
/**
 * A held agent action awaiting the operator's Allow/Deny (disclosure payload).
 *
 * Wire reality (type-only mirror — see `mcp/confirm-core.ts` `ConfirmWire`, sent
 * verbatim on `mcp:confirm:pending` by `confirm-resolver.ts`): the gate parks a
 * `{ prompt, permissionMode, nonDefaultFlags, commands }` disclosure and the core
 * stamps the correlation `id` + the auto-deny `deadline` (epoch ms). There is no
 * `tool`/`folder`/`summary`/`flags` field on the wire — `prompt` already carries
 * the human-readable target (e.g. `MCP agent requests "create_session" in <folder>`).
 */
/**
 * One card's row in a `submit_manifest` confirm's checklist (T104 §2.1) —
 * type-only mirror of `mcp/confirm-core.ts`'s `ManifestCardDisclosure`, built
 * server-side from the on-disk card (never agent-supplied text).
 */
export interface McpManifestCardWire {
  slug: string
  title: string
  kind?: string
  complexity?: string
  substrate?: string
  model?: string
  effort?: string
  gaps: string[]
  prompt: string
  bodyHash: string
}

export interface McpConfirmPending {
  /** Correlation id minted by the confirm core; echoed back on respond. */
  id: string
  /** The effective prompt/target disclosed to the operator (verbatim). */
  prompt: string
  /** The resolved permission mode the agent would run under. */
  permissionMode: string
  /** Non-default boot flags being requested (empty array when none). */
  nonDefaultFlags: string[]
  /** Shell commands (sh -c) a create_worktree confirm will run, verbatim (empty when none). */
  commands: string[]
  /**
   * T61: when true, this create_worktree confirm offers agent-control inheritance —
   * the overlay renders an opt-out checkbox (default checked) whose state rides back
   * on `mcpConfirmRespond`'s `inheritWorktreeControl`.
   */
  worktreeInheritOffer?: boolean
  /**
   * T72: when true, this is an inheritance-DISCOVERY confirm — the agent tried to act
   * in a canonical `.claude/worktrees/*` worktree whose parent repo is already
   * allowed. The overlay renders a `'always' | 'once'` scope selector (default
   * `'once'`) whose choice rides back on `mcpConfirmRespond`'s `inheritScope`; the
   * parked Inbox row (no selector) resolves to `'once'` server-side.
   */
  inheritDiscoveryOffer?: boolean
  /**
   * T93: when true, this confirm offers "always allow this verb here" — the surface
   * renders a checkbox whose state rides back on `mcpConfirmRespond`'s `alwaysAllow`.
   * On Allow, the verb's `mcp__harnu__<verb>` rule is written to the folder's
   * `.claude/settings.local.json` so it runs without a confirm there from then on.
   */
  alwaysAllowOffer?: boolean
  /**
   * T93: the initial "always allow" checkbox state — checked for ordinary verbs,
   * unchecked for the dangerous ones (`create_worktree`/`spawn_terminal`). Only
   * meaningful when `alwaysAllowOffer` is true.
   */
  alwaysAllowDefault?: boolean
  /**
   * T104: for a `submit_manifest` confirm, the per-card checklist — the PRIMARY
   * content of this disclosure (not an extra like the checkboxes above). The
   * overlay/row renders one checkbox per entry (default ALL checked); the
   * checked slugs ride back on `mcpConfirmRespond`'s `manifestSelectedSlugs`.
   */
  manifestCards?: McpManifestCardWire[]
  /** T104: the whole-batch cost-estimate note ("no history yet" until T47 lands). */
  manifestCostNote?: string
  /** Epoch ms at which this confirm fails closed (PARK_TTL) if unanswered. */
  deadline: number
  /**
   * Render hint (T44 S4): `modal` → show the fast confirm overlay (window was
   * focused); `parked` → show a row in the Approval Inbox + chime + OS attention
   * (window was not focused).
   */
  mode: 'modal' | 'parked'
}

/**
 * T697: IPC events run their callbacks on the renderer's main thread, and the browser's long-task API
 * does not report tasks started that way. Each callback is timed here, in the preload, and the stall
 * monitor asks (`monitorOwnerHint`) which channel overlapped a stall it caught with its heartbeat.
 * A channel such as `pty:data:<id>` is named without its id: `event:pty:data`.
 */
const eventSpans = createSpanRing()
function ownedEvent<A extends unknown[]>(
  channel: string,
  fn: (...a: A) => void
): (...a: A) => void {
  const owner = `event:${channel.split(':').slice(0, 2).join(':')}`
  return (...args: A): void => {
    const start = performance.now()
    try {
      fn(...args)
    } finally {
      eventSpans.record(owner, 'event', start, performance.now())
    }
  }
}

/**
 * Build a typed `on*` subscription helper for a single watcher channel.
 * Returns an unsubscribe function so callers can clean up in `onUnmounted`
 * (or any other lifecycle hook). Captures the wrapped handler so the same
 * function reference is passed to `ipcRenderer.off`.
 */
function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = ownedEvent(channel, (_e: unknown, payload: T): void => cb(payload))
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.off(channel, handler)
}

const api = {
  ptyCreate: async (opts: PtyCreateOpts): Promise<string> => {
    ptyCreates++
    let id: string | undefined
    try {
      id = (await ipcRenderer.invoke('pty:create', opts)) as string
      return id
    } finally {
      ptyCreateAnswered(id)
    }
  },
  /**
   * `operator`: true for an operator key (`lib/key-provenance.ts`), never for a paste, a program's
   * query reply or a write of the app's own. Main then sends that PTY's echo without the coalesce.
   */
  ptyWrite: (id: string, data: string, operator?: boolean): void =>
    ptyLink.write(id, data, operator === true),
  ptyResize: (id: string, cols: number, rows: number): void => ptyLink.resize(id, cols, rows),
  ptyDestroy: (id: string): void => {
    ptyDataListeners.delete(id)
    ptyExitListeners.delete(id)
    ptyExits.delete(id)
    ptyLink.forget(id)
    settlePtyId(id)
    ipcRenderer.send('pty:destroy', id)
  },
  /**
   * BUG-69: park a session — kill + flag + broadcast `pty:hibernated`, all in
   * one main-side transaction (`hibernateSession`). Replaces the old two-call
   * `ptyDestroy` + `monitorPark` dance, which could flag a session parked
   * without ever disposing its renderer terminal.
   */
  ptyPark: (sessionKey: string): Promise<void> => ipcRenderer.invoke('pty:park', sessionKey),
  ptyPauseFlow: (id: string): void => ptyLink.pause(id),
  ptyResumeFlow: (id: string): void => ptyLink.resume(id),
  /** Whether hidden terminals get no output in this run (S-5b; false only with `HARNU_PTY_HIDE=0`). */
  ptyHideEnabled: ptyHideEnabled(process.env),
  /** Stop sending these PTYs' output to this window; only a reveal turns one on again. */
  ptySetDelivery: (hidden: string[]): void => ptyLink.setDelivery(hidden),
  /** Ask for what a PTY printed after `fromSeq` and turn its delivery on; returns the request. */
  ptyReveal: (id: string, fromSeq: number | 'none' | 'live'): number => ptyLink.reveal(id, fromSeq),
  onPtyRevealed: (id: string, cb: (answer: RevealAnswer) => void): (() => void) => {
    let set = ptyRevealedListeners.get(id)
    if (!set) ptyRevealedListeners.set(id, (set = new Set()))
    set.add(cb)
    return () => {
      set.delete(cb)
      if (set.size === 0) ptyRevealedListeners.delete(id)
    }
  },
  /** The data port was lost: a reveal sent on it gets no answer. */
  onPtyRouteDropped: (cb: () => void): (() => void) => {
    ptyRouteListeners.add(cb)
    return () => void ptyRouteListeners.delete(cb)
  },
  /** The theme's colours and the cell size, which the PTY host's screen models report. */
  ptyTheme: (looks: {
    colors: Record<string, string | undefined>
    cell?: { width: number; height: number }
  }): void => ipcRenderer.send('pty:theme', looks),
  /**
   * Tell the main process to move a session's pty-index binding from one
   * logical key to another — used when a synthetic session migrates to its
   * real uuid. Keeps the main-side dedup (I1) correct across the migration.
   */
  ptyRekey: (fromKey: string, toKey: string): void => ipcRenderer.send('pty:rekey', fromKey, toKey),
  /**
   * Tell main the operator just selected this session (T119). Feeds the hibernation LRU's
   * focus axis and marks the one session the policy may never park.
   */
  ptyTouchFocus: (sessionKey: string): void => ipcRenderer.send('pty:touchFocus', sessionKey),
  /** Tell main every session on screen (tabs shell S-2): it never parks one of them. */
  ptySetOnScreen: (sessionKeys: string[]): void =>
    ipcRenderer.send('pty:setOnScreen', [...sessionKeys]),
  /** Enumerate the live Claude PTYs so the renderer can re-adopt them on mount (I4). */
  ptyListLive: (): Promise<LivePty[]> => ipcRenderer.invoke('pty:list'),
  /** Every live PTY's id, agent and helper terminals included. */
  ptyIds: (): Promise<string[]> => ipcRenderer.invoke('pty:ids'),
  /** Drain + snapshot a PTY's scrollback ring buffer for re-adoption replay (I4). */
  ptyReplay: (ptyId: string): Promise<PtyReplay> => ipcRenderer.invoke('pty:replay', ptyId),
  /** Snapshot a PTY's scrollback by sessionKey (Fleet status board last-line). */
  ptyReplayForSession: (sessionKey: string): Promise<PtyReplay> =>
    ipcRenderer.invoke('pty:replayForSession', sessionKey),
  /**
   * T474: what main knows about an agent terminal — whether its PTY already ended, and the
   * tail of its output if so. Asked right after subscribing to the PTY's exit, so an exit that
   * happened before the pane landed is never lost.
   */
  terminalStatus: (terminalId: string): Promise<TerminalStatus> =>
    ipcRenderer.invoke('terminal:status', terminalId),
  /** T474: main owns teardown — kill the terminal's PTY whether or not its pane ever mounted. */
  terminalClose: (terminalId: string): Promise<boolean> =>
    ipcRenderer.invoke('terminal:close', terminalId),
  /**
   * T474 B7: the operator's Disconnect — permanent, stops agent reads AND writes on this
   * terminal; the PTY keeps running. Resolves false for an unknown terminal. There is no
   * reconnect. (The pane's button is unit U1's.)
   */
  terminalDisconnect: (terminalId: string): Promise<boolean> =>
    ipcRenderer.invoke('terminal:disconnect', terminalId),
  /**
   * T474 U1: what the pane's connection chip renders for a terminal — origin, owner, whether it
   * was disconnected or exited, and whether an agent holds a write lease. Null for an unknown id.
   */
  terminalChip: (terminalId: string): Promise<TerminalChipState | null> =>
    ipcRenderer.invoke('terminal:chip', terminalId),
  /**
   * T474 U1: a terminal's write lease was granted or ended — re-read its chip. Main sends it from
   * the lease table, so a lease that ends with no agent activity still clears the pane chip.
   */
  onTerminalChipChanged: (cb: (e: { terminalId: string }) => void): (() => void) =>
    subscribe('terminal:chipChanged', cb),
  /**
   * T474 B7: an agent read or typed into a terminal — coalesced by main to one event per
   * terminal per 250 ms. Feeds the pane chip's live signal (unit U1).
   */
  onTerminalActivity: (
    cb: (e: { terminalId: string; kind: 'read' | 'write'; at: number }) => void
  ): (() => void) => subscribe('terminal:activity', cb),
  /** T474: this terminal's renderer xterm was disposed (the PTY stays alive). */
  terminalXtermGone: (terminalId: string): void =>
    ipcRenderer.send('terminal:xtermGone', terminalId),
  /** The PTY host's notices, live; `ptyHostState` answers for the ones raised before this. */
  onPtyHostEvent: (cb: (event: PtyHostEvent) => void): (() => void) =>
    subscribe('pty:hostEvent', cb),
  ptyHostState: (): Promise<{ notices: PtyHostNotice[]; recovered: number }> =>
    ipcRenderer.invoke('pty:hostState'),
  ptyHostNoticeShown: (seq: number): void => ipcRenderer.send('pty:hostNoticeShown', seq),
  onPtyData: (id: string, cb: (data: string, seq: number) => void): (() => void) => {
    let set = ptyDataListeners.get(id)
    if (!set) {
      set = new Set()
      ptyDataListeners.set(id, set)
    }
    set.add(cb)
    const kept = keptPtyEvents.get(id)?.data.slice()
    if (kept?.length) {
      // Ahead of any later event: a microtask runs before the next message from main.
      queueMicrotask(() => {
        for (const chunk of kept) {
          if (!ptyDataListeners.get(id)?.has(cb)) return
          cb(chunk.data, chunk.seq)
        }
      })
    }
    return () => {
      const s = ptyDataListeners.get(id)
      if (!s) return
      s.delete(cb)
      if (s.size === 0) ptyDataListeners.delete(id)
    }
  },
  onPtyExit: (id: string, cb: (evt: PtyExitEvent) => void): (() => void) => {
    let set = ptyExitListeners.get(id)
    if (!set) {
      set = new Set()
      ptyExitListeners.set(id, set)
    }
    set.add(cb)
    const ended = ptyExits.get(id) ?? keptPtyEvents.get(id)?.exit
    if (ended) {
      queueMicrotask(() => {
        if (ptyExitListeners.get(id)?.has(cb)) cb(ended)
      })
    }
    return () => {
      const s = ptyExitListeners.get(id)
      if (!s) return
      s.delete(cb)
      if (s.size === 0) ptyExitListeners.delete(id)
    }
  },
  /** Toggle the main window's fullscreen state (B-3). No app control calls it since the Topbar went (tabs shell S-10). */
  windowToggleFullscreen: (): Promise<void> => ipcRenderer.invoke('window:toggleFullscreen'),
  /**
   * Open a URL in the OS default browser via `shell.openExternal`, bypassing
   * `window.open()` (and thus `setWindowOpenHandler`) entirely. Used by
   * xterm.js WebLinksAddon handlers so clicked terminal links actually open.
   * The main process validates the protocol (http/https/mailto) before
   * calling `shell.openExternal` — never trust this to be pre-validated.
   */
  shellOpenExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),
  /**
   * Open the native directory picker (Electron's `showOpenDialog` with the
   * `openDirectory` property). Resolves with `{ path: null }` if the user
   * cancels — never throws.
   */
  dialogOpenDirectory: (): Promise<{ path: string | null }> =>
    ipcRenderer.invoke('dialog:openDirectory'),

  // ---- Open in external app (folder menu) ----------------------------------
  // `openPath` reveals a folder in the OS file manager (resolves with '' on
  // success, or an error message string). `openInEditor` (T581) launches the editor
  // configured in Settings: a GUI editor is spawned detached, a terminal editor is
  // resolved and handed back as `{ cmd, args }` for the renderer to run in a shell
  // pane. It never rejects, so a missing binary degrades gracefully into a typed
  // `{ ok: false, code }` the renderer turns into a toast.
  openPath: (path: string): Promise<string> => ipcRenderer.invoke('external:openPath', path),
  // Reveal a file highlighted in the OS file manager (T46 — Pasted-images "Reveal").
  showItemInFolder: (path: string): Promise<string> =>
    ipcRenderer.invoke('external:showItemInFolder', path),
  // T45: pull + pin the folder Harnu was launched with (`harnu .`), if any.
  cliOpenPending: (): Promise<void> => ipcRenderer.invoke('cli:openPending'),
  /**
   * Dev only (guided walks, S-2): open a walk from the app itself, as `walk_open` does for a session. The
   * main side registers the handler only outside a packaged build, so in a release this rejects.
   */
  walkDevOpen: (args: { folder: string; script: unknown; sessionId?: string }): Promise<unknown> =>
    ipcRenderer.invoke('walk:dev-open', args),
  /** Dev only (S-3): the agent's `walk_report` / `walk_extend` from the app itself, for captures and smoke cases. */
  walkDevCall: (args: {
    folder: string
    verb: 'report' | 'extend'
    args: Record<string, unknown>
  }): Promise<unknown> => ipcRenderer.invoke('walk:dev-call', args),
  /**
   * Guided walks (S-3): the walk pane's channels. The pane reads a run (`walkLoad`), applies the operator's
   * outcomes (`walkOperate`), keeps its own ticks, saves a pasted screenshot inside the run's folder and opens
   * links. None is a verb: nothing here runs a command or settles a criterion.
   */
  walkLoad: (a: {
    folder: string
    walkId: string
    runId: string
  }): Promise<WalkLoad | WalkIpcError> => ipcRenderer.invoke('walk:load', a),
  walkWatch: (a: { folder: string; walkId: string; on: boolean }): Promise<boolean> =>
    ipcRenderer.invoke('walk:watch', a),
  walkOperate: (a: {
    folder: string
    walkId: string
    runId: string
    op: string
    line?: string
    shot?: string
    checkId?: string
    /** Dev only: the wait of D-7 the pane shows (main ignores it in a packaged build). */
    waitMs?: number
  }): Promise<{ ok: true; sent: string[]; load: WalkLoad | WalkIpcError } | WalkIpcError> =>
    ipcRenderer.invoke('walk:operate', a),
  walkTick: (a: {
    folder: string
    walkId: string
    runId: string
    checkId: string
    ticked?: string[]
  }): Promise<{ ok: true; tick: WalkTick } | WalkIpcError> => ipcRenderer.invoke('walk:tick', a),
  walkSaveShot: (a: {
    folder: string
    walkId: string
    runId: string
    data: Uint8Array
  }): Promise<{ ok: true; path: string; name: string } | WalkIpcError> =>
    ipcRenderer.invoke('walk:save-shot', a),
  walkScanLine: (text: string): Promise<boolean> => ipcRenderer.invoke('walk:scan-line', { text }),
  walkResolvePr: (a: { folder: string; number: number }): Promise<{ ok: boolean; url?: string }> =>
    ipcRenderer.invoke('walk:resolve-pr', a),
  walkReplay: (a: { folder: string }): Promise<{ delivered: number; pending: number }> =>
    ipcRenderer.invoke('walk:replay', a),
  walkRerunSaved: (a: {
    folder: string
    newWalkId: string
    newRunId: string
    savedWalkId: string
  }): Promise<{ ok: true; walkId: string; runId: string; n: number } | WalkIpcError> =>
    ipcRenderer.invoke('walk:rerun-saved', a),
  walkDiscardReady: (a: {
    folder: string
    walkId: string
    runId: string
  }): Promise<{ ok: true } | WalkIpcError> => ipcRenderer.invoke('walk:discard-ready', a),
  /** Guided walks S-4: the library of the repo's walks, newest run first. */
  walkList: (a: { folder: string }): Promise<{ ok: true; walks: LibraryEntry[] } | WalkIpcError> =>
    ipcRenderer.invoke('walk:list', a),
  /** Re-run a walk: a fresh run n + 1, or the live run when one is live (`kind: 'live'`). */
  walkRerun: (a: {
    folder: string
    walkId: string
  }): Promise<
    | { ok: true; walkId: string; runId: string; n: number; kind: 'rerun' | 'reused' | 'live' }
    | WalkIpcError
  > => ipcRenderer.invoke('walk:rerun', a),
  /**
   * "Test it" in the Mission dropdown (S-7): focus the source's live run (`focus`), send the request to the
   * mission's leader (`sent`) or start a session handed the summary and the source (`started`, D-4).
   */
  walkRequest: (a: {
    folder: string
    source:
      | { kind: 'step'; missionId: string; stepId: string }
      | { kind: 'milestone'; missionId: string; milestoneId: string }
      | { kind: 'mission'; missionId: string }
  }): Promise<
    | { ok: true; action: 'focus'; walkId: string; runId: string }
    | { ok: true; action: 'sent'; sessionId: string; woke: boolean }
    | { ok: true; action: 'started'; sessionId: string }
    | WalkIpcError
  > => ipcRenderer.invoke('walk:request', a),
  /** Delete a walk and its runs (the pane asked first). */
  walkDelete: (a: {
    folder: string
    walkId: string
  }): Promise<{ ok: true; wasLive: boolean; runs: number } | WalkIpcError> =>
    ipcRenderer.invoke('walk:delete', a),
  /** Export a walk (a run of it) as Markdown into the walk's own folder; the path comes back. */
  walkExport: (a: { folder: string; walkId: string; runId?: string }): Promise<ExportResult> =>
    ipcRenderer.invoke('walk:export', a),
  /** A session opened a walk (`walk_open`): the renderer shows the pane, then answers with `walkOpened`. */
  onWalkOpen: (
    cb: (p: { reqId: string; folder: string; walkId: string; runId: string }) => void
  ): (() => void) => subscribe('walk:open', cb),
  walkOpened: (p: { reqId: string; paneId: string | null }): void =>
    ipcRenderer.send('walk:opened', p),
  /** A verb (`walk_report`, `walk_extend`) wrote a walk the pane may be showing. */
  onWalkChanged: (cb: (p: { folder: string; walkId: string }) => void): (() => void) =>
    subscribe('walk:changed', cb),
  openInEditor: (path: string): Promise<OpenInEditorResult> =>
    ipcRenderer.invoke('external:openInEditor', path),
  // The folder's `origin` as its github.com `/pulls` URL, `null` when git answered
  // there is no GitHub origin, or `undefined` when the read failed (a timeout).
  // The folder menu disables its row on either. Never rejects.
  githubPullsUrl: (path: string): Promise<string | null | undefined> =>
    ipcRenderer.invoke('external:githubPullsUrl', path),

  // ---- Pasted-images gallery -----------------------------------------------
  // Read-only window over ~/.claude/image-cache/<uuid>/. `list` returns the
  // entries (path built in main); `read` returns a base64 data URL for one
  // thumbnail; `copy` writes the PNG to the OS clipboard. Open/Reveal reuse
  // `openPath` / `settingsReveal` above — no new channel for those.
  imageCacheList: (uuid: string): Promise<ImageEntry[]> =>
    ipcRenderer.invoke('imageCache:list', uuid),
  imageCacheRead: (uuid: string, name: string): Promise<string> =>
    ipcRenderer.invoke('imageCache:read', { uuid, name }),
  imageCacheCopy: (uuid: string, name: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('imageCache:copy', { uuid, name }),

  // ---- Links shelf (T617) ----------------------------------------------------
  // Read-only window over the http(s) links a session's transcript holds (user + assistant text
  // only). `uuid` / `folder` are lookup keys into the sessions main already knows — never a path.
  // Open / Copy reuse `shellOpenExternal` / the clipboard; Reference writes to the live PTY.
  sessionLinksList: (uuid: string): Promise<SessionLink[]> =>
    ipcRenderer.invoke('sessionLinks:session', uuid),
  sessionLinksFolder: (folder: string): Promise<FolderLinkGroup[]> =>
    ipcRenderer.invoke('sessionLinks:folder', folder),

  // ---- Claude model + watcher ----------------------------------------------
  /**
   * Folder-first model load (spec 2026-06-11). Kicks off the initial scan of
   * `~/.claude/projects/` and (on the first call) starts the chokidar watcher.
   * Returns the per-cwd `FolderEntry[]` the sidebar consumes synchronously —
   * subsequent diffs flow via the `on*` subscriptions below.
   */
  foldersLoad: (): Promise<FolderEntry[]> => ipcRenderer.invoke('folders:load'),

  /**
   * Manual rescan (BUG-55 spec §3.2): the escape hatch for any watcher gap —
   * a session move the watcher missed, a burst it dropped — without a full
   * app restart. Forces a fresh disk scan and returns it the same shape as
   * {@link foldersLoad}; the caller reconciles it into the store.
   */
  rescan: (): Promise<FolderEntry[]> => ipcRenderer.invoke('claude:rescan'),

  /**
   * Probe additive git metadata (branch / repoId / isMainWorktree) for a batch
   * of folder paths. Powers folder-first repo grouping for pinned placeholder
   * folders (T70A): the store calls it at pin time (to persist the meta onto the
   * `projects.json` record) and on reload (to backfill records saved before
   * pin-time probing existed). Each result is keyed by the INPUT path; a folder
   * outside a repo simply comes back with no git fields.
   */
  probeGit: (paths: string[]): Promise<Array<{ path: string } & GitMeta>> =>
    ipcRenderer.invoke('git:probe', paths),

  /**
   * Create a subfolder `name` inside `parentPath` (recursive mkdir) and return
   * its normalized absolute path (T69 — FolderMenu "New folder…"). Rejects on an
   * invalid name (traversal / absolute), a missing parent, or a file already
   * occupying the target. Idempotent for an existing directory.
   */
  foldersCreateSubfolder: (parentPath: string, name: string): Promise<string> =>
    ipcRenderer.invoke('folders:createSubfolder', { parentPath, name }),
  /**
   * Recursively enumerate the directories under `rootPath` (T69 — FolderMenu
   * "Open subfolder…"): bounded depth, skipping node_modules/.git/vendor/dist/
   * target + dot-dirs, capped at 2000 rows (`truncated` flags the cap).
   */
  foldersListSubfolders: (rootPath: string): Promise<SubfolderScan> =>
    ipcRenderer.invoke('folders:listSubfolders', { rootPath }),
  /**
   * Enumerate the DIRECT child directories of `dirPath` — one level only (T73's
   * lazy "Open subfolder" tree, read a level per chevron-expand). Same ignore
   * list; each row carries `hasChildren` so the picker knows whether to draw an
   * expand chevron. Capped per level (`truncated` flags it).
   */
  foldersListChildFolders: (dirPath: string): Promise<ChildFolderScan> =>
    ipcRenderer.invoke('folders:listChildFolders', { dirPath }),
  /**
   * Explorer tree (Cluster C): lazily list one directory's immediate children
   * (files + folders), CONFINED to `root` and respecting `.gitignore`. `dir`
   * must resolve within `root` or the result carries `error: 'out-of-root'`.
   * Directories sort first, then files, each alpha; capped (`truncated` flags
   * the cap). Read-only — never mutates the filesystem.
   */
  explorerListDir: (root: string, dir: string): Promise<ExplorerListing> =>
    ipcRenderer.invoke('explorer:listDir', { root, dir }),
  /**
   * Explorer search (Cluster F): RECURSIVE, project-wide file finder confined to
   * `root`, respecting `.gitignore` (gitignored + `.git` dirs are pruned during
   * descent — `node_modules` is never walked). `query` is matched case-insensitive
   * against each entry's path relative to `root` (contiguous substring preferred,
   * subsequence as fallback). Files AND dirs match. A query under 2 chars returns
   * `{ entries: [] }`; results are capped (`truncated` flags the cap). Read-only.
   */
  explorerSearch: (root: string, query: string): Promise<ExplorerSearchResult> =>
    ipcRenderer.invoke('explorer:search', { root, query }),
  /**
   * Explorer resolve: turn path tokens read off a terminal line into real
   * entries. A candidate survives only if it EXISTS, is INSIDE `root`, and is
   * NOT gitignored (so a link always matches something the tree can reveal).
   * Relative candidates resolve against `cwd`, a leading `~` against $HOME.
   * Input is capped at 32 candidates. Read-only.
   */
  explorerResolve: (root: string, cwd: string, candidates: string[]): Promise<ResolvedPath[]> =>
    ipcRenderer.invoke('explorer:resolve', { root, cwd, candidates }),
  /**
   * Hover-triggered per-folder git status (T52 Slice 3 — FolderPreview's
   * expensive fields): dirty count + ahead/behind vs upstream. Throttled + cached
   * in main, never throws — a non-repo / no-upstream folder returns `null` fields.
   */
  foldersGitStatus: (folderPath: string): Promise<FolderGitStatus> =>
    ipcRenderer.invoke('folders:gitStatus', { folderPath }),

  // Resolve the absolute path of a dropped `File` (sidebar drag-to-pin).
  // `File.path` was removed in Electron 32+, so the renderer must go through
  // `webUtils.getPathForFile` exposed here.
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),

  // ---- User-intent folder persistence (U-2.2) ------------------------------
  // The renderer calls `userProjectsList()` alongside `foldersLoad()` at store
  // init and merges the two streams so user-added folders survive across
  // launches even before Claude writes a `sessions-index.json` for them.
  // `userProjectsAdd` is upsert-by-normalized-path (see user-projects.ts),
  // so calling it twice with the same path replaces the existing entry —
  // useful for refreshing the saved worktree snapshot. `userProjectsRemove`
  // is idempotent (no-op when the path is absent).
  userProjectsList: (): Promise<UserProjectsPayload> => ipcRenderer.invoke('userProjects:list'),
  userProjectsAdd: (entry: UserProject): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:add', entry),
  userProjectsRemove: (targetPath: string): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:remove', targetPath),
  /**
   * Mark a folder as hidden from the sidebar by absolute path. The
   * `hiddenPaths` returned in the payload is the new persisted state — the
   * renderer should mirror it directly. Idempotent: hiding a hidden path
   * returns the unchanged list.
   */
  userProjectsHide: (targetPath: string): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:hide', targetPath),
  /** Companion to `userProjectsHide`. Idempotent. */
  userProjectsUnhide: (targetPath: string): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:unhide', targetPath),
  /**
   * T661: main pushes the FULL hidden list after the `hide_folder` MCP verb changed it (the menu
   * actions above never trigger it: their IPC response already carries the new list).
   */
  onUserProjectsHiddenChanged: (cb: (p: { hiddenPaths: string[] }) => void): (() => void) =>
    subscribe('userProjects:hiddenChanged', cb),

  // ---- Helpers (split layout) persistence (F2) -----------------------------
  // Per-worktree helper-pane state lives in `<userData>/helpers.json` (see
  // `src/main/helpers-store.ts`). The renderer hydrates on worktree-switch
  // and pushes the full state on debounced mutations (resize drag, add/
  // remove/promote helper). `helpersRemoveWorktree` is the explicit cascade
  // hook for the user-projects remove flow (F12).
  helpersGet: (args: { worktreePath: string }): Promise<WorktreeHelperState | null> =>
    ipcRenderer.invoke('helpers:get', args),

  helpersSet: (args: { worktreePath: string; state: WorktreeHelperState }): Promise<void> =>
    ipcRenderer.invoke('helpers:set', args),

  helpersRemoveWorktree: (args: { worktreePath: string }): Promise<void> =>
    ipcRenderer.invoke('helpers:removeWorktree', args),

  // ---- Tab layouts (tabs shell S-1, ADR 0027) ---------------------------------
  // One layout per folder in `<userData>/tab-layouts.json` (`src/main/tab-layouts-store.ts`). The renderer owns it:
  // it reads a folder's layout once and repairs it (`lib/tab-layout.ts`), then sends every new layout at once (fire
  // and forget); main batches the disk writes and flushes at quit.
  tabLayoutsGet: (folder: string): Promise<unknown> => ipcRenderer.invoke('tabLayouts:get', folder),
  tabLayoutsSet: (folder: string, layout: unknown): void =>
    ipcRenderer.send('tabLayouts:set', { folder, layout }),
  // The folders whose layout main dropped (they left Harnu): the renderer forgets them too.
  onTabLayoutsRemoved: (cb: (folders: string[]) => void): (() => void) =>
    subscribe('tabLayouts:removed', cb),

  // ---- Session archive (T655) -----------------------------------------------
  // The archived-session set lives in the main process (`<userData>/archived-sessions.json`),
  // so the `archive_session` MCP verb works with the window closed. The renderer hydrates
  // from `sessionArchiveGet`, writes menu actions through `sessionArchiveSet`, sends its old
  // `localStorage` ids ONCE to `sessionArchiveImportLegacy` (main ignores every later call),
  // and gets the full set pushed on `onSessionArchiveChanged` after any write, the verb's too.
  sessionArchiveGet: (): Promise<{ ids: string[]; legacyImported: boolean }> =>
    ipcRenderer.invoke('sessionArchive:get'),
  sessionArchiveSet: (
    sessionIds: string[],
    archived: boolean
  ): Promise<{ ok: boolean; ids?: string[] }> =>
    ipcRenderer.invoke('sessionArchive:set', { sessionIds, archived }),
  sessionArchiveImportLegacy: (
    sessionIds: string[]
  ): Promise<{ ok: boolean; imported?: boolean; ids?: string[] }> =>
    ipcRenderer.invoke('sessionArchive:importLegacy', { sessionIds }),
  onSessionArchiveChanged: (cb: (p: { ids: string[] }) => void): (() => void) =>
    subscribe('sessionArchive:changed', cb),

  /**
   * Delete a session's JSONL transcript from disk and, best-effort, remove its
   * entry from the parent project's `sessions-index.json` (if present). The
   * watcher fires `claude:session:removed` once the file is unlinked, which
   * the renderer's existing subscription consumes — no extra plumbing here.
   *
   * Returns `{ ok, error? }`. The `ok: false` path is reserved for hard
   * failures (validation, EACCES, …); already-deleted files return `ok: true`
   * so the operation is idempotent from the caller's perspective.
   */
  sessionDelete: (sessionId: string, fullPath: string): Promise<SessionDeleteResult> =>
    ipcRenderer.invoke('session:delete', { sessionId, fullPath }),
  // T38: read a session's transcript tail (for the "Copy context digest" action).
  sessionDigest: (fullPath: string, turns?: number): Promise<SessionDigestResult> =>
    ipcRenderer.invoke('session:digest', { fullPath, turns }),

  // T74: read a markdown file for the viewer pane, confined to the known Harnu
  // folders. `base` (optional) resolves a relative link from an already-open
  // document against its directory; the FINAL path is re-confined in main.
  markdownRead: (path: string, base?: string): Promise<MarkdownReadResult> =>
    ipcRenderer.invoke('markdown:read', { path, base }),

  // T74 phase 2: write a markdown file for the editor / "New markdown" flow,
  // confined to the SAME known Harnu folders + extension allowlist + size cap as
  // the reader (atomic tmp+rename). Resolves the `{ ok, path, bytes }` envelope
  // (or `{ ok:false, code, error }`); a path outside the roots is refused here.
  markdownWrite: (path: string, content: string): Promise<MarkdownWriteResult> =>
    ipcRenderer.invoke('markdown:write', { path, content }),
  // Paste / drop an image into a markdown file: the bytes land in `assets/` next to the file
  // (same confinement as the writer) and the relative `src` comes back for the editor to insert.
  markdownAttachImage: (
    path: string,
    mime: string,
    bytes: Uint8Array
  ): Promise<MarkdownAttachResult> =>
    ipcRenderer.invoke('markdown:attachImage', { path, mime, bytes }),
  // Quick notes: list a repo's daily notes (newest first), and resolve one — today's
  // (created with its header on first open) when `date` is omitted, else an existing day.
  notesList: (
    folder: string
  ): Promise<
    | { ok: true; notesDir: string; today: string; notes: NoteEntry[] }
    | { ok: false; code: NotesErrorCode }
  > => ipcRenderer.invoke('notes:list', { folder }),
  notesOpen: (
    folder: string,
    date?: string
  ): Promise<
    { ok: true; filePath: string; created: boolean } | { ok: false; code: NotesErrorCode }
  > => ipcRenderer.invoke('notes:open', { folder, date }),
  // Quick notes: the renderer's labels of markdown panes holding unsaved edits, pushed on
  // every change so main's quit guard can name what a quit would lose.
  unsavedDraftsSet: (files: string[]): void => ipcRenderer.send('unsavedDrafts:set', files),
  // T171: register/unregister a MarkdownPane's live-reload watch for its backing
  // file. Ref-counted in main (multiple panes on the same path share one watcher).
  markdownWatchStart: (path: string): Promise<void> =>
    ipcRenderer.invoke('markdown:watchStart', { path }),
  markdownWatchStop: (path: string): Promise<void> =>
    ipcRenderer.invoke('markdown:watchStop', { path }),

  // T218 U1: read a `*.capycanvas.json` document, confined to the known Harnu
  // folders. Resolves the validated + label-normalized document, or a
  // `{ ok:false, code, error }` steer — a bad path is REFUSED, never clamped.
  canvasRead: (path: string, base?: string): Promise<CanvasReadResult> =>
    ipcRenderer.invoke('canvas:read', { path, base }),
  // T218 U1: write a canvas document (the pane's explicit Save). Main validates
  // the payload again before any byte lands and writes atomically, so a Save
  // that fails validation writes nothing at all.
  // `writerId` identifies the saving pane so a second pane on the same file hears the Save.
  canvasWrite: (path: string, doc: unknown, writerId?: string): Promise<CanvasWriteResult> =>
    ipcRenderer.invoke('canvas:write', { path, doc, writerId }),
  // T218 U6: externalise pasted/dropped image bytes into the canvas's `assets/`
  // sibling dir and resolve the RELATIVE `assets/<file>` paths to store on the
  // nodes (spec §4.6 — image bytes never enter the canvas file). Runs through
  // the same server-side pipeline `draw_canvas` uses; the destination filename
  // is generated in main, never sent from here.
  canvasAttachAssets: (path: string, images: CanvasAttachInput[]): Promise<CanvasAttachResult> =>
    ipcRenderer.invoke('canvas:attachAssets', { path, images }),
  // T218 U1: register/unregister a DiagramPane's live-reload watch. Ref-counted
  // in main (multiple panes on the same path share one watcher). Resolves only
  // once the file is actually being watched — the pane reads after that (BUG-210).
  // `paneId` (the pane's `writerId`) lets main tell whether a Save echo has other listeners.
  canvasWatchStart: (path: string, paneId?: string): Promise<void> =>
    ipcRenderer.invoke('canvas:watchStart', { path, paneId }),
  canvasWatchStop: (path: string, paneId?: string): Promise<void> =>
    ipcRenderer.invoke('canvas:watchStop', { path, paneId }),
  // T87: probe a git folder for a WORKTREE.md creator — resolves the repo root,
  // reports whether a manifest already exists, and returns the deterministic
  // findings (lockfile/.env/node_modules/default branch) that drive the template.
  worktreeMdProbe: (folderPath: string): Promise<WorktreeMdProbeResult> =>
    ipcRenderer.invoke('worktreeMd:probe', { folderPath }),
  // T87: create the manifest PROPOSAL (idempotent — an existing manifest is opened,
  // never overwritten). Writes the heuristic template at the repo root; the human
  // reviews it in the markdown pane and commits. Harnu never executes it.
  worktreeMdCreate: (folderPath: string): Promise<WorktreeMdCreateResult> =>
    ipcRenderer.invoke('worktreeMd:create', { folderPath }),
  // T79 S3: read a repo's project memory (hot/decisions/timeline) for the memory
  // UI, resolved to the repo's shared `.harnu/memory/` and confined to the known
  // Harnu folders. Reads never scaffold — an absent memory returns `exists:false`.
  memoryRead: (folder: string): Promise<MemoryReadResult> =>
    ipcRenderer.invoke('memory:read', { folder }),
  // Memory safe store S-3: a memory's history, and bringing a page or all of it back.
  memoryHistoryStatus: (scope: MemoryScope): Promise<HistoryStatusResult> =>
    ipcRenderer.invoke('memoryHistory:status', scope),
  memoryHistoryList: (
    scope: MemoryScope,
    opts: { page?: string; cursor?: string } = {}
  ): Promise<HistoryListResult> => ipcRenderer.invoke('memoryHistory:list', { ...opts, ...scope }),
  memoryHistoryRestorePage: (
    scope: MemoryScope,
    change: { commit: string; page: string; confirm?: string }
  ): Promise<RestorePageResult> =>
    ipcRenderer.invoke('memoryHistory:restorePage', { ...change, ...scope }),
  memoryHistoryRestoreMemory: (
    scope: MemoryScope,
    confirm?: string
  ): Promise<RestoreMemoryResult> =>
    ipcRenderer.invoke('memoryHistory:restoreMemory', { ...scope, confirm }),
  memoryHistoryAcceptRemoval: (scope: MemoryScope, token?: string): Promise<AcceptRemovalResult> =>
    ipcRenderer.invoke('memoryHistory:acceptRemoval', { ...scope, token }),
  // Memory safe store S-5: the history as one file, and Clear history. Main asks for the file;
  // `title` is the dialog's, and `confirm` the token of the question that was shown.
  memoryBackupSave: (scope: MemoryScope, title: string): Promise<SaveBackupResult> =>
    ipcRenderer.invoke('memoryHistory:saveBackup', { ...scope, title }),
  memoryBackupLoad: (
    scope: MemoryScope,
    title: string,
    confirm?: string
  ): Promise<LoadBackupResult> =>
    ipcRenderer.invoke('memoryHistory:loadBackup', { ...scope, title, confirm }),
  memoryHistoryClear: (scope: MemoryScope, confirm?: string): Promise<ClearHistoryResult> =>
    ipcRenderer.invoke('memoryHistory:clear', { ...scope, confirm }),
  // Memory U2: the newest boot injection of a folder's memory, and the folder's switch for it.
  memoryLastInjection: (folder: string): Promise<LastInjectionResult> =>
    ipcRenderer.invoke('memory:lastInjection', { folder }),
  memoryHandoffInjectionGet: (folder: string): Promise<HandoffInjectionResult> =>
    ipcRenderer.invoke('memory:handoffInjection:get', { folder }),
  memoryHandoffInjectionSet: (folder: string, enabled: boolean): Promise<HandoffInjectionResult> =>
    ipcRenderer.invoke('memory:handoffInjection:set', { folder, enabled }),
  // Whether a folder with no switch of its own is captured (Settings → Memory). Off also erases
  // what is kept of folders that are not on; `untilEnd` waits for a change still in the making.
  memoryCaptureDefaultGet: (untilEnd?: boolean): Promise<CaptureDefaultResult> =>
    ipcRenderer.invoke('memory:captureDefault:get', { untilEnd }),
  memoryCaptureDefaultSet: (enabled: boolean): Promise<CaptureDefaultResult> =>
    ipcRenderer.invoke('memory:captureDefault:set', { enabled }),
  // The folder's switch for session digests.
  memorySessionDigestsGet: (folder: string): Promise<SessionDigestsResult> =>
    ipcRenderer.invoke('memory:sessionDigests:get', { folder }),
  memorySessionDigestsSet: (folder: string, enabled: boolean): Promise<SessionDigestsResult> =>
    ipcRenderer.invoke('memory:sessionDigests:set', { folder, enabled }),
  // Prompts and replies kept from transcripts that are gone: how many sessions, and erasing them.
  // A count over a Forget that runs long answers `forgetting`; `untilEnd` waits for the number.
  memoryKeptCount: (folder: string, untilEnd?: boolean): Promise<KeptCountResult> =>
    ipcRenderer.invoke('memory:kept:count', { folder, untilEnd }),
  memoryKeptForget: (folder: string): Promise<KeptForgetResult> =>
    ipcRenderer.invoke('memory:kept:forget', { folder }),
  // The operator's import of digests for older sessions: count, run, stop; changes are pushed.
  memoryImport: (folder: string, action: MemoryImportAction): Promise<MemoryImportResult> =>
    ipcRenderer.invoke('memory:import', { folder, action }),
  onMemoryImportChanged: (
    cb: (change: { checkout: string; state: MemoryImportState }) => void
  ): (() => void) => {
    const listener = (_e: unknown, change: { checkout: string; state: MemoryImportState }): void =>
      cb(change)
    ipcRenderer.on('memory:import:changed', listener)
    return () => ipcRenderer.removeListener('memory:import:changed', listener)
  },
  // Memory U4: the pages of a repo's memory that link to each other. `rebuild` reads them all again.
  memoryGraph: (folder: string, rebuild: boolean): Promise<MemoryGraphResult> =>
    ipcRenderer.invoke('memory:graph', { folder, rebuild }),
  // Memory U3: a repo's consolidation switch (off by default) and what its last sweep did.
  memoryConsolidationSet: (folder: string, on: boolean): Promise<ConsolidationSetResult> =>
    ipcRenderer.invoke('memory:consolidation:set', { folder, on }),
  memoryConsolidationView: (folder: string): Promise<ConsolidationViewResult> =>
    ipcRenderer.invoke('memory:consolidation:view', { folder }),
  // Memory U3: the approval switch, the proposals that wait and the ones that can be reverted.
  memoryApprovalSet: (folder: string, on: boolean): Promise<ApprovalSetResult> =>
    ipcRenderer.invoke('memory:approval:set', { folder, on }),
  memoryProposals: (folder: string): Promise<ProposalsResult> =>
    ipcRenderer.invoke('memory:proposals:list', { folder }),
  memoryProposalAccept: (args: Accept & { folder: string }): Promise<ProposalActionResult> =>
    ipcRenderer.invoke('memory:proposals:accept', args),
  memoryProposalReject: (folder: string, id: string): Promise<ProposalActionResult> =>
    ipcRenderer.invoke('memory:proposals:reject', { folder, id }),
  memoryProposalRevert: (folder: string, id: string): Promise<ProposalActionResult> =>
    ipcRenderer.invoke('memory:proposals:revert', { folder, id }),
  memoryClaimAnnouncement: (): Promise<boolean> => ipcRenderer.invoke('memory:claimAnnouncement'),
  memoryFolderExists: (folder: string): Promise<boolean> =>
    ipcRenderer.invoke('memory:folderExists', folder),
  memoryProposalsWaiting: (): Promise<{ ok: true; data: WaitingRepo[] }> =>
    ipcRenderer.invoke('memory:proposals:waiting'),
  onMemoryProposalsChanged: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('memory:proposals:changed', handler)
    return () => ipcRenderer.removeListener('memory:proposals:changed', handler)
  },
  // Memory U4: the global memory and the operator's doors to it. No MCP verb does any of these.
  memoryGlobalList: (): Promise<GlobalListResult> => ipcRenderer.invoke('memory:global:list'),
  memoryGlobalAccept: (id: string, version: string): Promise<GlobalAcceptResult> =>
    ipcRenderer.invoke('memory:global:accept', { id, version }),
  memoryGlobalReject: (id: string): Promise<GlobalRejectResult> =>
    ipcRenderer.invoke('memory:global:reject', { id }),
  memoryGlobalRetire: (page: string): Promise<GlobalRetireResult> =>
    ipcRenderer.invoke('memory:global:retire', { page }),
  onMemoryGlobalChanged: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('memory:global:changed', handler)
    return () => ipcRenderer.removeListener('memory:global:changed', handler)
  },
  // Safe store S-10: what of a repository's memory needs a look, and the operator's Dismiss.
  memoryChecks: (folder: string): Promise<MemoryChecksResult> =>
    ipcRenderer.invoke('memory:checks:list', { folder }),
  memoryChecksDismiss: (
    folder: string,
    flag: CheckRow['flag']
  ): Promise<MemoryChecksDismissResult> =>
    ipcRenderer.invoke('memory:checks:dismiss', { folder, flag }),
  onMemoryChecksChanged: (cb: (dir: string) => void): (() => void) => {
    const handler = (_e: unknown, dir: string): void => cb(dir)
    ipcRenderer.on('memory:checks:changed', handler)
    return () => ipcRenderer.removeListener('memory:checks:changed', handler)
  },
  /** A typed page or a digest of the repository's memory. */
  memoryPageRead: (folder: string, page: string): Promise<MemoryPageResult> =>
    ipcRenderer.invoke('memory:page:read', { folder, page }),
  // T89: configurable memory location. The GLOBAL default (Settings → Memory):
  memoryLocationGetGlobal: (): Promise<MemoryLocationConfig> =>
    ipcRenderer.invoke('memoryLocation:getGlobal'),
  memoryLocationSetGlobal: (config: MemoryLocationConfig): Promise<SetGlobalResult> =>
    ipcRenderer.invoke('memoryLocation:setGlobal', { config }),
  // The PER-PROJECT override (folder menu → "Store this project's memory in…").
  // `getForFolder` returns the effective config + resolved dir + whether memory
  // exists there (drives the "move now" offer). `setOverride(null)` clears it.
  memoryLocationGetForFolder: (folder: string): Promise<FolderMemoryLocationResult> =>
    ipcRenderer.invoke('memoryLocation:getForFolder', { folder }),
  memoryLocationSetOverride: (
    folder: string,
    override: MemoryLocationConfig | null
  ): Promise<SetOverrideResult> =>
    ipcRenderer.invoke('memoryLocation:setOverride', { folder, override }),
  // Assisted migration: move one repo's memory (`from` → `to`), or every known
  // repo's memory when the global default flips (skips repos with an override).
  memoryLocationMigrateFolder: (
    folder: string,
    from: MemoryLocationConfig,
    to: MemoryLocationConfig
  ): Promise<MigrateFolderResult> =>
    ipcRenderer.invoke('memoryLocation:migrateFolder', { folder, from, to }),
  memoryLocationMigrateKnown: (
    from: MemoryLocationConfig,
    to: MemoryLocationConfig
  ): Promise<MigrateKnownResult> => ipcRenderer.invoke('memoryLocation:migrateKnown', { from, to }),
  // ---- Roadmap Kanban board (T80 S1) ---------------------------------------
  // Open (or re-open) the per-repo board: resolves the folder to the checkout
  // that owns `.harnu/memory/roadmap/`, (re)targets the watcher there, and returns
  // the initial parsed-card scan. Live diffs then flow via `onRoadmapCard*` below.
  roadmapLoad: (folder: string): Promise<RoadmapLoadResult> =>
    ipcRenderer.invoke('roadmap:load', { folder }),
  // T212 — read-only board summary (per-column counts + the in-progress/review
  // cards) for the Folder View. Unlike `roadmapLoad`, this NEVER re-targets the
  // roadmap watcher, so peeking at one folder cannot break another folder's
  // open board.
  // T284 — pass `branch` to ALSO get `owned`: the card whose `executedIn` is
  // that branch ("what is this branch FOR"), searched across all five columns.
  // Omit it and the result is exactly the pre-T284 `{ counts, active }` shape.
  roadmapPeek: (folder: string, branch?: string): Promise<RoadmapPeekResult> =>
    ipcRenderer.invoke('roadmap:peek', {
      folder,
      ...(branch === undefined ? {} : { branch })
    }),
  // Move a card between columns (drag / Close). The ONLY status writer — human
  // IPC only, validated enum (T80 §0/§6.4). Returns `{ ok }` or a write-code.
  roadmapSetStatus: (args: {
    folder: string
    slug: string
    status: CardStatus
  }): Promise<{ ok: true } | { ok: false; code: RoadmapWriteCode }> =>
    ipcRenderer.invoke('roadmap:setStatus', args),
  // BUG-197: main's live/stale verdict for a board's In Progress cards + the repo's
  // WIP limit (ADR-0021). The renderer draws it; it never re-derives it.
  roadmapWipState: (folder: string): Promise<RoadmapWipVerdict> =>
    ipcRenderer.invoke('roadmap:wipState', { folder }),
  // Bind a dispatched session to a card + flip it to in-progress (§3.3 step 5).
  // T97: `dispatchedWith` ("model·effort") is appended as an audit body line
  // when present — see `roadmap-ipc.ts#roadmap:bindSession`.
  roadmapBindSession: (args: {
    folder: string
    slug: string
    sessionId: string
    dispatchedWith?: string
    /** T102: the resolved substrate this dispatch actually ran on — written onto the card. */
    substrate?: string
    /** T190: the spawn folder's short branch name — the card's durable OWNER. */
    executedIn?: string
  }): Promise<{ ok: true } | { ok: false; code: RoadmapWriteCode }> =>
    ipcRenderer.invoke('roadmap:bindSession', args),
  // S2 (card-detail edit engine): replace a card's BODY only, frontmatter
  // untouched. `stampVoided` reports whether the card carried a manifest
  // `approved` stamp BEFORE this write, for the "manifest ✓ was invalidated"
  // toast — the write itself never blocks on it.
  roadmapReplaceBody: (args: {
    folder: string
    slug: string
    body: string
  }): Promise<{ ok: true; stampVoided: boolean } | { ok: false; code: RoadmapWriteCode }> =>
    ipcRenderer.invoke('roadmap:replaceBody', args),
  // T130 S4 (E7): the human counterpart to `update_card.appendBody` — a
  // provenance-stamped body append (`author: 'human'`). The card-detail
  // modal's Open-questions Send composes the `> answers: …` anchor via
  // `buildAnswerAppend` before calling this — a general append door, not
  // question-specific.
  roadmapAppendBody: (args: {
    folder: string
    slug: string
    entry: string
  }): Promise<{ ok: true; stampVoided: boolean } | { ok: false; code: RoadmapWriteCode }> =>
    ipcRenderer.invoke('roadmap:appendBody', args),
  // S2: the title inline-edit affordance — writes `title` through the same
  // serialized frontmatter writer as every other controlled field.
  roadmapSetTitle: (args: {
    folder: string
    slug: string
    title: string
  }): Promise<{ ok: true } | { ok: false; code: RoadmapWriteCode }> =>
    ipcRenderer.invoke('roadmap:setTitle', args),
  // Generate the dispatch boot prompt SERVER-SIDE from the on-disk card
  // (secret-linted + capped), returned verbatim for the operator's confirm
  // (§6.3/§6.4). `labels` carry the localized framing/closure so assembly stays
  // i18n-agnostic; `provenanceAuthor` lets the UI flag agent-authored cards.
  roadmapBootPrompt: (args: {
    folder: string
    slug: string
    labels: BootPromptLabels
  }): Promise<
    | { ok: true; prompt: string; provenanceAuthor: CardProvenance['author'] }
    | { ok: false; code: RoadmapWriteCode }
  > => ipcRenderer.invoke('roadmap:bootPrompt', args),
  // T80 S2: decide auto-under-grant vs human confirm for a dispatch, reserving a
  // grant budget unit server-side on the auto path (§3.4). The renderer spawns +
  // binds; on spawn failure it must call `roadmapReleaseDispatch` to refund.
  roadmapPlanDispatch: (args: {
    folder: string
    slug: string
    labels: BootPromptLabels
  }): Promise<RoadmapDispatchPlan> => ipcRenderer.invoke('roadmap:planDispatch', args),
  // T130 S4 (M8-Generate, E8): the SAME auto-vs-confirm gate as planDispatch —
  // "no new free path" — building the 3-tier GENERATOR prompt for the
  // requested artifact instead of the card's own boot prompt.
  roadmapPlanGenerate: (args: {
    folder: string
    slug: string
    artifact: ArtifactKey
    labels: GeneratorPromptLabels
  }): Promise<RoadmapDispatchPlan> => ipcRenderer.invoke('roadmap:planGenerate', args),
  // Refund a grant unit reserved by planDispatch when the spawn failed (§3.4).
  roadmapReleaseDispatch: (grantId: string): Promise<{ ok: true }> =>
    ipcRenderer.invoke('roadmap:releaseDispatch', { grantId }),
  // Resolve the id of a live grant that currently covers auto-dispatch for the
  // board folder (or null) — drives the board's grant strip (§3.4).
  roadmapGrantStatus: (folder: string): Promise<{ grantId: string | null }> =>
    ipcRenderer.invoke('roadmap:grantStatus', { folder }),
  // T80 S3: merge-evidence for a bound card's branch (commits ahead of origin/main
  // + refs) — read-only git probe driving the "suggest Review" reconciliation.
  roadmapMergeEvidence: (args: {
    folder: string
    branch?: string
  }): Promise<RoadmapMergeEvidence> => ipcRenderer.invoke('roadmap:mergeEvidence', args),
  // T80 S3: the human-approved move of a bound In Progress card to Review, with
  // evidence attached. Lands in Review, never Done (§3.5 rule of gold).
  roadmapMoveToReview: (args: {
    folder: string
    slug: string
    evidence?: string[]
  }): Promise<{ ok: true } | { ok: false; code: RoadmapWriteCode }> =>
    ipcRenderer.invoke('roadmap:moveToReview', args),
  // T103: the human Close (Review → Done) — writes `status: done` and appends a
  // mechanical, dated close entry to the card (+ `decisions.md` when the card is
  // an epic with children). `epic` tells the renderer which memory pages changed.
  roadmapCloseCard: (args: {
    folder: string
    slug: string
  }): Promise<{ ok: true; epic: boolean } | { ok: false; code: RoadmapWriteCode }> =>
    ipcRenderer.invoke('roadmap:closeCard', args),
  // T148: archive a card — moves it out of the active board into
  // `roadmap-archive/`, reversible via `roadmapRestoreCard` below.
  roadmapArchiveCard: (args: {
    folder: string
    slug: string
  }): Promise<{ ok: true } | { ok: false; code: RoadmapWriteCode }> =>
    ipcRenderer.invoke('roadmap:archiveCard', args),
  // T148: undo for `roadmapArchiveCard`. Returns the restored card so the
  // caller can upsert it back into the local set without waiting on the watcher.
  roadmapRestoreCard: (args: {
    folder: string
    slug: string
  }): Promise<{ ok: true; card: RoadmapCard } | { ok: false; code: RoadmapWriteCode }> =>
    ipcRenderer.invoke('roadmap:restoreCard', args),
  // T148: permanently delete a card file. Irreversible — the caller confirms
  // with the operator before invoking this.
  roadmapDeleteCard: (args: {
    folder: string
    slug: string
  }): Promise<{ ok: true } | { ok: false; code: RoadmapWriteCode }> =>
    ipcRenderer.invoke('roadmap:deleteCard', args),
  // T80 S2 PR3: the board's `+ New card` (M14/B8/E5) — reuses the SAME id-mint/
  // slug/template engine as the agent's `create_card`, stamping `provenance.author:
  // 'human'`. Returns the freshly parsed card so the caller can open its detail
  // modal immediately, without waiting on the watcher's own `card:added` event.
  roadmapCreateCard: (args: {
    folder: string
    title: string
    kind: string
    complexity: string
    body: string
  }): Promise<
    { ok: true; slug: string; card: RoadmapCard } | { ok: false; code: RoadmapWriteCode }
  > => ipcRenderer.invoke('roadmap:createCard', args),
  // T80 S2 PR3: the per-kind delegation-packet templates (T105 §3, `resources/
  // board-templates/<kind>.md`) — fetched once by the create-mode modal so
  // switching the Kind picker reseeds the body textarea client-side.
  roadmapCardTemplates: (): Promise<Record<string, string>> =>
    ipcRenderer.invoke('roadmap:cardTemplates'),
  // T130 S3 (E6): convention-scan for a card's prd/adr (docs/prds/<id>-*.md /
  // docs/adr/<id>-*.md) — display-only hint for the modal's Docs row; never
  // writes anything, only the explicit `prd:`/`adr:` field is durable.
  roadmapScanArtifacts: (args: {
    folder: string
    id: string
  }): Promise<{ prd: string | null; adr: string | null }> =>
    ipcRenderer.invoke('roadmap:scanArtifacts', args),
  // ---- Model routing policy (T97) ------------------------------------------
  // Human-owned per-folder routing table (card kind → model+effort). NEVER
  // exposed to an MCP verb — the only callers are the folder-settings editor
  // and the dispatch resolution the board calls before spawning (§ security
  // posture in `routing-policy.ts`).
  routingPolicyGetFolder: (folderPath: string): Promise<RoutingTable> =>
    ipcRenderer.invoke('routingPolicy:getFolder', folderPath),
  routingPolicySetFolder: (folderPath: string, table: RoutingTable): Promise<RoutingTable> =>
    ipcRenderer.invoke('routingPolicy:setFolder', folderPath, table),
  routingPolicyResolve: (args: { folder: string; kind?: string }): Promise<ResolvedRouting> =>
    ipcRenderer.invoke('routingPolicy:resolve', args),
  onRoadmapCardAdded: (
    cb: (payload: RoadmapCardEvent & { seed?: boolean }) => void
  ): (() => void) => subscribe('roadmap:card:added', cb),
  onRoadmapCardChanged: (cb: (payload: RoadmapCardEvent) => void): (() => void) =>
    subscribe('roadmap:card:changed', cb),
  onRoadmapMemory: (cb: (payload: RoadmapMemoryEvent) => void): (() => void) =>
    subscribe('roadmap:memory', cb),
  onRoadmapCardRemoved: (cb: (payload: RoadmapCardRemovedEvent) => void): (() => void) =>
    subscribe('roadmap:card:removed', cb),
  // T113: background manifest-drain progress (main-driven). The board renders
  // the batch strip from these; an app-level listener toasts the confirm-needed
  // summary even with the board closed.
  onRoadmapDrainEvent: (cb: (payload: RoadmapDrainEvent) => void): (() => void) =>
    subscribe('roadmap:drainEvent', cb),

  /**
   * Main parked a cold session to reclaim memory (T119). Drop its xterm — the sidebar row
   * stays, and clicking it respawns via the normal `claude-resume` path.
   */
  onPtyHibernated: (cb: (payload: { sessionKey: string; ptyId?: string }) => void): (() => void) =>
    subscribe('pty:hibernated', cb),
  onProjectAdded: (cb: (payload: ProjectAddedEvent) => void): (() => void) =>
    subscribe('claude:project:added', cb),
  onFleetChanged: (cb: (payload: FleetChangedEvent) => void): (() => void) =>
    subscribe('fleet:changed', cb),
  /**
   * Cold-boot stream (fast-cold-boot S-2): one batch of folders at a time while main scans, before
   * `foldersLoad` resolves with the complete list. A renderer-only view: apply it additively.
   */
  onFoldersChunk: (cb: (payload: FoldersChunkEvent) => void): (() => void) =>
    subscribe('folders:chunk', cb),
  /** A full scan ended (`foldersLoad` and `rescan` both send it just before they resolve). */
  onFoldersDone: (cb: (payload: FoldersDoneEvent) => void): (() => void) =>
    subscribe('folders:done', cb),
  /**
   * Replace the set of repos whose git worktrees main keeps listed (T388). Pass
   * the set ordered by priority (pinned, then active): main tracks the first 64.
   */
  worktreesTrack: (repos: TrackedRepoWire[], options?: { replay?: boolean }): Promise<void> =>
    ipcRenderer.invoke('worktrees:track', repos, options),
  /** A tracked repo's worktree listing changed (T388): `entries` is the full list. */
  onWorktreesChanged: (cb: (payload: WorktreesChangedEvent) => void): (() => void) =>
    subscribe('worktrees:changed', cb),
  onProjectRemoved: (cb: (payload: ProjectRemovedEvent) => void): (() => void) =>
    subscribe('claude:project:removed', cb),
  onSessionAdded: (cb: (payload: SessionAddedEvent) => void): (() => void) =>
    subscribe('claude:session:added', cb),
  onSessionRemoved: (cb: (payload: SessionRemovedEvent) => void): (() => void) =>
    subscribe('claude:session:removed', cb),
  onSessionUpdated: (cb: (payload: SessionUpdatedEvent) => void): (() => void) =>
    subscribe('claude:session:updated', cb),
  onIndexUpdated: (cb: (payload: IndexUpdatedEvent) => void): (() => void) =>
    subscribe('claude:index:updated', cb),
  onWatcherDegraded: (cb: (payload: WatcherDegradedEvent) => void): (() => void) =>
    subscribe('claude:watcher:degraded', cb),

  /**
   * Subscribe to nested parallel-agent (subagent) appends (issue #9). Fires
   * when a `<slug>/<parentSessionId>/subagents/agent-*.jsonl` is created or
   * grows; the renderer nests the agent under its parent session and flips its
   * running/done status from these events. `onSubagentRemoved` is the rare
   * teardown companion.
   */
  onSubagentUpdated: (cb: (payload: SubagentUpdatedEvent) => void): (() => void) =>
    subscribe('claude:subagent:updated', cb),
  onSubagentRemoved: (cb: (payload: SubagentRemovedEvent) => void): (() => void) =>
    subscribe('claude:subagent:removed', cb),

  /**
   * Subscribe to action IDs emitted by the application menu (see
   * `src/main/menu.ts`). The handler receives the canonical action ID
   * string (e.g. `'session.new'`, `'folder.add'`) and is responsible for
   * dispatching the renderer-side work — typically through the
   * `useShortcuts` composable in T-4.2.
   *
   * Returns an unsubscribe function so callers can clean up in
   * `onUnmounted` / `onScopeDispose`. Multiple subscribers are supported;
   * each receives every event.
   */
  onShortcut: (cb: (actionId: string) => void): (() => void) => {
    const handler = (_e: unknown, actionId: string): void => cb(actionId)
    ipcRenderer.on('shortcut:fired', handler)
    return () => ipcRenderer.off('shortcut:fired', handler)
  },

  // ---- electron-updater event bridge ---------------------------------------
  // Wraps the five lifecycle channels emitted by `src/main/updater.ts`. The
  // payload shapes come from electron-updater (`UpdateInfo`, `ProgressInfo`)
  // but we keep them as `unknown` here to avoid leaking the electron-updater
  // type graph into the preload bundle (it is a main-process-only dep). The
  // renderer can refine the shape at the call site if it wants typed access.
  onUpdateAvailable: (cb: (info: unknown) => void): (() => void) =>
    subscribe('updater:available', cb),
  onUpdateNone: (cb: () => void): (() => void) => subscribe<void>('updater:none', cb),
  onUpdateProgress: (cb: (p: unknown) => void): (() => void) => subscribe('updater:progress', cb),
  onUpdateDownloaded: (cb: (info: unknown) => void): (() => void) =>
    subscribe('updater:downloaded', cb),
  /**
   * `version` and `releaseUrl` are set only by the automatic macOS flow, when an update it found
   * could not be downloaded or installed: the renderer then offers that version's manual download.
   */
  onUpdateError: (
    cb: (e: { message: string; version?: string; releaseUrl?: string }) => void
  ): (() => void) => subscribe('updater:error', cb),
  /**
   * `moveToApplications` is set for a signed Mac build that cannot update itself only because it
   * runs from a read-only place (the mounted dmg, App Translocation).
   */
  onUpdateManualAvailable: (
    cb: (e: { version: string; releaseUrl: string; moveToApplications?: boolean }) => void
  ): (() => void) => subscribe('updater:manualAvailable', cb),

  /**
   * "Restart now" of the update-ready toast (see `App.vue`). The main process first asks like
   * quitting does when an agent is working or a file has unsaved changes. Resolves `false` when
   * the operator cancelled (nothing closed, the update installs at the next quit); `true` as
   * Electron begins its quit sequence, which callers should not expect to settle normally.
   *
   * Safe to call in dev: the main-side handler is registered unconditionally,
   * but `autoUpdater.quitAndInstall()` is a no-op without a staged update,
   * so a stray invocation simply quits the app without restarting.
   */
  updaterInstallAndRestart: (): Promise<boolean> => ipcRenderer.invoke('updater:install'),

  // ---- Settings (terminal font size, JSON-on-disk) -------------------------
  // The renderer store (`stores/settings.ts`) owns the location pointer in
  // localStorage and threads it through every call. Main owns the file + the
  // chokidar watch; `onSettingsChanged` streams external edits back.
  /** OS-default settings.json path — `<userData>/settings.json`. */
  settingsDefaultPath: (): Promise<string> => ipcRenderer.invoke('settings:defaultPath'),
  /** Create-if-missing, read+parse, and (re)start the watch on `path`. */
  settingsLoad: (path: string): Promise<{ path: string; data: SettingsData }> =>
    ipcRenderer.invoke('settings:load', { path }),
  /** Read-modify-write merge of `data` into the file at `path`. */
  settingsSave: (path: string, data: Partial<SettingsData>): Promise<void> =>
    ipcRenderer.invoke('settings:save', { path, data }),
  /** Native folder picker; relocates settings.json into the chosen dir. */
  settingsChangeLocation: (data: SettingsData): Promise<{ path: string } | null> =>
    ipcRenderer.invoke('settings:changeLocation', { data }),
  /** Reveal the settings.json in the OS file manager. */
  settingsReveal: (path: string): Promise<void> => ipcRenderer.invoke('settings:reveal', { path }),
  /** Open settings.json in the OS default editor (the "Edit raw JSON" action). */
  settingsOpenExternal: (path: string): Promise<void> =>
    ipcRenderer.invoke('settings:openExternal', { path }),
  /**
   * T54: apply the whole-UI zoom to this frame. `webFrame.setZoomFactor` scales
   * everything uniformly — px typography, lucide icons (`:size` in px), layout,
   * and the xterm canvas — which is exactly "zoom the UI". Runs in the preload
   * (the renderer is sandbox-isolated and can't import `electron`). The store
   * owns persistence to settings.json; this only touches the live frame.
   */
  uiZoomApply: (factor: number): void => {
    webFrame.setZoomFactor(factor)
  },
  /**
   * Subscribe to external edits of the active settings.json. Fires with
   * `{ data }` on a valid reload, or `{ error: true }` when the file became
   * invalid JSON (renderer keeps last-good + toasts).
   */
  onSettingsChanged: (cb: (p: { data?: SettingsData; error?: boolean }) => void): (() => void) =>
    subscribe('settings:changed', cb),

  // ---- Keybindings (T1 — keybindings.json override layer) ------------------
  // Main owns the file (next to settings.json, follows its relocation) + the
  // chokidar watch. `keybindingsLoad` reads + resolves it and (re)starts the
  // watch; `onKeybindingsChanged` streams a re-resolved table after a hand-edit;
  // `keybindingsSave` writes a body verbatim (the Settings pane serializes it).
  /** Read + resolve keybindings.json (defaults ← overrides) and start the watch. */
  keybindingsLoad: (): Promise<{ path: string; resolved: ResolvedKeybindings }> =>
    ipcRenderer.invoke('keybindings:load'),
  /** Overwrite keybindings.json with `body` verbatim. */
  keybindingsSave: (body: string): Promise<void> =>
    ipcRenderer.invoke('keybindings:save', { body }),
  /** Subscribe to re-resolved keybindings after an external edit. */
  onKeybindingsChanged: (cb: (p: { resolved: ResolvedKeybindings }) => void): (() => void) =>
    subscribe('keybindings:changed', cb),

  // ---- Plan usage (claude -p "/usage" poller) ------------------------------
  // Main spawns the official client and parses its panel; the renderer store
  // (`stores/usage.ts`) calls `usageGet()` at init and subscribes to pushes.
  usageGet: (): Promise<UsageSnapshot> => ipcRenderer.invoke('usage:get'),
  usageRefresh: (): Promise<UsageSnapshot> => ipcRenderer.invoke('usage:refresh'),
  onUsageUpdated: (cb: (snapshot: UsageSnapshot) => void): (() => void) =>
    subscribe('usage:updated', cb),

  // ---- statusLine telemetry (statusline-telemetry spec) ---------------------
  // Per-session cost/context/rate-limit telemetry tailed from the statusLine
  // inbox. `telemetryGet` seeds the store; `onTelemetryUpdated` streams pushes;
  // the status pair backs the Settings opt-out toggle.
  telemetryGet: (): Promise<TelemetryPayload> => ipcRenderer.invoke('telemetry:get'),
  onTelemetryUpdated: (cb: (payload: TelemetryPayload) => void): (() => void) =>
    subscribe('telemetry:updated', cb),
  /**
   * Model + context % read from the tail of a session's own transcript (BUG-196): what the footer
   * shows, dimmed, when no telemetry record exists. `null` when it cannot be read or has no turn.
   */
  telemetryTranscriptFallback: (
    sessionId: string,
    fullPath: string
  ): Promise<{ modelId: string; contextPercent: number | null; atMs: number } | null> =>
    ipcRenderer.invoke('telemetry:transcriptFallback', sessionId, fullPath),
  /** The self-heal re-installed a removed statusLine; these sessions started before it (BUG-196). */
  onStatuslineHealed: (
    cb: (payload: { atMs: number; sessionKeys: string[] }) => void
  ): (() => void) => subscribe('statusline:healed', cb),
  statuslineStatus: (): Promise<{ enabled: boolean; foreignPreserved: boolean }> =>
    ipcRenderer.invoke('statusline:status'),
  statuslineSetEnabled: (enabled: boolean): Promise<{ enabled: boolean }> =>
    ipcRenderer.invoke('statusline:setEnabled', enabled),

  // ---- Usage history + BI (issue #19) ---------------------------------------
  // Main persists the per-turn telemetry to JSONL and serves rollups + a
  // deterministic plan-fit projection + an on-demand chat over the aggregates.
  // The Settings → Usage history tab calls `summary()` on open, `planFit()` for
  // the calculator, `chat()` on demand, and `getPrefs`/`setPrefs` for config.
  usageHistorySummary: (): Promise<UsageHistorySummary> =>
    ipcRenderer.invoke('usageHistory:summary'),
  usageHistoryGetPrefs: (): Promise<UsageHistoryPrefs> =>
    ipcRenderer.invoke('usageHistory:getPrefs'),
  /** Start-of-day 7d baseline for the daily-budget row (cheap; 3 sample files). */
  usageHistoryDailyBudget: (): Promise<DailyBudgetBaseline> =>
    ipcRenderer.invoke('usageHistory:dailyBudget'),
  usageHistorySetPrefs: (patch: Partial<UsageHistoryPrefs>): Promise<UsageHistoryPrefs> =>
    ipcRenderer.invoke('usageHistory:setPrefs', patch),
  usageHistoryPlanFit: (args: {
    fromTier: string
    toTier: string
    ratioOverride?: number
    /** Recency scope in days; absent/null = all-time. */
    sinceDays?: number | null
  }): Promise<PlanFitResult> => ipcRenderer.invoke('usageHistory:planFit', args),
  usageHistoryRecommend: (args: {
    fromTier: string
    sinceDays?: number | null
  }): Promise<TierRecommendation | null> => ipcRenderer.invoke('usageHistory:recommend', args),
  usageHistoryChat: (args: { question: string }): Promise<{ ok: boolean; answer?: string }> =>
    ipcRenderer.invoke('usageHistory:chat', args),

  // ---- Real cost engine (T47 P5) ---------------------------------------------
  // Scans ~/.claude/projects/**/*.jsonl (dedupe + price per request, incremental
  // per-file cache) and returns real daily/model/project/session spend. The
  // Settings → Usage history tab calls this once on open to upgrade the
  // notional Cost/day chart to REAL spend when engine data exists.
  usageCostSummary: (): Promise<UsageCostSummary> => ipcRenderer.invoke('usageCost:summary'),

  // ---- Usage BI dashboard snapshot (T47 P6 S1) ------------------------------
  // One call joins the P5/P6 cost+anatomy engine, usage-history rollups/
  // windows/heatmap, and live fleet telemetry into the full dashboard payload
  // for a given range. Fail-safe: any missing source degrades to null/[]
  // inside the snapshot rather than rejecting.
  usageBiSnapshot: (args: { range: UsageBiRange }): Promise<UsageBiSnapshot> =>
    ipcRenderer.invoke('usageBi:snapshot', args),

  // ---- Haiku service (cheap-AI substrate) -----------------------------------
  // Auto-name a synthetic session from its first prompt. Main runs Haiku under
  // --model haiku, neutral cwd, single-flight by sessionId, content-hash cached.
  // Resolves { ok, title?, summary? }; never throws (ok:false on any failure).
  haikuAutoname: (args: {
    sessionId: string
    firstUserText: string
  }): Promise<{ ok: boolean; title?: string; summary?: string }> =>
    ipcRenderer.invoke('haiku:autoname', args),

  /**
   * Set the OS dock/taskbar attention badge to `count` needs-input sessions.
   * Fire-and-forget; main picks the per-OS path (setBadgeCount on macOS/Linux,
   * setOverlayIcon on Windows) and no-ops gracefully where unsupported. `0` clears it.
   */
  setAttentionBadge: (count: number): void => ipcRenderer.send('badge:set', count),
  // T44 S4: flash the taskbar / bounce the dock (parked confirm while unfocused).
  requestAttention: (): void => ipcRenderer.send('window:requestAttention'),

  // ---- Hook Bridge (real per-session task-state) ----------------------------
  // `onHook` streams Claude Code hook events; the store folds them into each
  // session's `taskState` (working / needs-input / idle / failed / …). The
  // status pair lets a settings toggle opt out of the global-config hooks.
  onHook: (cb: (ev: HookEvent) => void): (() => void) => subscribe('claude:hook', cb),
  // T389 P1W4: a legacy hook event the arbiter dropped for a session the Harnu mod owns is still
  // a sign of life; the store bumps its `lastEvent` anchor so the stuck timer is not starved.
  onLiveness: (cb: (ev: { sessionId: string; ts: number }) => void): (() => void) =>
    subscribe('claude:liveness', cb),
  // Pull main's current folded hook state for a uuid (T13/BUG-1 half a): called at
  // synthetic→real migration to resync the state whose early hooks were dropped.
  hooksStateFor: (sessionId: string): Promise<TaskState | null> =>
    ipcRenderer.invoke('hooks:stateFor', sessionId),
  hooksStatus: (): Promise<{ enabled: boolean; injectPerSession: boolean; port: number }> =>
    ipcRenderer.invoke('hooks:status'),
  hooksSetEnabled: (enabled: boolean): Promise<{ enabled: boolean }> =>
    ipcRenderer.invoke('hooks:setEnabled', enabled),
  // T92: opt out of the per-session `--settings` hook injection (independent of the
  // global install toggle above). Default ON; the next spawn honors the change.
  hooksSetInjectEnabled: (enabled: boolean): Promise<{ injectPerSession: boolean }> =>
    ipcRenderer.invoke('hooks:setInjectEnabled', enabled),
  // T92: PID session-registry updates (`~/.claude/sessions/`), a cheap fleet signal
  // for external sessions. The store applies it BELOW hook `taskState`.
  onSessionRegistry: (cb: (ev: SessionRegistryEvent) => void): (() => void) =>
    subscribe('claude:sessionRegistry', cb),
  // stp-6: the current registry statuses, for a page that was not up when main sent its boot seed
  // (or was reloaded since). Subscribe to `onSessionRegistry` first, then call this once.
  sessionRegistryList: (): Promise<SessionRegistryEvent[]> =>
    ipcRenderer.invoke('claude:sessionRegistry:list'),
  // BUG-64 C: push the renderer's own "this session's pre-prompt was never
  // delivered" verdict to main, so `get_session`/`get_fleet` stop reporting a
  // stuck session as `active` (`sessions.ts`'s `markPromptUndelivered`).
  // `clearPromptUndelivered` mirrors the renderer's own recovery path
  // (`retryPromptInjection`). Fire-and-forget, same shape as `paneScreenSnapshot`.
  reportPromptUndelivered: (sessionId: string): void =>
    ipcRenderer.send('injection:markUndelivered', sessionId),
  clearPromptUndelivered: (sessionId: string): void =>
    ipcRenderer.send('injection:clearUndelivered', sessionId),

  // ---- Screen detection (A2 two-tier state) ---------------------------------
  // The renderer pushes a debounced bottom-buffer snapshot per screen-mode pane;
  // main matches it against agent manifests and streams back the resolved dot via
  // `onScreenState`. `paneScreenDetach` drops a closed pane's detector memory.
  paneScreenSnapshot: (snapshot: ScreenSnapshotWire): void =>
    ipcRenderer.send('pane:screen-snapshot', snapshot),
  paneScreenDetach: (sessionId: string): void =>
    ipcRenderer.send('pane:screen-detach', { sessionId }),
  onScreenState: (cb: (s: ScreenStateWire) => void): (() => void) => subscribe('screen:state', cb),
  /**
   * Report the live folder terminals (A2 W6.2) so the MCP fleet can disclose them
   * cross-agent. Sent on change; main replaces its set wholesale. Only
   * id/folder/timestamp and, for an Unmanaged terminal (T544), the detected CLI's wire id —
   * never transcript or last line.
   */
  fleetReportShellSessions: (
    list: { sessionId: string; folderPath: string; modified: string; unmanagedClient?: string }[]
  ): void => ipcRenderer.send('fleet:shell-sessions', list),

  // ---- Extension SDK Phase 1 (T137) -----------------------------------------
  // `contributes.themes` from `~/.claude/capy-extensions/<id>/manifest.json`.
  // `extensionsListThemes` is a pull (called on init and on every
  // `onExtensionsThemesChanged`); `contributes.boardTemplates` needs no wire
  // surface at all — `loadBoardTemplate` (main-side) reads it on demand.
  extensionsListThemes: (): Promise<ExtensionThemeWire[]> =>
    ipcRenderer.invoke('extensions:listThemes'),
  onExtensionsThemesChanged: (cb: () => void): (() => void) =>
    subscribe('extensions:themes-changed', cb),

  // ---- Extension SDK Phase 2 (T138) -----------------------------------------
  // `contributes.modes` merged with the builtin registry — the renderer's
  // `Modes ▸` submenu source of truth. `modesList` is a pull (called on init
  // and on every `onModesChanged`, mirroring the themes pair above).
  modesList: (): Promise<SessionModeWire[]> => ipcRenderer.invoke('modes:list'),
  onModesChanged: (cb: () => void): (() => void) => subscribe('modes:changed', cb),

  // ---- Adapter router (T545 C4) ----------------------------------------------
  // Stream: a launched row was bound to its session (`identity.bound`).
  onIdentityBound: (cb: (b: IdentityBoundWire) => void): (() => void) =>
    subscribe('adapter:identity-bound', cb),
  // Stream: main dropped a row's binding (it migrated, or its PTY exited).
  onIdentityReleased: (cb: (p: { harnuSessionId: string }) => void): (() => void) =>
    subscribe('adapter:identity-released', cb),
  // Every binding main holds (re-hydrates the store's binder on renderer reload).
  identityBindings: (): Promise<IdentityBoundWire[]> => ipcRenderer.invoke('adapter:bindings'),
  // Stream (T545 C5): a session's "no signal" verdict or its `unknown` state flipped.
  onSessionSignal: (cb: (w: SessionSignalWire) => void): (() => void) =>
    subscribe('adapter:signal', cb),
  // Every session whose "no signal" or `unknown` is set now (re-hydrates on renderer reload).
  sessionSignals: (): Promise<SessionSignalWire[]> => ipcRenderer.invoke('adapter:signals'),

  // ---- OS notifications (os-notifications spec §6) --------------------------
  // The store decides whether/what to notify (`session-notify.ts`) and fires
  // `notify`; main renders the native toast. A clicked toast comes back as
  // `notify:activate` so the store can select that session.
  notify: (payload: NotifyPayload): void => ipcRenderer.send('notify:show', payload),
  onNotifyActivate: (cb: (p: { sessionId: string }) => void): (() => void) =>
    subscribe('notify:activate', cb),
  // T44 S4: an inbox-activate notification (parked MCP confirm) was clicked.
  onNotifyActivateInbox: (cb: () => void): (() => void) => subscribe('notify:activate-inbox', cb),

  // ---- Voice engine (T237) --------------------------------------------------
  // The renderer owns the speech engine (queue, mute, focus gate, state) — the
  // one thing it cannot do is start a process, so the system-command backend
  // speaks through here. `speechSay` resolves when the TTS process EXITS, which
  // is what lets the renderer queue serialise on real completion; `speechCancel`
  // kills an in-flight utterance when the engine is stopped or muted.
  speechSay: (req: SpeechSayRequest): Promise<SpeechSayResult> =>
    ipcRenderer.invoke('speech:say', req),
  speechCancel: (id: string): void => ipcRenderer.send('speech:cancel', id),
  // The TTS command lives in main, NOT in the renderer's prefs blob: a
  // `speech:say` must never be able to name the executable it spawns. Reading
  // and changing it is this explicit door instead.
  speechCommandGet: (): Promise<string> => ipcRenderer.invoke('speech:commandGet'),
  speechCommandSet: (command: string): Promise<string> =>
    ipcRenderer.invoke('speech:commandSet', command),
  // T238: the agent-speech gate behind the `speak` MCP verb — a global default
  // plus per-folder overrides, resolved `folder ?? global ?? false`. Also main-
  // owned, because the verb's handler must decide BEFORE any renderer round-trip.
  // `speechAgentPrefsSet` with a `folder` writes that folder's override (`null`
  // clears it, returning the folder to inheritance); WITHOUT a folder it flips the
  // global — which never writes a per-folder value, so explicit mutes survive it.
  speechAgentPrefsGet: (): Promise<AgentSpeechPrefs> => ipcRenderer.invoke('speech:agentPrefsGet'),
  speechAgentPrefsSet: (patch: {
    folder?: string
    value: boolean | null
  }): Promise<AgentSpeechPrefs> => ipcRenderer.invoke('speech:agentPrefsSet', patch),

  // ---- Offline voice download (T241, ADR-0012 option C) ---------------------
  // The Kokoro backend runs in the renderer, but its code AND its weights are
  // fetched at runtime into <userData> — nothing ships in the installer,
  // because `phonemizer` inlines a GPLv3 espeak-ng. `speechKokoroInstall` is
  // the ONLY door that touches the network, and it is only ever called by an
  // explicit operator action: enabling voice never starts a download (AC-3).
  // `speechKokoroPlan` is what a consent step reads before that: the size, the
  // asset list, the target directory and the licence terms (AC-4/AC-7).
  speechKokoroStatus: (): Promise<KokoroStatus> => ipcRenderer.invoke('speech:kokoro:status'),
  speechKokoroPlan: (voices?: string[]): Promise<KokoroInstallPlan> =>
    ipcRenderer.invoke('speech:kokoro:plan', voices ?? []),
  speechKokoroInstall: (voices?: string[]): Promise<KokoroStatus> =>
    ipcRenderer.invoke('speech:kokoro:install', voices ?? []),
  speechKokoroCancel: (): Promise<boolean> => ipcRenderer.invoke('speech:kokoro:cancel'),
  speechKokoroRemove: (): Promise<KokoroStatus> => ipcRenderer.invoke('speech:kokoro:remove'),
  onSpeechKokoroProgress: (cb: (p: KokoroProgress) => void): (() => void) =>
    subscribe('speech:kokoro:progress', cb),

  // ---- Remote push notifications (remote-push spec) -------------------------
  // The same notification funnel (`maybeNotify`) fans out to user-configured
  // remote channels (ntfy topic / generic webhook) when it picks the `os`
  // channel. Config lives in `<userData>/push.json` (main-side, 0600 — tokens
  // never reach the renderer except via the explicit Settings editor); the HTTP
  // POST leaves from main. `pushSend` is fire-and-forget so a slow relay can
  // never block the hook-stream path.
  pushConfigGet: (): Promise<PushConfig> => ipcRenderer.invoke('push:config:get'),
  pushConfigSet: (cfg: PushConfig): Promise<PushConfig> =>
    ipcRenderer.invoke('push:config:set', cfg),
  pushSend: (payload: PushSendPayload): void => ipcRenderer.send('push:send', payload),
  /** Send a localized test message to one channel (unsaved drafts included). */
  pushTest: (
    channel: Partial<PushChannel>,
    message: { title: string; body: string }
  ): Promise<PushTestResult> => ipcRenderer.invoke('push:test', channel, message),

  // Claude Code changelog watcher (spec 2026-06-18). Main polls the CLI changelog
  // and pushes `claude-changelog:updated`; a clicked OS notification comes back as
  // `claude-changelog:activate` so the renderer can open the Claude Code tab.
  claudeChangelogGet: (): Promise<ClaudeChangelogState> =>
    ipcRenderer.invoke('claude-changelog:get'),
  claudeChangelogMarkRead: (): Promise<void> => ipcRenderer.invoke('claude-changelog:markRead'),
  claudeChangelogRefresh: (): Promise<void> => ipcRenderer.invoke('claude-changelog:refresh'),
  claudeChangelogOpenExternal: (): Promise<void> =>
    ipcRenderer.invoke('claude-changelog:openExternal'),
  onClaudeChangelogUpdated: (cb: (s: ClaudeChangelogState) => void): (() => void) =>
    subscribe<ClaudeChangelogState>('claude-changelog:updated', cb),
  onClaudeChangelogActivate: (cb: () => void): (() => void) =>
    subscribe<void>('claude-changelog:activate', cb),
  onClaudeChangelogNewVersion: (cb: () => void): (() => void) =>
    subscribe<void>('claude-changelog:new-version', cb),

  // ---- Claude service status (issue #17) -----------------------------------
  // Main polls the status.claude.com Statuspage summary; the renderer store
  // (`stores/claude-status.ts`) seeds via `claudeStatusGet()` and subscribes to
  // `onClaudeStatusUpdated`. `claudeStatusSetNotify` mirrors the localStorage
  // mute into main (which fires the native transition alerts). A clicked alert
  // comes back as `claude-status:activate` so the footer can open the panel.
  claudeStatusGet: (): Promise<ClaudeStatusSnapshot> => ipcRenderer.invoke('claude-status:get'),
  claudeStatusRefresh: (): Promise<ClaudeStatusSnapshot> =>
    ipcRenderer.invoke('claude-status:refresh'),
  claudeStatusHistoryUrl: (): Promise<string> => ipcRenderer.invoke('claude-status:history'),
  claudeStatusSetNotify: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('claude-status:setNotify', enabled),
  onClaudeStatusUpdated: (cb: (s: ClaudeStatusSnapshot) => void): (() => void) =>
    subscribe<ClaudeStatusSnapshot>('claude-status:updated', cb),
  onClaudeStatusActivate: (cb: () => void): (() => void) =>
    subscribe<void>('claude-status:activate', cb),

  // ---- Claude Boot (launch-options config) ---------------------------------
  // Global + per-folder `claude` launch flags, persisted in
  // `<userData>/claude-boot.json` by `src/main/claude-config.ts`. The renderer
  // store (`stores/claudeBoot.ts`) drives the Settings → Startup tab and the
  // per-folder dialog; the spawn path reads the same file directly to build the
  // argv, so these are write-through edits, not a spawn channel.
  claudeConfigGetGlobal: (): Promise<ClaudeBootConfig> =>
    ipcRenderer.invoke('claudeConfig:getGlobal'),
  claudeConfigSetGlobal: (cfg: ClaudeBootConfig): Promise<ClaudeBootConfig> =>
    ipcRenderer.invoke('claudeConfig:setGlobal', cfg),
  claudeConfigGetFolder: (folderPath: string): Promise<ClaudeBootConfig> =>
    ipcRenderer.invoke('claudeConfig:getFolder', folderPath),
  /**
   * Resolved config a new session inherits, read main-side (the single source of
   * truth for the "(inherited)" pre-fill, T57 #2). With a folder path → global ⊕
   * folder; with `undefined` → just the global config (what a per-folder dialog
   * inherits from above).
   */
  claudeConfigGetResolved: (folderPath?: string): Promise<ClaudeBootConfig> =>
    ipcRenderer.invoke('claudeConfig:getResolved', folderPath),
  /** The permission mode a new session of the folder would start with. */
  claudeConfigStartupMode: (folderPath: string): Promise<StartupMode> =>
    ipcRenderer.invoke('claudeConfig:startupMode', folderPath),
  claudeConfigSetFolder: (folderPath: string, cfg: ClaudeBootConfig): Promise<ClaudeBootConfig> =>
    ipcRenderer.invoke('claudeConfig:setFolder', folderPath, cfg),

  // ---- Harnu self-awareness (T55) -------------------------------------------
  // Toggle for injecting the versioned `docs/harnu-features.md` environment doc
  // into every `claude` session's --append-system-prompt (default ON). Read
  // main-side at spawn; this is just the Settings editing surface.
  harnuFeaturesGet: (): Promise<boolean> => ipcRenderer.invoke('harnuFeatures:get'),
  harnuFeaturesSetEnabled: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('harnuFeatures:setEnabled', enabled),

  // ---- Bundled skills (T217) -----------------------------------------------
  // Harnu's own skill catalog + the per-skill on/off panel. `get` returns the
  // whole view in one round-trip (catalog, global flags, user-level installs,
  // name collisions with the operator's personal skills). The FOLDER scope is
  // tri-state: `null` CLEARS the override so the folder inherits the global
  // value again — it is not a synonym for `false`.
  bundledSkillsGet: (): Promise<BundledSkillsView> => ipcRenderer.invoke('bundledSkills:get'),
  bundledSkillsSetGlobal: (name: string, enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('bundledSkills:setGlobal', name, enabled),
  bundledSkillsGetFolder: (folder: string): Promise<Record<string, boolean>> =>
    ipcRenderer.invoke('bundledSkills:getFolder', folder),
  bundledSkillsSetFolder: (
    folder: string,
    name: string,
    enabled: boolean | null
  ): Promise<Record<string, boolean>> =>
    ipcRenderer.invoke('bundledSkills:setFolder', folder, name, enabled),
  bundledSkillsSetUserLevel: (name: string, install: boolean): Promise<UserLevelInstallResult> =>
    ipcRenderer.invoke('bundledSkills:setUserLevel', name, install),
  // T2: the doc-reader threshold for one folder (`null` = the default, 350 lines).
  bundledSkillsGetDocReaderMinLines: (folder: string): Promise<number | null> =>
    ipcRenderer.invoke('bundledSkills:getDocReaderMinLines', folder),
  bundledSkillsSetDocReaderMinLines: (
    folder: string,
    minLines: number | null
  ): Promise<number | null> =>
    ipcRenderer.invoke('bundledSkills:setDocReaderMinLines', folder, minLines),

  // ---- Mods audit (T389 P4W1) ----------------------------------------------
  // Read-only list of the mods a session in `folder` (null = global) can load, with
  // what each declares it can do. `analyse` takes ROW KEYS from the last listing,
  // never paths; each settled analysis arrives as one `modsAudit:row` event.
  modsAuditList: (folder: string | null): Promise<ModsAuditView> =>
    ipcRenderer.invoke('modsAudit:list', folder),
  modsAuditAnalyse: (req: {
    folder: string | null
    keys?: string[]
    force?: boolean
  }): Promise<{ queued: number }> => ipcRenderer.invoke('modsAudit:analyse', req),
  onModsAuditRow: (cb: (row: ModRow) => void): (() => void) =>
    subscribe<ModRow>('modsAudit:row', cb),

  // ---- Skills a tick could stage (T305) ------------------------------------
  // Every skill a scheduler tick in `folder` can be told to stage, tagged with
  // its origin: Harnu's bundled catalog ∪ `~/.claude/skills/` ∪
  // `<folder>/.claude/skills/`. FOLDER-DEPENDENT — the Prompt field's `/`
  // autocomplete re-reads it whenever the worker's Folder changes. A tick runs
  // with `--setting-sources ''`, so nothing here reaches it unless the prompt
  // names it and Harnu stages it.
  skillsAvailable: (folder: string): Promise<AvailableSkill[]> =>
    ipcRenderer.invoke('skills:available', folder),

  // T85: push the effective UI locale to main so the self-awareness preamble can
  // tell every spawned session which language to write project memory in. Sent by
  // the renderer i18n layer on boot + on every language change; returns the cached
  // locale main settled on.
  setAppLocale: (locale: string): Promise<string> => ipcRenderer.invoke('settings:locale', locale),

  // --- Claude config (raw ~/.claude/settings.json GUI editor, issue #16) ---
  // Read the global settings file and apply field-level patches through the
  // hardened atomic + locked + guarded write layer. `set` carries dot-path →
  // value; `unset` carries dot-paths to delete (the UNSET Symbol can't cross IPC).
  claudeSettingsRead: (): Promise<ClaudeSettingsRead> => ipcRenderer.invoke('claudeSettings:read'),
  claudeSettingsPatch: (wire: ClaudeSettingsWire): Promise<ClaudeSettingsPatchResult> =>
    ipcRenderer.invoke('claudeSettings:patch', wire),

  // ---- Custom endpoint registry (local-provider-endpoints spec) ------------
  // Global list of Anthropic-compatible endpoints (local model fallback). A
  // session's `provider` references one of these by `id`; the spawn path
  // resolves the reference to `ANTHROPIC_*` env in the main process so the auth
  // token never crosses into the renderer except via this explicit editor.
  claudeConfigListEndpoints: (): Promise<EndpointProfile[]> =>
    ipcRenderer.invoke('claudeConfig:listEndpoints'),
  /** Upsert by id (generates one when absent). Returns the full updated list. */
  claudeConfigSaveEndpoint: (draft: Partial<EndpointProfile>): Promise<EndpointProfile[]> =>
    ipcRenderer.invoke('claudeConfig:saveEndpoint', draft),
  /** Remove by id. Idempotent. Returns the full updated list. */
  claudeConfigDeleteEndpoint: (id: string): Promise<EndpointProfile[]> =>
    ipcRenderer.invoke('claudeConfig:deleteEndpoint', id),

  // ---- Harnu MCP control server (agent-drives-Harnu, 2026-06-25) -------------
  // OFF by default. `server.ts` (loopback HTTP) lets a Claude agent SEE the
  // fleet and — gated by per-folder allow + a per-action confirm — create
  // sessions / spawn split terminals / create auto-listing worktrees.

  // Server lifecycle + audit (Settings → Control server pane).
  mcpStatus: (): Promise<McpServerStatus> => ipcRenderer.invoke('mcp:status'),
  mcpSetEnabled: (enabled: boolean): Promise<McpServerStatus> =>
    ipcRenderer.invoke('mcp:setEnabled', enabled),
  // T93: auto-register opt-out (inject Harnu's server into spawned sessions). Default ON.
  mcpAutoRegisterGet: (): Promise<boolean> => ipcRenderer.invoke('mcp:autoRegister:get'),
  mcpAutoRegisterSet: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('mcp:autoRegister:set', enabled),
  mcpGetAudit: (): Promise<McpAuditRecord[]> => ipcRenderer.invoke('mcp:getAudit'),
  // T44 S5: active mission grants — list, revoke, and a live-change subscription.
  mcpGrantsList: (): Promise<McpGrantView[]> => ipcRenderer.invoke('mcp:grants:list'),
  mcpGrantsRevoke: (id: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('mcp:grants:revoke', { id }),
  onMcpGrantsChanged: (cb: (grants: McpGrantView[]) => void): (() => void) =>
    subscribe('mcp:grants:changed', cb),

  // Per-action agent-confirm overlay (fail-CLOSED; physically distinct from hook:*).
  onMcpConfirmPending: (cb: (p: McpConfirmPending) => void): (() => void) =>
    subscribe('mcp:confirm:pending', cb),
  // T44 S4: a parked confirm settled (respond/TTL/cancel/quit) — prune its Inbox row.
  onMcpConfirmResolved: (cb: (p: { id: string; reason: string }) => void): (() => void) =>
    subscribe('mcp:confirm:resolved', cb),
  // BUG-25: snapshot of every still-live confirm (re-hydrates the queue on
  // renderer reload — `onMcpConfirmPending` only fires once, at park time).
  mcpConfirmsList: (): Promise<McpConfirmPending[]> => ipcRenderer.invoke('mcp:confirm:list'),
  mcpConfirmRespond: (
    id: string,
    verdict: 'allow' | 'deny',
    // T61: for a create_worktree confirm that offered inheritance, the opt-out
    // checkbox state at Allow (false = the operator unchecked "inherit control").
    // T72: for an inheritance-discovery confirm, the scope the operator picked at
    // Allow ('always' turns on the global opt-in + marks the worktree; 'once' allows
    // it just this app session). Absent → server defaults to 'once' (least privilege).
    // T93: `alwaysAllow` = the "always allow this verb here" checkbox at Allow; true
    // persists a `mcp__harnu__<verb>` rule to the folder's settings.local.json.
    // T104: `manifestSelectedSlugs` = the manifest checklist's checked slugs at
    // Allow — only these are stamped `approved` (absent/omitted stamps nothing).
    // T102: `manifestSubstrateOverrides` = the operator's per-card substrate pick
    // at Allow (slug -> substrate), written alongside the approval stamp.
    data?: {
      inheritWorktreeControl?: boolean
      inheritScope?: 'always' | 'once'
      alwaysAllow?: boolean
      manifestSelectedSlugs?: string[]
      manifestSubstrateOverrides?: Record<string, string>
    }
  ): Promise<{ ok: boolean }> => ipcRenderer.invoke('mcp:confirm:respond', { id, verdict, data }),
  /**
   * BUG-32 D3: defer a promoted modal confirm — "not now", not "no". Leaves
   * the confirm `pending` (no verdict, TTL untouched) and returns it to the
   * Approval Inbox "Needs you" tab. `ok: false` when `id` isn't a currently
   * `modal` live confirm (nothing to dismiss).
   */
  mcpConfirmDismiss: (id: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('mcp:confirm:dismiss', id),

  // The friction opt-in: put a human confirm back in front of EVERY mutating agent
  // action. Default OFF (agents act freely). Global — not per folder.
  mcpAskGet: (): Promise<boolean> => ipcRenderer.invoke('mcp:ask:get'),
  mcpAskSet: (ask: boolean): Promise<boolean> => ipcRenderer.invoke('mcp:ask:set', ask),
  // T474 B7: the global "Allow agents to type into terminals" kill-switch (default ON).
  mcpAgentTerminalWritesGet: (): Promise<boolean> =>
    ipcRenderer.invoke('mcp:agentTerminalWrites:get'),
  mcpAgentTerminalWritesSet: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('mcp:agentTerminalWrites:set', enabled),
  // T564 U1: the "Allow agents to drive browser panes" kill-switch (default ON).
  mcpAgentBrowserWritesGet: (): Promise<boolean> =>
    ipcRenderer.invoke('mcp:agentBrowserWrites:get'),
  mcpAgentBrowserWritesSet: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('mcp:agentBrowserWrites:set', enabled),

  // ---- T564 U1: the browser pane. The renderer owns geometry and chrome, main owns the native view. ----
  /** The operator opened a pane (the strip `+` menu's Browser): main creates the guest view and returns its pane id. */
  browserOpen: (payload: {
    folder: string
    url?: string
  }): Promise<{ ok: true; paneId: string } | { ok: false; error: string }> =>
    ipcRenderer.invoke('browser:open', payload),
  /** The pane host's rect in CSS px (rAF-throttled by the caller); `visible: false` hides the view. */
  browserBounds: (payload: { paneId: string; rect: BrowserRect; visible: boolean }): void =>
    ipcRenderer.send('browser:bounds', payload),
  /** Every app layer that can overlap a pane (menus, dialogs, toasts, ...): rects or 'fullscreen'. */
  browserOverlays: (overlays: BrowserOverlayRect[]): void =>
    ipcRenderer.send('browser:overlays', overlays),
  /**
   * A splitter, pane or sidebar drag started or ended: freeze every visible view meanwhile. `settle` on the end (a tab
   * drop moved pages): each page stays a picture until its new place is reported.
   */
  browserDrag: (active: boolean, settle = false): void =>
    ipcRenderer.send('browser:drag', active, settle),
  /** The frozen image is on screen; main may hide the native view now. */
  browserFreezePainted: (paneId: string): void => ipcRenderer.send('browser:freezePainted', paneId),
  /** The canonical chords the renderer binds in the global and browser scopes. */
  browserSetChords: (chords: string[]): void => ipcRenderer.send('browser:setChords', chords),
  browserNavigate: (payload: {
    paneId: string
    url?: string
    action?: 'back' | 'forward' | 'reload' | 'stop'
  }): Promise<{ ok: true } | { ok: false; scheme: string }> =>
    ipcRenderer.invoke('browser:navigate', payload),
  browserState: (paneId: string): Promise<BrowserPaneState | null> =>
    ipcRenderer.invoke('browser:state', paneId),
  /** T574: bring a discarded pane back ("Paused to save memory — click to reload"). Resolves whether it is live. */
  browserRevive: (paneId: string): Promise<boolean> => ipcRenderer.invoke('browser:revive', paneId),
  browserDestroy: (paneId: string): Promise<boolean> =>
    ipcRenderer.invoke('browser:destroy', paneId),
  browserDevtools: (paneId: string): Promise<boolean> =>
    ipcRenderer.invoke('browser:devtools', paneId),
  /** Move the OS keyboard focus from a guest page back to the app (a chord that needs the address bar). */
  browserFocusApp: (): Promise<boolean> => ipcRenderer.invoke('browser:focusApp'),
  /** The page that held the keyboard when the mouse last went down in the app, or `null` (tabs shell S-10). */
  browserKeyboardAtClick: (): Promise<{ paneId: string; tabId: string } | null> =>
    ipcRenderer.invoke('browser:keyboardAtClick'),
  /**
   * Give a page the keyboard: F6 into its group (tabs shell S-11), or back after a menu closes (S-10). Without `tabId`,
   * the pane's active tab. Now, or when the closing overlay stops covering it.
   */
  browserFocusPage: (paneId: string, tabId?: string): Promise<boolean> =>
    ipcRenderer.invoke('browser:focusPage', { paneId, tabId }),
  browserDismissFlag: (paneId: string): Promise<boolean> =>
    ipcRenderer.invoke('browser:dismissFlag', paneId),
  browserDismissNotice: (paneId: string): Promise<boolean> =>
    ipcRenderer.invoke('browser:dismissNotice', paneId),
  /** Permanent: the agent loses reads and writes on this pane. No call reconnects it. */
  browserDisconnect: (paneId: string): Promise<boolean> =>
    ipcRenderer.invoke('browser:disconnect', paneId),
  /** Pause agent writes for 10 minutes; resolves the epoch ms the pause ends, or null if refused. */
  browserPause: (paneId: string): Promise<number | null> =>
    ipcRenderer.invoke('browser:pause', paneId),
  browserResume: (paneId: string): Promise<boolean> => ipcRenderer.invoke('browser:resume', paneId),
  /** T572 U5: zoom the pane's page one ladder step, or back to 100% (refused in device mode). Resolves the factor. */
  browserZoom: (payload: {
    paneId: string
    action: 'in' | 'out' | 'reset'
  }): Promise<number | null> => ipcRenderer.invoke('browser:zoom', payload),
  /** T572 U5: the device picker: the same argument shape `browser_emulate` takes (plus `rotate`). */
  browserEmulate: (payload: {
    paneId: string
    patch: BrowserEmulatePatch
  }): Promise<{ ok: true } | { ok: false; detail: string }> =>
    ipcRenderer.invoke('browser:emulate', payload),
  /** T572 U5: answer the "Save to .harnu/out/downloads/?" prompt. */
  browserDownloadDecision: (payload: { paneId: string; allow: boolean }): Promise<boolean> =>
    ipcRenderer.invoke('browser:downloadDecision', payload),
  /** The operator's per-pane "Allow network" switch on a page pane (T569 U2). Operator only. */
  browserSetAllowNetwork: (payload: { paneId: string; allow: boolean }): Promise<boolean> =>
    ipcRenderer.invoke('browser:setAllowNetwork', payload),
  /** Switch point-and-comment on or off for a pane (T573). Operator only; no verb reaches it. */
  browserOverlaySet: (payload: {
    paneId: string
    active: boolean
    hint: string
    exitHint: string
    theme: OverlayTheme
  }): Promise<boolean> => ipcRenderer.invoke('browser:overlaySet', payload),
  /** The pins and the open composer of a pane (T573). */
  browserCommentState: (paneId: string): Promise<CommentPaneState | null> =>
    ipcRenderer.invoke('browser:commentState', paneId),
  /** Open the docked composer on a pin, or close it (`pinId: null`). */
  browserCommentOpen: (payload: { paneId: string; pinId: string | null }): Promise<boolean> =>
    ipcRenderer.invoke('browser:commentOpen', payload),
  /** Keep the text typed in the composer as a draft on its pin. */
  browserCommentSave: (payload: {
    paneId: string
    pinId: string
    text: string
  }): Promise<boolean> => ipcRenderer.invoke('browser:commentSave', payload),
  /** Drop a draft pin (an empty composer closed with Esc). */
  browserCommentDiscard: (payload: { paneId: string; pinId: string }): Promise<boolean> =>
    ipcRenderer.invoke('browser:commentDiscard', payload),
  /** Send the named pins, or every saved draft, to a session as one `[harnu-comment]` turn. */
  browserCommentSubmit: (payload: {
    paneId: string
    which: string[] | 'drafts'
    sessionId: string | null
  }): Promise<CommentSubmitResult> => ipcRenderer.invoke('browser:commentSubmit', payload),
  onBrowserCommentState: (cb: (state: CommentPaneState) => void): (() => void) =>
    subscribe('browser:commentState', cb),
  onBrowserState: (cb: (state: BrowserPaneState) => void): (() => void) =>
    subscribe('browser:state', cb),
  /** T574: what to keep on a pane in `helpers.json` so a restart can restore it (pins, scroll). */
  onBrowserPersist: (cb: (e: BrowserPersistEvent) => void): (() => void) =>
    subscribe('browser:persist', cb),
  onBrowserFreeze: (cb: (p: { paneId: string; dataUrl: string | null }) => void): (() => void) =>
    subscribe('browser:freeze', cb),
  onBrowserUnfreeze: (cb: (p: { paneId: string }) => void): (() => void) =>
    subscribe('browser:unfreeze', cb),
  /** Tabs shell S-11: the page that holds the keyboard now, from its own focus and blur (`null`: none). */
  onBrowserKeyboard: (
    cb: (p: { paneId: string | null; tabId: string | null }) => void
  ): (() => void) => subscribe('browser:keyboard', cb),
  /** Tabs shell S-11: the window lost the focus during a drag; end it without a drop. */
  onBrowserDragCancel: (cb: () => void): (() => void) => subscribe('browser:dragCancel', cb),
  /** Tabs shell S-11: the operator pressed the mouse in a page (never an agent's click). */
  onBrowserPagePointerDown: (cb: (p: { paneId: string }) => void): (() => void) =>
    subscribe('browser:pagePointerDown', cb),
  /** S-11 delta 1: the page that held the keyboard went away, and the app's window took it back. */
  onBrowserKeyboardBack: (cb: (p: { paneId: string }) => void): (() => void) =>
    subscribe('browser:keyboardBack', cb),
  onBrowserChord: (cb: (p: { paneId: string; chord: string }) => void): (() => void) =>
    subscribe('browser:chord', cb),
  onBrowserActivity: (
    cb: (p: {
      paneId: string
      /** The tab a verb named (browser tabs); `word` is the PANE's word, `tabWord` that tab's. */
      tabId?: string
      word: BrowserActivityWord
      tabWord?: BrowserActivityWord
    }) => void
  ): (() => void) => subscribe('browser:activity', cb),
  /**
   * A pane main made for the renderer to place: a tab moved to a new pane, which keeps the opener's `openedBy`,
   * owner and name. (A page's new window is a tab of its opener's pane, not a pane.)
   */
  onBrowserPopup: (
    cb: (p: {
      paneId: string
      worktreePath: string
      url: string
      partition: 'operator' | 'agent'
      openedBy?: 'operator' | 'agent'
      ownerSessionId?: string | null
      name?: string
    }) => void
  ): (() => void) => subscribe('browser:popup', cb),
  // ---- Browser tabs (browser-tabs S-2): the operator's tab operations; main owns every tab. ----
  /** Add a tab to a pane (right of `afterTabId`, active unless `background`); `hostView: 'start'` = no address. */
  browserTabNew: (paneId: string, opts: BrowserTabNewOptions = {}): Promise<BrowserTabResult> =>
    ipcRenderer.invoke('browser:tab:new', { paneId, ...opts }),
  /** Close a tab; the last tab closes the pane (`paneClosed: true`). */
  browserTabClose: (paneId: string, tabId: string): Promise<BrowserTabCloseResult> =>
    ipcRenderer.invoke('browser:tab:close', { paneId, tabId }),
  browserTabActivate: (paneId: string, tabId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('browser:tab:activate', { paneId, tabId }),
  /** A new tab right of `tabId` loading the same address, without history or scroll. */
  browserTabDuplicate: (paneId: string, tabId: string): Promise<BrowserTabResult> =>
    ipcRenderer.invoke('browser:tab:duplicate', { paneId, tabId }),
  /** "Move to a new pane": main makes the pane and sends `browser:popup` to place it below this one. */
  browserTabMoveToPane: (paneId: string, tabId: string): Promise<BrowserTabMoveResult> =>
    ipcRenderer.invoke('browser:tab:move-to-pane', { paneId, tabId }),
  browserTabReload: (paneId: string, tabId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('browser:tab:reload', { paneId, tabId }),
  /** "Reload when it is up" on an error tab: `on` starts the TCP poll of its local origin, `false` cancels it. */
  browserTabReloadWhenUp: (paneId: string, tabId: string, on: boolean): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('browser:tab:reload-when-up', { paneId, tabId, on }),
  /** The start page's "Running in this folder": the folder's Docker and terminal servers (browser-tabs S-5). */
  browserStartServers: (
    folder: string
  ): Promise<Array<{ name: string; url: string; source: string }>> =>
    ipcRenderer.invoke('browser:start:servers', folder),
  /** The start page's "Recent": the folder's newest sites, at most 8 (browser-tabs S-5). */
  browserStartRecent: (
    folder: string
  ): Promise<Array<{ title: string; url: string; host: string }>> =>
    ipcRenderer.invoke('browser:start:recent', folder),
  /** The operator focused this pane's header or address bar: main stamps its `lastFocusedAt` (browser-tabs S-4). */
  browserPaneFocused: (paneId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('browser:pane:focused', paneId),

  // Per-folder agent-control OPT-OUT: block agents in this folder + its subtree
  // (folder context menu toggle / Settings → Control server).
  userProjectsSetAgentDenied: (targetPath: string, denied: boolean): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:setAgentDenied', { targetPath, denied }),
  // T52: rename a folder's sidebar label (blank resets to the basename).
  userProjectsSetAlias: (targetPath: string, alias: string): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:setAlias', { targetPath, alias }),
  // T52: per-folder "use branch name as label" auto-alias opt-in.
  userProjectsSetAliasFromBranch: (
    targetPath: string,
    enabled: boolean
  ): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:setAliasFromBranch', { targetPath, enabled }),
  // T106 (D6): per-repo "auto-organize conversation into draft cards" toggle
  // (folder menu). `get` resolves the effective value (own, else inherited
  // from the parent repo for a canonical worktree, else default ON).
  userProjectsGetAutoOrganize: (targetPath: string): Promise<boolean> =>
    ipcRenderer.invoke('userProjects:getAutoOrganize', targetPath),
  userProjectsSetAutoOrganize: (
    targetPath: string,
    enabled: boolean
  ): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:setAutoOrganize', { targetPath, enabled }),
  // BUG-197: per-repo In Progress WIP ceiling (default 5, clamped 1…10). `get` is the
  // effective value (own, else the parent repo's); `set` returns the new effective one.
  userProjectsGetWipLimit: (targetPath: string): Promise<number> =>
    ipcRenderer.invoke('userProjects:getWipLimit', targetPath),
  userProjectsSetWipLimit: (targetPath: string, limit: number): Promise<number> =>
    ipcRenderer.invoke('userProjects:setWipLimit', { targetPath, limit }),
  // T5: per-repo "Move cards to Review when a PR opens" (default on). `get` is the
  // effective value (own, else the parent repo's); `set` returns the new effective one.
  userProjectsGetReviewOnPrOpen: (targetPath: string): Promise<boolean> =>
    ipcRenderer.invoke('userProjects:getReviewOnPrOpen', targetPath),
  userProjectsSetReviewOnPrOpen: (targetPath: string, enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('userProjects:setReviewOnPrOpen', { targetPath, enabled }),
  // T344: per-folder "new sessions start as Orchestrator" default (FolderMenu
  // toggle). EXACT-PATH ONLY — unlike auto-organize, `get` never inherits a
  // parent repo's value for a linked worktree (AC-5).
  userProjectsGetOrchestratorDefault: (targetPath: string): Promise<boolean> =>
    ipcRenderer.invoke('userProjects:getOrchestratorDefault', targetPath),
  userProjectsSetOrchestratorDefault: (
    targetPath: string,
    enabled: boolean
  ): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:setOrchestratorDefault', { targetPath, enabled }),
  // T481: per-folder "let agents read terminals I open" opt-in (FolderMenu toggle).
  // EXACT-PATH ONLY — a linked worktree never inherits its parent repo's value.
  userProjectsSetTerminalRead: (
    targetPath: string,
    enabled: boolean
  ): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:setTerminalRead', { targetPath, enabled }),
  // T571: per-folder "let agents read browser panes I open" opt-in (FolderMenu toggle), exact path only.
  userProjectsSetBrowserRead: (
    targetPath: string,
    enabled: boolean
  ): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:setBrowserRead', { targetPath, enabled }),
  // T571: replace a folder's trusted dev hosts (Trusted dev hosts dialog). Operator-only: no MCP verb exists.
  userProjectsSetBrowserTrustedHosts: (
    targetPath: string,
    hosts: string[]
  ): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:setBrowserTrustedHosts', { targetPath, hosts }),
  // T191: "Set parent folder" / "Clear parent folder" (folder menu) — the manual
  // override for the `bornFrom` lineage edge. Pass `null` to clear.
  userProjectsSetBornFrom: (
    targetPath: string,
    bornFrom: string | null
  ): Promise<UserProjectsPayload> =>
    ipcRenderer.invoke('userProjects:setBornFrom', { targetPath, bornFrom }),
  // T191: sibling worktrees of the same repo — the "Set parent folder" submenu's
  // candidate list.
  userProjectsListBornFromCandidates: (
    repoId: string,
    excludePath: string
  ): Promise<Array<{ path: string; alias: string }>> =>
    ipcRenderer.invoke('userProjects:listBornFromCandidates', { repoId, excludePath }),

  // T98: "Promote to orchestrator" session context-menu toggle. `arm`/`disarm`
  // delegate to `orchestrator-guard.ts` (T109's Harnu-managed guard); `list`
  // hydrates the renderer's visible-role mirror at store init.
  orchestratorArm: (sessionId: string, folder: string): Promise<void> =>
    ipcRenderer.invoke('orchestratorGuard:arm', { sessionId, folder }),
  orchestratorDisarm: (sessionId: string): Promise<void> =>
    ipcRenderer.invoke('orchestratorGuard:disarm', sessionId),
  orchestratorListArmed: (): Promise<string[]> => ipcRenderer.invoke('orchestratorGuard:list'),

  // BUG-54 (D8): the terminal ledger's last-shutdown record. `errored`/`done`
  // states themselves need no new channel — they restore over the existing
  // `claude:hook` subscription below. T167 will consume this for `interrupted`.
  fleetLastShutdown: (): Promise<LastShutdownWire | null> =>
    ipcRenderer.invoke('fleet:lastShutdown'),

  // CommandBridge: correlated dispatch from main → renderer actuation → ack.
  // Wired by `stores/command-dispatch.ts`; the renderer-ready handshake opens
  // the dispatch gate so main never actuates against an unsubscribed window.
  onRendererCommand: (cb: (msg: RendererCommandMessage) => void): (() => void) =>
    subscribe('renderer:command', cb),
  rendererCommandAck: (requestId: string, result: unknown): Promise<void> =>
    ipcRenderer.invoke('renderer:command:ack', { requestId, result }),
  rendererReady: (): void => ipcRenderer.send('renderer:ready'),
  /**
   * This card (ADR-0003): report that an MCP agent's synthetic session id
   * migrated to a real, on-disk session — the materialization signal
   * `create_session`'s ACK awaits before ever claiming `ok:true`. Fire-and-
   * forget (`send`, not `invoke`): the store's migration codepath must never
   * block on this.
   */
  notifySessionMaterialized: (info: {
    syntheticId: string
    sessionId: string
    folder: string
  }): void => ipcRenderer.send('renderer:session-materialized', info),

  // Session-ready gate (single channel; payload carries the sessionKey).
  onSessionReady: (cb: (p: SessionReadyWire) => void): (() => void) =>
    subscribe('pty:sessionReady', cb),
  /** Resolve the live PTY id for a session key, or `null` if none is running. */
  ptyIdForSession: (sessionKey: string): Promise<string | null> =>
    ipcRenderer.invoke('pty:idForSession', sessionKey),

  // Worktree auto-adopt: a created worktree appears in the sidebar grouped under its repo.
  onFolderAdopted: (cb: (p: FolderAdoptedWire) => void): (() => void) =>
    subscribe('folders:adopted', cb),
  onFolderRemoved: (cb: (p: FolderRemovedWire) => void): (() => void) =>
    subscribe('folders:removed', cb),

  // T171: a watched markdown pane's backing file changed on disk (path only —
  // the renderer re-reads via the existing confined markdownRead).
  onMarkdownChanged: (cb: (p: MarkdownChangedWire) => void): (() => void) =>
    subscribe('markdown:changed', cb),

  // T218 U1: a watched canvas pane's backing file changed on disk (path only —
  // the renderer re-reads via the confined canvasRead, then decides per §7.3
  // whether to reload silently or raise the stale-on-disk banner).
  onCanvasChanged: (cb: (p: CanvasChangedWire) => void): (() => void) =>
    subscribe('canvas:changed', cb),

  // Worktree IPC (UI-only create/list/remove; `remove` is never exposed to an agent).
  worktreeCreate: (args: {
    repoPath: string
    branch: string
    baseRef?: string
    /**
     * T44 S2: check out an EXISTING local/remote branch (PR review) instead of
     * cutting a new one. When set, `branch` only names the worktree directory.
     */
    ref?: string
    /** When set, main streams per-stage progress on `worktree:progress:<id>`. */
    id?: string
    /** T61: the New-worktree dialog's "inherit agent control" opt-out (unchecked). */
    optOutInherit?: boolean
  }): Promise<{
    path: string
    base: string
    branch: string
    /**
     * BUG-40 §3.1: the SAME payload `folders:adopted` broadcasts, echoed
     * directly in this call's own resolution — a caller that needs the folder
     * registered before it does anything else (e.g. `RoadmapBoard.vue`'s
     * `spawnAndBind`, which used to lose the 250ms `onFolderAdopted` debounce
     * race) can register it synchronously instead of waiting on that push.
     */
    adopted: FolderAdoptedWire
    warnings: string[]
    /** BUG-40 §3.5 / BUG-50 absorbed: non-blocking slug-collision warning. */
    existingWork?: ExistingWorkMatch[]
  }> => ipcRenderer.invoke('worktree:create', args),
  /** T61: whether a create in this repo/branch offers agent-control inheritance. */
  worktreeInheritOffer: (args: {
    repoPath: string
    branch: string
    baseRef?: string
  }): Promise<boolean> => ipcRenderer.invoke('worktree:inheritOffer', args),
  /** Subscribe to a create's per-stage progress (pair the `id` with `worktreeCreate`). */
  onWorktreeProgress: (id: string, cb: (ev: WorktreeProgress) => void): (() => void) =>
    subscribe(`worktree:progress:${id}`, cb),
  worktreeList: (args: { repoPath: string }): Promise<unknown[]> =>
    ipcRenderer.invoke('worktree:list', args),
  // Local + remote branches of the repo, for the New-worktree base-ref select.
  worktreeBranches: (args: { repoPath: string }): Promise<BranchRef[]> =>
    ipcRenderer.invoke('worktree:branches', args),
  // Read-only dry-run: resolve the plan (target/base/seed/commands) + AC6
  // pre-checks WITHOUT mutating anything, for the New-worktree dialog preview.
  worktreePlan: (args: {
    repoPath: string
    branch: string
    baseRef?: string
    /** T44 S2: preview a checkout of this existing ref instead of a new-branch create. */
    ref?: string
  }): Promise<WorktreePlanResult> => ipcRenderer.invoke('worktree:plan', args),
  worktreeRemove: (args: {
    repoPath: string
    worktreePath: string
    force?: boolean
    deleteBranch?: boolean
  }): Promise<{ alreadyGone: boolean }> => ipcRenderer.invoke('worktree:remove', args),

  // ---- PR Stack Canvas (T198, UI-only; read-only against GitHub) -----------
  /**
   * Merge-chain graph of one repo's open PRs. Scoped per repo on purpose: the
   * arrangement rule is "every chain converges on ONE base node", and two
   * repos have no common default branch to converge on.
   *
   * `worktrees` is passed IN so the Reaper's verdict is reused rather than
   * recomputed — the canvas and the Cleanup view must never disagree about
   * whether a worktree is done with.
   */
  prStackLoad: (
    repoPath: string,
    worktrees?: PrStackWorktree[],
    /**
     * `background: true` marks the canvas' interval refresh: main skips it (and hands back the last
     * snapshot) while the GitHub budget is `low` or `exhausted`. A load on open, and the manual
     * refresh, never pass it (T611). `opening: true` marks a canvas being shown: it runs, and takes the
     * shared pull request read while that is fresh; the manual refresh passes neither and reads GitHub.
     */
    opts?: { background?: boolean; opening?: boolean }
  ): Promise<PrStackSnapshot> => ipcRenderer.invoke('pr-stack:load', repoPath, worktrees, opts),
  /**
   * T83: the canvas of what Harnu already knows about the repo, at once and without asking GitHub;
   * `null` when nothing is known. `fetchedAt` is the age of its pull requests, which can be days.
   */
  prStackLast: (repoPath: string, worktrees?: PrStackWorktree[]): Promise<PrStackSnapshot | null> =>
    ipcRenderer.invoke('pr-stack:last', repoPath, worktrees),
  /**
   * Option+click on a PR link in a transcript: `{ prNumber }` when `url` is an
   * OPEN pull request of the folder's own repo (checked with `gh`), else `null`.
   */
  prStackResolveLink: (folderPath: string, url: string): Promise<{ prNumber: number } | null> =>
    ipcRenderer.invoke('pr-stack:resolveLink', folderPath, url),
  /** Foreground-refresh prefs (Settings → PR Stack). Whole-object GET/PUT. */
  prStackPrefs: (): Promise<PrStackPrefs> => ipcRenderer.invoke('pr-stack:prefs'),
  prStackSetPrefs: (prefs: PrStackPrefs): Promise<PrStackPrefs> =>
    ipcRenderer.invoke('pr-stack:setPrefs', prefs),

  // ---- GitHub API budget (T611) -----------------------------------------------
  /** The budget now: both buckets, the throttle state, who spent it, the last hour, the pace. */
  githubBudgetSnapshot: (): Promise<GithubBudgetSnapshot> =>
    ipcRenderer.invoke('github-budget:snapshot'),
  /** Throttle prefs (threshold, check delivered missions, pause PR Stack, notify). Whole-object GET/PUT. */
  githubBudgetPrefs: (): Promise<GithubBudgetPrefs> => ipcRenderer.invoke('github-budget:prefs'),
  githubBudgetSetPrefs: (prefs: GithubBudgetPrefs): Promise<GithubBudgetPrefs> =>
    ipcRenderer.invoke('github-budget:setPrefs', prefs),
  /** Pushed on every poll, every throttle transition and every prefs change. */
  onGithubBudgetChanged: (cb: (snapshot: GithubBudgetSnapshot) => void): (() => void) => {
    const handler = (_e: unknown, snapshot: GithubBudgetSnapshot): void => cb(snapshot)
    ipcRenderer.on('github-budget:changed', handler)
    return () => ipcRenderer.removeListener('github-budget:changed', handler)
  },

  // ---- Quit guard (T579) ------------------------------------------------------
  /** Settings → General: "Confirm before quitting while agents are working". Whole-object GET/PUT. */
  quitGuardPrefs: (): Promise<QuitGuardPrefs> => ipcRenderer.invoke('quit-guard:prefs'),
  quitGuardSetPrefs: (prefs: QuitGuardPrefs): Promise<QuitGuardPrefs> =>
    ipcRenderer.invoke('quit-guard:setPrefs', prefs),
  /**
   * Main is about to show the native "agents still working" dialog and asks for readable
   * session names + translated copy; answer with `quitGuardLabelsReply` (it falls back after ~400 ms).
   */
  onQuitGuardLabelsRequest: (
    cb: (req: { requestId: number; ids: string[]; maxNames: number }) => void
  ): (() => void) => {
    const handler = (
      _e: unknown,
      req: { requestId: number; ids: string[]; maxNames: number }
    ): void => cb(req)
    ipcRenderer.on('quitGuard:labelsRequest', handler)
    return () => ipcRenderer.off('quitGuard:labelsRequest', handler)
  },
  quitGuardLabelsReply: (reply: {
    requestId: number
    labels: Record<string, string>
    strings: QuitDialogStrings
  }): void => ipcRenderer.send('quitGuard:labelsReply', reply),

  // ---- Mission progress (T370, T358 S9; UI-only, never exposed to an agent) --
  /**
   * Every open mission in the repos of `folders`, as `mission_get` projects it
   * (stored fields + the `derived` block) plus a structured `you` item and the
   * close door's current refusal. Read-only.
   */
  missionList: (folders: string[]): Promise<MissionListResult> =>
    ipcRenderer.invoke('mission:list', folders),
  /**
   * The operator's doors — approve a draft, approve a staged re-scope, tick a
   * human step, close a delivered mission. The only writes the mission UI
   * makes; no MCP verb reaches them. A refusal comes back `{ ok: false, error }`.
   */
  missionOperatorDoor: (door: MissionDoor): Promise<MissionDoorResult> =>
    ipcRenderer.invoke('mission:operatorDoor', door),
  /** Campaign spec §4 — Choose: the operator picks an option of a decision node. */
  missionChoose: (args: {
    root: string
    missionId: string
    stepId: string
    index: number
  }): Promise<MissionDoorResult> => ipcRenderer.invoke('mission:choose', args),
  // ---- Missions v4 (S-16a; UI-only, read by the Mission dropdown from S-17 on — nothing calls these yet) --
  /**
   * The view of one mission for the Mission dropdown: the detail, the close warnings, the staged Done when
   * and the session history, for the mission a session is attached to or one named by id. It reads and
   * never writes. Send the answered `missionId` back on later calls: a call that names it reads one record.
   */
  missionV4View: (args: MissionV4ViewRequest): Promise<MissionV4ViewReply> =>
    ipcRenderer.invoke('mission:v4View', args),
  /**
   * The operator's doors on a v4 record (mark, clear a blocker, approve a Done when, close, allow or deny
   * a join, attach from the picker). The only writes the Mission dropdown makes; no MCP verb reaches them.
   */
  missionV4Door: (door: MissionV4Door): Promise<MissionV4DoorReply> =>
    ipcRenderer.invoke('mission:v4Door', door),
  /**
   * Whether the paths a step's links name still exist, and whether each is a file or a folder (the mission
   * dropdown's Links block). Read-only: it reads metadata only. Keyed by the path asked.
   */
  missionPathKinds: (paths: string[]): Promise<Record<string, MissionPathKind>> =>
    ipcRenderer.invoke('mission:pathKinds', paths),
  /**
   * The hand-off (S-16b): the only thing that changes who leads a mission, and the operator's. Harnu
   * starts a normal session with the mission summary as its first prompt, waits for its real id, then
   * writes once: the old leader becomes `worked`, the new session leads. A start that fails or times
   * out changes nothing. Answers the outcome and the new session id, never the record.
   */
  missionHandOff: (args: { folder: string; missionId: string }): Promise<MissionHandOffReply> =>
    ipcRenderer.invoke('mission:handOff', args),

  // ---- Review pane (T164; UI-only, never exposed to an agent) --------------
  /**
   * Everything about "branch X vs base Y" in one round-trip: the parsed
   * branch-vs-base diff plus the evidence header's receipts and its structured
   * discrepancies. Works with no remote and no `gh` — git-only evidence is a
   * first-class result, not a degraded one, so this never rejects for a missing
   * PR (PRD AC4).
   */
  reviewLoad: (args: ReviewLoadArgs): Promise<ReviewSnapshot> =>
    ipcRenderer.invoke('review:load', args),
  /**
   * The repo's sensitive-path globs. Operator-owned and agent-unreadable by
   * design, exactly like the model routing table: no MCP verb touches the file
   * these come from.
   */
  reviewBlastRadius: (folder: string): Promise<BlastRadiusConfig> =>
    ipcRenderer.invoke('review:blastRadius', folder),
  reviewSetBlastRadius: (folder: string, config: BlastRadiusConfig): Promise<BlastRadiusConfig> =>
    ipcRenderer.invoke('review:setBlastRadius', folder, config),
  /**
   * Mark ONE file as read, or unread (T243). Local always; pushed to GitHub's
   * own `viewerViewedState` when the snapshot carried a PR node id.
   *
   * A point edit by design — the pane patches the file it touched and nothing
   * else. Re-loading the snapshot to reflect a mark would re-seed every other
   * file's expand/collapse state, which is the "loses their place" problem this
   * whole surface exists to fix, self-inflicted on every click.
   */
  reviewSetViewed: (args: ReviewSetViewedArgs): Promise<ReviewSetViewedResult> =>
    ipcRenderer.invoke('review:setViewed', args),
  /**
   * Submit a review to GitHub — approve, request changes, or comment (T244).
   *
   * The pane's ONE write, and the only thing anywhere in Harnu that speaks under
   * the operator's GitHub identity. It runs `gh pr review`, so Harnu never holds
   * a token; the body travels over stdin, never argv.
   *
   * **A human gesture reaches this and nothing else does.** There is no MCP
   * verb behind it, no session and no skill: approving someone's code is an
   * accept door, and those stay shut to everything but a person. The main-side
   * guard re-reads the PR's base and the reviewed ref's sha before it spawns
   * anything, and refuses — with a named reason — when the diff on screen is
   * not the diff being approved.
   */
  reviewSubmitReview: (args: ReviewSubmitArgs): Promise<ReviewSubmitResult> =>
    ipcRenderer.invoke('review:submitReview', args),
  /** Fires after a blast-radius edit so an open pane re-flags its files. */
  onReviewBlastRadiusChanged: (
    cb: (payload: { folder: string; globs: string[] }) => void
  ): (() => void) => subscribe('review:blastRadiusChanged', cb),
  /**
   * Keep the open review companion's view of the selection up to date (T257): the selection
   * store sends every change, debounced, as a hidden context row. It is not an MCP verb, and the request carries
   * coordinates, never text — `main` reads the lines itself. Resolves, never rejects: a refusal
   * is `{ ok:false, refusal }` with a stable code; the delivery that follows arrives as
   * `review:selection:state` events.
   */
  reviewSelectionSend: (req: SelectionSendRequest): Promise<SelectionSendResult> =>
    ipcRenderer.invoke('review:selection:send', req),
  /**
   * The exact text a send would carry, for "Copy as text". Needs git and nothing else, so it
   * works with no companion, no mod and no binding. Sends nothing.
   */
  reviewSelectionCompose: (req: SelectionComposeRequest): Promise<SelectionComposeResult> =>
    ipcRenderer.invoke('review:selection:compose', req),
  /** A delivery moved along (queued → delivered → asked → answered, or an outcome). Codes only. */
  onReviewSelectionState: (cb: (ev: SelectionStateEvent) => void): (() => void) =>
    subscribe('review:selection:state', cb),

  // ---- Reaper cleanup engine (UI-only; never exposed to an agent) -----------
  /** The last computed snapshot, or `null` before the first scan this session. */
  reaperSnapshot: (): Promise<ReaperSnapshot | null> => ipcRenderer.invoke('reaper:snapshot'),
  /** Scan every known repo (bypassing the gh cache when `force`). */
  reaperScan: (force?: boolean): Promise<ReaperSnapshot> =>
    ipcRenderer.invoke('reaper:scan', force),
  /** Clean one harvestable item; re-scans its repo and pushes `reaper:update`. */
  reaperClean: (payload: { itemId: string; deleteRemote: boolean }): Promise<CleanResult> =>
    ipcRenderer.invoke('reaper:clean', payload),
  /** Batch-clean; streams `reaper:progress` per item, then re-scans affected repos. */
  reaperSweep: (payload: { itemIds: string[]; deleteRemote: boolean }): Promise<CleanResult[]> =>
    ipcRenderer.invoke('reaper:sweep', payload),
  /** Recent tombstones (newest first) for the "Recent cleanups" list. */
  reaperJournal: (): Promise<Tombstone[]> => ipcRenderer.invoke('reaper:journal'),
  /** Dehydrate items (T250): per-item guarded removal; streams `reaper:dehydrateProgress`, then re-scans. */
  reaperDehydrate: (payload: { itemIds: string[] }): Promise<DehydrateResult[]> =>
    ipcRenderer.invoke('reaper:dehydrate', payload),
  /** Rehydrate one item (T250): re-runs the manifest's `setup`, then re-scans its repo. */
  reaperRehydrate: (payload: { itemId: string }): Promise<RehydrateResult> =>
    ipcRenderer.invoke('reaper:rehydrate', payload),
  onReaperDehydrateProgress: (cb: (result: DehydrateResult) => void): (() => void) =>
    subscribe('reaper:dehydrateProgress', cb),
  onReaperUpdate: (cb: (snap: ReaperSnapshot) => void): (() => void) =>
    subscribe('reaper:update', cb),
  onReaperProgress: (cb: (result: CleanResult) => void): (() => void) =>
    subscribe('reaper:progress', cb),
  /** Current background-scan prefs (interval, kill switch, protected branches, ...). */
  reaperPrefs: (): Promise<ReaperPrefs> => ipcRenderer.invoke('reaper:prefs'),
  /** Whole-object write; reschedules the background timer. */
  reaperSetPrefs: (prefs: ReaperPrefs): Promise<ReaperPrefs> =>
    ipcRenderer.invoke('reaper:setPrefs', prefs),
  /** Fires after a background tick finds items that just became harvestable. */
  onReaperHarvestable: (cb: (alert: HarvestableAlert) => void): (() => void) =>
    subscribe('reaper:harvestable', cb),

  // ---- Workspace GC (UI-only; never exposed to an agent) --------------------
  /** The last gather: buckets, orphan volumes, prefs, last cycle. `refresh` regathers first. */
  gcSnapshot: (opts?: { refresh?: boolean }): Promise<GcSnapshot> =>
    ipcRenderer.invoke('gc:snapshot', opts),
  /**
   * Clean bundles or orphan volumes (`volume:<name>` ids) as a background job. Returns at
   * once; progress streams on `gc:progress` and the job ends with `gc:done`. A Needs review
   * item or an orphan volume needs its own id in `confirmed`, and every id needs its facts in
   * `expected`; see `GcCleanOptions`.
   */
  gcClean: (ids: string[], opts?: GcCleanOptions): Promise<GcCleanAck> =>
    ipcRenderer.invoke('gc:clean', ids, opts),
  gcKeep: (id: string): Promise<GcPrefs> => ipcRenderer.invoke('gc:keep', id),
  gcUnkeep: (id: string): Promise<GcPrefs> => ipcRenderer.invoke('gc:unkeep', id),
  /** "Check again" on a demoted item: forgets its remembered refusal and reprobes it once (read-only). */
  gcRecheck: (id: string): Promise<GcRecheckResult> => ipcRenderer.invoke('gc:recheck', id),
  /**
   * What GitHub and the remote say about these branches, asked when the remove dialog opens (a gather
   * never asks): by bundle id, for branches a merged PR vouches for. Cached ten minutes in main.
   */
  gcRemoteFacts: (ids: string[]): Promise<Record<string, RemoteFacts>> =>
    ipcRenderer.invoke('gc:remoteFacts', ids),
  /** What main sees about a refused item right now: the data a guided Cleanup action shows. */
  gcGuide: (id: string): Promise<GcGuidance> => ipcRenderer.invoke('gc:guide', id),
  /** What the prep journal wants the operator to know: notices until answered, put-back reports until acknowledged. */
  gcRecoveryList: (): Promise<GcRecoveryItem[]> => ipcRenderer.invoke('gc:recovery:list'),
  /** The renderer showed these in Activity: they are not announced again. */
  gcRecoveryAck: (ids: string[]): Promise<void> => ipcRenderer.invoke('gc:recovery:ack', ids),
  /** The operator's answer to a notice: start the containers again, lock the worktree again, or dismiss. */
  gcRecoveryAct: (
    id: string,
    action: GcRecoveryAction
  ): Promise<{ ok: true } | { ok: false; error: string; mismatch?: string }> =>
    ipcRenderer.invoke('gc:recovery:act', { id, action }),
  /** The journal changed (boot recovery finished, a notice was answered). */
  onGcRecoveryChanged: (cb: () => void): (() => void) =>
    subscribe('gc:recovery:changed', () => cb()),
  gcPrefs: (): Promise<GcPrefs> => ipcRenderer.invoke('gc:prefs:get'),
  /** Whole-object write, clamped in main. `keep` and the acknowledgement are not writable here. */
  gcSetPrefs: (prefs: GcPrefs): Promise<GcPrefs> => ipcRenderer.invoke('gc:prefs:set', prefs),
  /** Turns the first, report-only autopilot cycle into real cleaning from the next tick on. */
  gcAckFirstReport: (): Promise<GcPrefs> => ipcRenderer.invoke('gc:ackFirstReport'),
  /** Acknowledges the first shelving report: until then a shelving cycle only lists what it would shelve. */
  gcAckShelveReport: (): Promise<GcPrefs> => ipcRenderer.invoke('gc:shelve:ack'),
  /** Acknowledges the first Docker autonomy report: until then a Docker cycle only records what it would do. */
  gcAckDockerReport: (): Promise<GcPrefs> => ipcRenderer.invoke('gc:docker:ack'),
  /** The per-repo "Clean up worktrees when their PR merges or closes" switch, for each repo given (off by default). */
  gcCleanOnPrMerge: (repos: string[]): Promise<Record<string, boolean>> =>
    ipcRenderer.invoke('gc:cleanOnPrMerge:get', repos),
  /** Sets that switch for one repo; answers the value as saved. */
  gcSetCleanOnPrMerge: (repo: string, enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('gc:cleanOnPrMerge:set', repo, enabled),
  /** Cleanup's Restore button: brings one shelved worktree back by its id (same function a resume uses). */
  gcRestoreShelved: (id: string): Promise<ShelveRestoreAck> =>
    ipcRenderer.invoke('gc:shelve:restore', id),
  /** A shelved worktree came back (a resume, a terminal or the button): the Shelved card should refresh. */
  onGcShelvedChanged: (cb: () => void): (() => void) => subscribe('gc:shelved:changed', () => cb()),
  /** Running, queued and recent jobs, so a reloaded renderer can re-attach. */
  gcJobs: (): Promise<GcJobInfo[]> => ipcRenderer.invoke('gc:jobs'),
  onGcProgress: (cb: (p: GcJobProgress) => void): (() => void) => subscribe('gc:progress', cb),
  onGcDone: (cb: (d: GcJobDone) => void): (() => void) => subscribe('gc:done', cb),
  /**
   * "Ask for an opinion" on Needs review items and orphan volumes. Returns at once; one
   * `gc:opinion:result` per id streams in (a verdict, or `refused`) and the job ends with
   * `gc:opinion:done`. Advisory and read-only: it can never remove anything.
   */
  gcOpinion: (ids: string[]): Promise<GcOpinionAck> => ipcRenderer.invoke('gc:opinion', ids),
  /**
   * The peek: opinions main already holds for items that are still as they were when asked, by
   * id. Never asks the model; a reloaded renderer uses it to restore its chips for free.
   */
  gcOpinionCached: (ids: string[]): Promise<Record<string, GcOpinion>> =>
    ipcRenderer.invoke('gc:opinion:cached', ids),
  /**
   * Deletes the archive refs (`refs/archive/**`) the operator confirmed in one repo. Each is
   * deleted only if it still has the shas it was listed with. Never runs `git gc`.
   */
  gcDeleteArchives: (req: {
    repoPath: string
    archives: Array<{
      namespace: string
      tipSha: string | null
      wipSha: string | null
      members?: Array<{ ref: string; sha: string }>
    }>
  }): Promise<{
    ok: boolean
    deleted: number
    archives: number
    failed: number
    changed: string[]
    unknownRepo?: boolean
    neverClean?: boolean
    protectedArchives?: number
    shelvedArchives?: Array<{ namespace: string; id: string; branch: string | null }>
  }> => ipcRenderer.invoke('gc:archives:delete', req),
  /** "Run git gc now" in one repo, after its own confirm. */
  gcRunArchiveGc: (repoPath: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('gc:archives:gc', repoPath),
  /**
   * "Empty what Harnu moved to the trash": only the entries named by `ids` (the ones the confirm
   * listed), each only while it is still exactly the entry Harnu recorded. Never the user's other trash.
   */
  gcEmptyTrash: (
    ids: string[]
  ): Promise<{
    unsupported: boolean
    emptiedBytes: number
    emptied: number
    missing: number
    skipped: number
    changed: number
    unverifiable: number
    unreachable: number
    failed: number
    location: string | null
  }> => ipcRenderer.invoke('gc:trash:empty', ids),
  onGcOpinionResult: (cb: (r: GcOpinionResult) => void): (() => void) =>
    subscribe('gc:opinion:result', cb),
  onGcOpinionDone: (cb: (d: GcOpinionDone) => void): (() => void) =>
    subscribe('gc:opinion:done', cb),
  /** Fires after every autopilot cycle, whatever it did. */
  onGcCycle: (cb: (r: GcCycleRecord) => void): (() => void) => subscribe('gc:cycle', cb),
  /** Tells main the renderer has recorded these out-of-capacity notices (by pass time), so it stops holding them. */
  gcAckDockerWatchNotices: (ats: number[]): Promise<void> =>
    ipcRenderer.invoke('gc:docker:watch:ack', ats),
  /** Fires when the Docker capacity watcher's pass changed something (U3.6); a quiet machine sends nothing. */
  onGcDockerWatch: (cb: (r: GcDockerWatchRecord) => void): (() => void) =>
    subscribe('gc:docker:watch', cb),

  // ---- Containers (T320) ------------------------------------------------------
  /** The last snapshot, or `null` before the first scan this session. */
  containersSnapshot: (): Promise<ContainersSnapshot | null> =>
    ipcRenderer.invoke('containers:snapshot'),
  /** Scan docker now; also pushes `containers:update`. */
  containersScan: (): Promise<ContainersSnapshot> => ipcRenderer.invoke('containers:scan'),
  /** Stop / start / remove. Main enforces every tier and refuses what they forbid. */
  containersAct: (req: ContainersActRequest): Promise<ContainersActResult> =>
    ipcRenderer.invoke('containers:act', req),
  /** Recent tombstones, newest first. */
  containersJournal: (): Promise<ContainersTombstone[]> => ipcRenderer.invoke('containers:journal'),
  containersPrefs: (): Promise<ContainersPrefs> => ipcRenderer.invoke('containers:prefs'),
  /** Whole-object write, clamped in main; reschedules the background scan. */
  containersSetPrefs: (prefs: ContainersPrefs): Promise<ContainersPrefs> =>
    ipcRenderer.invoke('containers:setPrefs', prefs),
  /** Fires after every scan, background or manual, and after every action. */
  onContainersUpdate: (cb: (snap: ContainersSnapshot) => void): (() => void) =>
    subscribe('containers:update', cb),
  /** Fires once per stack, on the scan where it first becomes a zombie (pref-gated in main). */
  onContainersNewZombies: (cb: (alert: ContainersNewZombiesAlert) => void): (() => void) =>
    subscribe('containers:newZombies', cb),

  // ---- System Monitor (T127 S1) ---------------------------------------------
  // The always-on heap heartbeat (`onMonitorHeap`) feeds the footer gauge and
  // needs no start/stop. The full sampler (`onMonitorSample`) only runs between a
  // `monitorStart`/`monitorStop` pair — refcounted in main, so a double-mount of
  // the takeover pane is safe and one unmount can't silence a still-open sibling.
  onMonitorHeap: (cb: (sample: HeapSample) => void): (() => void) => subscribe('monitor:heap', cb),
  onMonitorSample: (cb: (sample: MonitorSample) => void): (() => void) =>
    subscribe('monitor:sample', cb),
  monitorStart: (): Promise<void> => ipcRenderer.invoke('monitor:start'),
  monitorStop: (): Promise<void> => ipcRenderer.invoke('monitor:stop'),
  monitorPolicyGet: (): Promise<Policy> => ipcRenderer.invoke('monitor:policyGet'),
  monitorPolicySet: (patch: Partial<Policy>): Promise<Policy> =>
    ipcRenderer.invoke('monitor:policySet', patch),
  // ---- Stall monitor (T697) ---------------------------------------------------
  // The renderer's long-task observer reports each task over 50 ms to main, which keeps the one
  // aggregate and the one log. `monitorInjectStall` blocks a thread on purpose (only when the app
  // runs with HARNU_STALL_INJECT=1) so a demo or a test can prove the owner shows up.
  monitorStallEnabled: (): Promise<boolean> => ipcRenderer.invoke('monitor:stallEnabled'),
  monitorOwnerHint: (startMs: number, endMs: number): { owner: string; kind: OwnerKind } | null =>
    eventSpans.best(startMs, endMs),
  monitorStallReport: (batch: StallReportRecord[]): void =>
    ipcRenderer.send('monitor:stallReport', batch),
  monitorInjectStall: (thread: 'main' | 'renderer', ms: number): Promise<boolean> =>
    ipcRenderer.invoke('monitor:injectStall', thread, ms),
  onMonitorInjectStall: (cb: (ms: number) => void): (() => void) =>
    subscribe('monitor:injectStall', cb),

  // ---- Your move (U1) ---------------------------------------------------------
  // The setting (Off / Observe / Live) and the debug list behind Settings → Your move.
  // `yourMoveList` is the open cards plus the newest closed ones; `onYourMoveChanged` fires
  // whenever the store changes, with no payload (re-list). The renderer never names a
  // transcript path: `yourMoveInspectNow` takes a session id and main finds the file.
  yourMovePrefsGet: (): Promise<YourMovePrefsView> => ipcRenderer.invoke('yourMove:prefs:get'),
  yourMoveSetPrefs: (patch: Partial<YourMovePrefs>): Promise<YourMovePrefsView> =>
    ipcRenderer.invoke('yourMove:prefs:set', patch),
  yourMoveList: (): Promise<CardView[]> => ipcRenderer.invoke('yourMove:list'),
  // The Settings pane's list, 25 cards at a time (BUG-277): `total` is every stored card, `cards`
  // the page from `offset`. The pane never asks for the whole list.
  yourMovePage: (args: { offset: number }): Promise<{ total: number; cards: CardView[] }> =>
    ipcRenderer.invoke('yourMove:page', args),
  yourMoveInspectNow: (args: { sessionId: string; folder: string }): Promise<InspectNowResult> =>
    ipcRenderer.invoke('yourMove:inspectNow', args),
  // Start fresh from now (T848): what it would close, then the act itself. Main picks the moment.
  yourMoveFreshPreview: (): Promise<YourMoveFreshPreview> =>
    ipcRenderer.invoke('yourMove:fresh:preview'),
  yourMoveStartFresh: (): Promise<YourMoveFreshResult> =>
    ipcRenderer.invoke('yourMove:fresh:start'),
  onYourMoveChanged: (cb: () => void): (() => void) => subscribe('yourMove:changed', cb),
  // The operator's two exits from a card (U4): close it and log the label. Nothing is sent to
  // the session. `ok:false` means there was nothing to close (unknown, already closed, store down).
  yourMoveExit: (args: {
    cardId: string
    label: 'not-for-me' | 'already-handled'
  }): Promise<YourMoveExitResult> => ipcRenderer.invoke('yourMove:exit', args),

  // ---- Automations (the screen's view id stays `scheduler`) ---------------------------------
  // P4 S-8: the old screen's `scheduler:list`, `:save`, `:setPinned`, `:delete`, `:runNow`,
  // `:tryAgain`, `:stop`, `:runs` and the `scheduler:changed` push went with it; the window reads
  // and writes through `automations*` below.
  // Automations phase 2, S-5: the old delivery watchdogs' review dialog. Remove deletes only the
  // ids passed that are old watchdogs; Keep removes nothing. Either answers the one Your move offer.
  schedulerWatchdogRows: (): Promise<WatchdogRow[]> =>
    ipcRenderer.invoke('scheduler:watchdogs:rows'),
  schedulerWatchdogsKeep: (): Promise<void> => ipcRenderer.invoke('scheduler:watchdogs:keep'),
  schedulerWatchdogsRemove: (ids: string[]): Promise<{ removed: string[] }> =>
    ipcRenderer.invoke('scheduler:watchdogs:remove', ids),
  // Automations P3: the store behind the Automations screen. `runNow` and `stopRun` take one project, or
  // every project without it.
  automationsList: (): Promise<AutomationList> => ipcRenderer.invoke('automations:list'),
  automationsGet: (id: string): Promise<AutomationView | null> =>
    ipcRenderer.invoke('automations:get', id),
  automationsSave: (draft: Partial<AutomationView>): Promise<AutomationView> =>
    ipcRenderer.invoke('automations:save', draft),
  automationsDelete: (id: string): Promise<void> => ipcRenderer.invoke('automations:delete', id),
  automationsSetEnabled: (id: string, enabled: boolean): Promise<AutomationView> =>
    ipcRenderer.invoke('automations:setEnabled', id, enabled),
  automationsRunNow: (id: string, folder?: string): Promise<string[]> =>
    ipcRenderer.invoke('automations:runNow', id, folder),
  automationsStopRun: (id: string, folder?: string): Promise<void> =>
    ipcRenderer.invoke('automations:stopRun', id, folder),
  automationsRuns: (id: string): Promise<AutomationRun[]> =>
    ipcRenderer.invoke('automations:runs', id),
  /**
   * Automations P4: the runs of every automation in one project, started in the last `sinceDays`
   * local days (today included, 1 to 14), newest first. The project detail reads it once per open.
   */
  automationsProjectRuns: (folder: string, sinceDays: number): Promise<AutomationRun[]> =>
    ipcRenderer.invoke('automations:projectRuns', folder, sinceDays),
  /** At most one every 250 ms, with only the automations that changed, and once at local midnight. */
  onAutomationsChanged: (cb: (change: AutomationsChange) => void): (() => void) =>
    subscribe('automations:changed', cb),
  /** Automations P4 S-3: the Needs you rows, red first, then oldest. */
  automationsNeeds: (): Promise<NeedsRow[]> => ipcRenderer.invoke('automations:needs'),
  /** One Needs you button; `folder` is Choose folder's pick. */
  automationsNeedsAct: (req: NeedsActRequest): Promise<NeedsActResult> =>
    ipcRenderer.invoke('automations:needsAct', req),
  /** Automations P5 S-5 (D-12): the project's collaborators with push, for the people picker. */
  automationsCollaborators: (folder: string): Promise<CollaboratorsRead> =>
    ipcRenderer.invoke('automations:collaborators', folder),
  /** At most one every 250 ms, with every row, when they changed. */
  onAutomationsNeedsChanged: (cb: (rows: NeedsRow[]) => void): (() => void) =>
    subscribe('automations:needsChanged', cb),
  // Automations P6: the workers. Every argument must be a plain object (no reactive proxy).
  workersList: (): Promise<WorkersList> => ipcRenderer.invoke('workers:list'),
  /** One worker with its history and sessions, or `null`. */
  workersGet: (id: string): Promise<WorkerDetailView | null> =>
    ipcRenderer.invoke('workers:get', id),
  /** New → Worker. Refused with `WORKER_EXISTS` and the first worker's id for a PR that has one. */
  workersStart: (draft: WorkerDraft): Promise<WorkerAnswer> =>
    ipcRenderer.invoke('workers:start', draft),
  // Haiku over the session's transcript: up to 60 s, so ask after the form is open.
  workersBrief: (req: HandOffBrief): Promise<string> => ipcRenderer.invoke('workers:brief', req),
  /** End it: stops the process and writes nothing to git or GitHub. */
  workersEnd: (id: string): Promise<WorkerAnswer> => ipcRenderer.invoke('workers:end', id),
  /** Stop: cuts the turn in progress; the worker stays and sleeps. */
  workersStop: (id: string): Promise<WorkerAnswer> => ipcRenderer.invoke('workers:stop', id),
  workersWakeNow: (id: string): Promise<WorkerAnswer> => ipcRenderer.invoke('workers:wakeNow', id),
  /** Give it 5 more wakes. */
  workersExtend: (id: string): Promise<WorkerAnswer> => ipcRenderer.invoke('workers:extend', id),
  workersTryAgain: (id: string): Promise<WorkerAnswer> =>
    ipcRenderer.invoke('workers:tryAgain', id),
  /** "Is it done?": Yes, end it / Not yet. */
  workersConfirm: (id: string, yes: boolean): Promise<WorkerAnswer> =>
    ipcRenderer.invoke('workers:confirm', id, yes),
  /** At most one every 250 ms, with every worker, when one changed. */
  onWorkersChanged: (cb: (list: WorkersList) => void): (() => void) =>
    subscribe('workers:changed', cb),
  /** Harnu mod host snapshot (T389): listener state, totals and bindings. Token-free. */
  companionDiagnostics: (): Promise<CompanionDiagnostics> =>
    ipcRenderer.invoke('companion:diagnostics'),
  /**
   * Dev only: mints a spawn token for a throwaway owner so a recipe can drive the real socket.
   * A packaged build registers no handler, so this rejects there.
   */
  companionDevMintSpawn: (): Promise<{ spawnToken: string; runId: string } | null> =>
    ipcRenderer.invoke('companion:devMintSpawn'),
  /**
   * T389 P1W3: the identity claims ("PTY row `key` is session `sid`"), pulled at store init so a
   * window reload loses nothing. A claim never re-keys a row by itself (spec §7.1).
   */
  companionIdentityClaims: (): Promise<{ claims: IdentityClaim[] }> =>
    ipcRenderer.invoke('companion:identityClaims'),
  /**
   * Reports which binder migrated which row (`fireMigrate`), so main can compare it with the
   * claim. Evidence only: it changes nothing.
   */
  companionIdentityOutcome: (o: IdentityOutcome): void =>
    ipcRenderer.send('companion:identityOutcome', o),
  /** The full claim list again, whenever it changes (main pushes the whole list). */
  onCompanionIdentity: (cb: (payload: { claims: IdentityClaim[] }) => void): (() => void) =>
    subscribe('companion:identity', cb),
  /**
   * T389 P1W4: what the Harnu mod surfaces read: the kill switch, whether the notice was shown,
   * and per row its state and the owner of each fact family. Token-free.
   */
  companionStatus: (): Promise<CompanionStatus> => ipcRenderer.invoke('companion:status'),
  /** The kill switch. Off revokes every running mod at once; on reaches new sessions only. */
  companionSetEnabled: (on: boolean): Promise<{ enabled: boolean }> =>
    ipcRenderer.invoke('companion:setEnabled', on),
  /** T585: "Draw reports as cards". Sessions started after the change read it; running ones keep theirs. */
  companionSetReportCards: (on: boolean): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('companion:setReportCards', on),
  /** T589: "Draw agent messages compactly". Sessions started after the change read it; running ones keep theirs. */
  companionSetQuietRows: (on: boolean): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('companion:setQuietRows', on),
  /** Stamps that the one-time notice was rendered; sessions spawned after it carry the mod. */
  companionDisclosureShown: (): Promise<void> => ipcRenderer.invoke('companion:disclosureShown'),
  /** Opens the folder the sessions load the mod from. */
  companionReveal: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('companion:reveal'),
  /** P4W3: the "Harnu mod outside Harnu" switch state: path line, last outside session seen. */
  companionExternalGet: (): Promise<ExternalPaneState> =>
    ipcRenderer.invoke('companion:externalGet'),
  /** P4W3: on writes one entry into the user's Claude settings (call after the confirm); off undoes it. */
  companionExternalSet: (on: boolean): Promise<ExternalSetResult> =>
    ipcRenderer.invoke('companion:externalSet', on),
  /** The parity ledger's report for a stream (evidence for a family's flip). */
  companionParityReport: (stream: string): Promise<ParityReport | null> =>
    ipcRenderer.invoke('companion:parityReport', stream),
  /** Puts a folder on (or off) the Harnu mod's per-folder ramp. IPC only; the file is editable. */
  companionSetFolderActive: (path: string, on: boolean): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('companion:setFolderActive', path, on),
  /** Something the status shows changed (debounced in main). Re-read `companionStatus()`. */
  onCompanionUpdated: (cb: () => void): (() => void) => subscribe('companion:updated', cb),
  /** Dev only: stops and starts the companion listener (LV-P1W3-g). Rejects in a packaged build. */
  companionDevRestartListener: (): Promise<void> =>
    ipcRenderer.invoke('companion:devRestartListener'),
  /**
   * T389 P2W1: "Test Harnu mod channel". Sends a `flush` and a terminal toast to one session and
   * reports the round trip. The refusal is a fixed enum, never text.
   */
  companionPing: (sessionKey: string): Promise<CompanionPingResult> =>
    ipcRenderer.invoke('companion:diagnostics:ping', sessionKey),
  /** Dev only (`HARNU_COMPANION_DEBUG=1`): enqueues through the same gate. Rejects otherwise. */
  companionDebugEnqueue: (req: {
    sessionKey: string
    name: string
    args?: unknown
    textId?: string
    waitMs?: number
  }): Promise<unknown> => ipcRenderer.invoke('companion:debug:enqueue', req)
}

// The quit (typing-path S-3b-2): main asks each window to say it has sent every tab-layout change. The preload
// answers at once, from here and not from the page, so the answer follows everything `tabLayoutsSet` had already
// sent (IPC from one sender is in order) and a page that is busy or gone cannot hold the quit.
ipcRenderer.on('tabLayouts:drain', () => ipcRenderer.send('tabLayouts:drained'))

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore exposed in dts
  window.electron = electronAPI
  // @ts-ignore exposed in dts
  window.api = api
}

export type Api = typeof api
