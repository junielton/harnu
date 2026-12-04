<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type ComponentPublicInstance } from 'vue'
import {
  Archive,
  Bot,
  Clock,
  Plus,
  Recycle,
  RotateCcw,
  ChevronRight,
  Crown,
  Eye,
  EyeOff,
  FolderCog,
  FileCog,
  FolderPlus,
  FolderSearch,
  GitBranch,
  GitFork,
  GraduationCap,
  LayoutList,
  Library,
  NotebookPen,
  NotebookText,
  KanbanSquare,
  PencilLine,
  Puzzle,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquareTerminal,
  Target,
  Globe,
  Tag,
  Trash2,
  Unlink,
  GitPullRequest,
  Code2,
  FolderOpen,
  ExternalLink
} from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { useUiStore } from '../stores/ui'
import { useSessionsStore } from '../stores/sessions'
import { useHelpersStore } from '../stores/helpers'
import { useModesStore } from '../stores/modes'
import { useKeybindingsStore } from '../stores/keybindings'
import type { ShortcutActionId } from '../../../main/keybindings-core'
import { useFolderMenuActions, type FolderAction } from '../composables/useFolderMenuActions'
import { useFolderActions } from '../composables/useFolderActions'
import { useEditorButton } from '../composables/useEditorButton'
import { githubPullsUrlOf, probeGithubPulls } from '../lib/github-pulls'

/**
 * Lucide glyph by icon name (T138: the documented subset an extension's
 * `contributes.modes` entry may pick from) — the registry (main) only ever
 * names the icon as a string, the renderer resolves the component. Unknown
 * (or absent) falls back to `GraduationCap`, same as before T138.
 */
const MODE_ICONS: Record<string, typeof EyeOff> = {
  'graduation-cap': GraduationCap,
  bot: Bot,
  sparkles: Sparkles,
  'shield-check': ShieldCheck
}

/**
 * Right-click context menu for sidebar project rows. Mirrors `SessionMenu`'s
 * structure (Teleport to body, viewport edge-clamping, Esc/outside-click/
 * wheel dismissal, arrow-key navigation) but targets a project by absolute
 * path rather than a session by id.
 *
 * The single action toggles between **Hide** and **Unhide** based on
 * whether the target project is currently in the store's
 * `manuallyHiddenPaths`. The store handles the IPC round-trip; this
 * component only orchestrates dismissal + activation. Future actions
 * (Rename, Remove, Show in Finder, …) can extend the `entries` array below.
 *
 * State lives in `ui.folderMenu`. Mounted once at the App level so the
 * Teleport target (`body`) is stable across sidebar re-renders.
 */

const ui = useUiStore()
const keybindings = useKeybindingsStore()
const sessions = useSessionsStore()
const helpers = useHelpersStore()
const modes = useModesStore()
const { t } = useI18n()
// T486 §3.4: the items' functions, shared with their keybindings (AC-37).
const folderActions = useFolderMenuActions()
// Tabs shell S-10: the Topbar's Open in editor, Open folder and Pull requests on GitHub act on this menu's folder.
const outside = useFolderActions()
const editorButton = useEditorButton()

/**
 * WORKTREE.md creator (T87). Probed when the menu opens so the item reads
 * "Create" (no manifest) vs "Open" (one exists) — the label is cosmetic; the
 * create IPC is idempotent, so acting on a stale "Create" only opens the existing
 * manifest, never clobbers it. `null` = not-yet-probed (default to Create).
 */
const worktreeMdState = ref<{ path: string; exists: boolean; repoRoot: string } | null>(null)

/** Probe the target folder for an existing manifest (drives the item label). */
async function probeWorktreeMd(folderPath: string): Promise<void> {
  worktreeMdState.value = null
  if (!folderPath) return
  try {
    const res = await window.api.worktreeMdProbe(folderPath)
    // Ignore a stale response if the menu re-targeted or closed meanwhile.
    if (menuState.value.projectPath !== folderPath) return
    worktreeMdState.value = { path: res.manifestPath, exists: res.exists, repoRoot: res.repoRoot }
  } catch {
    worktreeMdState.value = null
  }
}

/**
 * T191: sibling worktrees of the target's repo, eligible as a manual
 * `bornFrom` target — probed when the menu opens (mirrors `probeWorktreeMd`).
 * Empty when the target isn't a git folder or has no siblings; drives whether
 * "Set parent folder" appears at all (an empty flyout is worse than no entry).
 */
const bornFromCandidates = ref<Array<{ path: string; alias: string }>>([])

async function probeBornFromCandidates(folderPath: string): Promise<void> {
  bornFromCandidates.value = []
  if (!folderPath) return
  try {
    const list = await sessions.listBornFromCandidates(folderPath)
    // Ignore a stale response if the menu re-targeted or closed meanwhile.
    if (menuState.value.projectPath !== folderPath) return
    bornFromCandidates.value = list
  } catch {
    bornFromCandidates.value = []
  }
}

/** T191: set (or clear, when `bornFrom` is `null`) the target's lineage mother. */
async function onSetParentFolder(folderPath: string, bornFrom: string | null): Promise<void> {
  try {
    await sessions.setFolderBornFrom(folderPath, bornFrom)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    ui.pushToast({
      kind: 'danger',
      title: t('folderMenu.setParentFolderFailed'),
      description: message
    })
  }
}

const menuState = computed(() => ui.folderMenu)

const rootRef = ref<HTMLElement | null>(null)
const focusedIndex = ref(0)
const measuredSize = ref<{ width: number; height: number } | null>(null)

interface MenuItem {
  id: string
  label: string
  icon: typeof EyeOff
  /** Render a 1px divider above this row (groups it into its own block). */
  separatorBefore?: boolean
  /** Destructive action — rendered in `--red` with a red hover (design.md §6). */
  destructive?: boolean
  /** T123: a row with children opens a flyout instead of executing (design.md §6). */
  children?: MenuItem[]
  /**
   * T138: origin badge — a small icon + tooltip rendered after the label.
   * Used to mark an extension-contributed mode so it's never indistinguishable
   * from a builtin one (ADR-0002 §2.2).
   */
  badge?: { icon: typeof EyeOff; title: string }
  /** Absent when the row only opens a flyout (`children`). */
  onSelect?: (projectPath: string) => void | Promise<void>
  /** A row that is always drawn but cannot run yet (or here): dimmed, no hover, `aria-disabled`. */
  disabled?: boolean
  /** The row's tooltip, e.g. why it is disabled. */
  title?: string
}

/**
 * The table action each item runs (T486 §3.4) — its resolved chord shows in the
 * item's trailing hint (§9.2), and only while it has one. Roadmap / PR Stack
 * open this menu's folder, not the active one, so they carry no hint.
 */
const SHORTCUT_OF: Record<string, ShortcutActionId> = {
  'new-session': 'session.newInFolder',
  'toggle-older': 'folder.toggleOlder',
  'toggle-archived': 'folder.toggleArchived',
  'rename-repo': 'repoGroup.rename',
  'reset-repo-name': 'repoGroup.resetName',
  'cleanup-repo': 'repoGroup.cleanup',
  'new-terminal': 'folder.newFolderTerminal',
  rename: 'folder.rename',
  'alias-from-branch': 'folder.toggleBranchAlias',
  boot: 'folder.bootOptions',
  'project-memory': 'folder.projectMemory',
  'notes-today': 'notes.openToday',
  'notes-all': 'notes.open',
  'open-in-editor': 'folder.openInEditor',
  'open-folder': 'folder.openInFileManager',
  'github-pulls': 'folder.openGithubPulls',
  'memory-location': 'folder.memoryLocation',
  'new-folder': 'folder.newSubfolder',
  'open-subfolder': 'folder.openSubfolder',
  'new-worktree': 'folder.newWorktree',
  'worktree-md': 'folder.worktreeMd',
  'worktree-md-agent': 'folder.askAgentWorktreeMd',
  intercept: 'folder.toggleIntercept',
  'auto-organize': 'folder.toggleAutoOrganize',
  'orchestrator-default': 'folder.toggleOrchestratorDefault',
  hide: 'folder.toggleHidden',
  unhide: 'folder.toggleHidden',
  'remove-worktree': 'folder.removeWorktree'
}

function shortcutFor(itemId: string): string {
  const id = SHORTCUT_OF[itemId]
  return id ? keybindings.chordLabel(id) : ''
}

/** Id of the row whose flyout is open (T123). Only one at a time. */
const openFlyout = ref<string | null>(null)
/** Roving-focus index WITHIN the open flyout's children (fix: keyboard trap). */
const flyoutFocusedIndex = ref(0)
/** DOM node of the currently-open flyout, set via the `setFlyoutRef` function ref. */
const flyoutRootRef = ref<HTMLElement | null>(null)
/** Measured flyout size, used by `flyoutMirrored` below (viewport-edge mirroring). */
const flyoutMeasuredSize = ref<{ width: number; height: number } | null>(null)

/** Whether the menu's target project is currently manually hidden. */
const isHidden = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? sessions.manuallyHiddenPaths.has(path) : false
})

/** The folder this menu targets, resolved by absolute path. */
const targetFolder = computed(() => {
  const path = menuState.value.projectPath
  return path ? sessions.findFolderByPath(path) : null
})

/**
 * Whether the Folder menu shows `action` for its target — the rule lives in
 * `useFolderMenuActions` (`folderActionVisible`), shared with the keybindings:
 * the git-only items, Remove worktree only on a linked worktree (AC-T32.2),
 * auto-organize never on one.
 */
function shows(action: FolderAction): boolean {
  const path = menuState.value.projectPath
  return path ? folderActions.visible(action, path) : false
}

/**
 * Whether the target is a git folder at all — i.e. it belongs to a repo
 * (`repoId` set) OR the git probe resolved a branch for it (`gitBranch`
 * non-empty). Gates the lineage entries (Set / Clear parent folder).
 */
const isGitFolder = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? folderActions.isGitFolder(path) : false
})

/**
 * T191: the target's currently recorded lineage mother (if any). Gates
 * whether "Clear parent folder" appears — a folder with no mother has nothing
 * to clear.
 */
const currentBornFrom = computed<string | undefined>(() => targetFolder.value?.bornFrom)

/**
 * Whether the menu's target folder is BLOCKED for agents. Agents may act in every
 * folder by default, so this is the exception, not the rule — it mirrors
 * `agentDeniedPaths`, the same source as the Settings → Control server list.
 */
const isAgentDenied = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? sessions.agentDeniedPaths.has(path) : false
})

/** Block (or unblock) agents in the target folder. Non-destructive. */
async function onToggleAgent(folderPath: string): Promise<void> {
  try {
    await sessions.setFolderAgentDenied(folderPath, !sessions.agentDeniedPaths.has(folderPath))
  } catch {
    /* Swallow: the denylist mirror simply won't flip — no destructive state to undo. */
  }
}

/**
 * Whether the menu's target folder is on the Approval Inbox trust ramp (T30).
 * Mirrors `interceptFolders`, the same source as the Settings → responder ramp.
 */
const isInterceptActive = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? sessions.interceptFolders.has(path) : false
})

/**
 * Whether the menu's target folder currently has "auto-organize conversation
 * into draft cards" ON (T106/D6 — default ON, see `autoOrganizeOffPaths`'s
 * own doc comment). Per REPO only — a linked worktree never gets this entry
 * (see `shows('toggleAutoOrganize')` gating the entries array below); it inherits its
 * main worktree's value server-side.
 */
const isAutoOrganizeOn = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? sessions.isFolderAutoOrganizeOn(path) : true
})

/**
 * Whether the menu's target folder currently has "new sessions start as
 * Orchestrator" ON (T344 — default OFF, per exact folder, no worktree
 * inheritance — see `orchestratorDefaultPaths`'s own doc comment).
 */
const isOrchestratorDefaultOn = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? sessions.orchestratorDefaultPaths.has(path) : false
})

/**
 * Whether the menu's target folder lets agents read the terminals the operator opens
 * (T481 — default OFF, per exact folder, no worktree inheritance — see
 * `terminalReadPaths`'s own doc comment).
 */
const isTerminalReadOn = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? sessions.terminalReadPaths.has(path) : false
})

/** Toggle the `agentTerminalRead` flag for the target folder. Non-destructive. */
async function onToggleTerminalRead(folderPath: string): Promise<void> {
  try {
    await sessions.setFolderTerminalRead(folderPath, !isTerminalReadOn.value)
  } catch {
    /* Swallow: the mirror simply won't flip — no destructive state to undo. */
  }
}

/**
 * Whether the target folder lets agents read the browser panes the operator opens (T571 — default OFF, per exact
 * folder, no worktree inheritance — see `browserReadPaths`'s own doc comment).
 */
const isBrowserReadOn = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? sessions.browserReadPaths.has(path) : false
})

/** Toggle the `agentBrowserRead` flag for the target folder. Non-destructive. */
async function onToggleBrowserRead(folderPath: string): Promise<void> {
  try {
    await sessions.setFolderBrowserRead(folderPath, !isBrowserReadOn.value)
  } catch {
    /* Swallow: the mirror simply won't flip — no destructive state to undo. */
  }
}

/**
 * Whether the target folder has the auto-alias opt-in on (T52) — its label falls
 * back to the git branch when the dir-name differs. Mirrors `aliasFromBranchPaths`.
 */
const isAliasFromBranch = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? sessions.aliasFromBranchPaths.has(path) : false
})

/** A folder's display label (alias, else basename) — the board header title. */
function folderLabel(path: string): string {
  const f = sessions.findFolderByPath(path)
  return f?.alias || path.replace(/\/+$/, '').split('/').pop() || path
}

const peekEntries = computed<MenuItem[]>(() => {
  const path = menuState.value.projectPath
  const folder = path && sessions.findFolderByPath(path)
  if (!folder) return []
  const older = sessions.isOlderRevealed(folder.path)
  const archived = sessions.isArchivedRevealed(folder.path)
  const items: MenuItem[] = []
  if (older || folderActions.visible('toggleOlder', folder.path)) {
    items.push({
      id: 'toggle-older',
      label: older
        ? t('sidebar.hideOlder')
        : t('folderMenu.showOlder', { n: sessions.olderSessionCount(folder) }),
      icon: Clock,
      onSelect: folderActions.run.toggleOlder
    })
  }
  if (archived || folderActions.visible('toggleArchived', folder.path)) {
    items.push({
      id: 'toggle-archived',
      label: archived
        ? t('sidebar.hideArchived')
        : t('folderMenu.showArchived', { n: sessions.archivedSessionCount(folder) }),
      icon: Archive,
      onSelect: folderActions.run.toggleArchived
    })
  }
  return items
})

const repoEntries = computed<MenuItem[]>(() => {
  const key = menuState.value.groupKey
  const group = key && sessions.groupInVisible(key)
  if (!group) return []
  const items: MenuItem[] = [
    {
      id: 'rename-repo',
      label: t('repoGroup.renameRepo'),
      icon: PencilLine,
      separatorBefore: true,
      onSelect: () => folderActions.group.rename(group)
    }
  ]
  if (folderActions.groupVisible('resetName', group)) {
    items.push({
      id: 'reset-repo-name',
      label: t('repoGroup.resetName'),
      icon: RotateCcw,
      onSelect: () => folderActions.group.resetName(group)
    })
  }
  items.push({
    id: 'cleanup-repo',
    label: t('repoGroup.cleanUp'),
    icon: Recycle,
    onSelect: () => folderActions.group.cleanup(group)
  })
  return items
})

const canFocus = computed(() => {
  const path = menuState.value.projectPath
  return !!path && !sessions.isInFocus(path) && !sessions.manuallyHiddenPaths.has(path)
})

const entries = computed<MenuItem[]>(() => [
  {
    id: 'new-session',
    label: t('sidebar.newSession'),
    icon: Plus,
    onSelect: (path) => {
      sessions.revealCheckout(path)
      ui.openNewSession(path)
    }
  },
  ...peekEntries.value,
  // Focus on one folder (design.md §6 "Sidebar tree → Focus"): not for the folder already
  // focused, nor for a hidden one, which the list does not draw.
  ...(canFocus.value
    ? [
        {
          id: 'focus-folder',
          label: t('folderMenu.focus'),
          icon: Target,
          onSelect: (path: string): void => sessions.enterFocus(path)
        } satisfies MenuItem
      ]
    : []),
  ...repoEntries.value,
  {
    id: 'new-terminal',
    separatorBefore: true,
    label: t('folderMenu.newTerminal'),
    icon: SquareTerminal,
    onSelect: folderActions.run.newFolderTerminal
  },
  // T123: boots a session ALREADY carrying a role's contract (Modes ▸ Learning).
  // Sibling of "New terminal" — both create a session; this one picks WHICH KIND
  // of session is born. T138: the list itself (builtins ∪ extension-contributed
  // modes) comes from `modes:list` via the modes store, not a compile-time import.
  {
    id: 'modes',
    label: t('folderMenu.modes.label'),
    icon: GraduationCap,
    children: modes.modes.map((m) => ({
      id: `mode-${m.id}`,
      label: m.labelKey ? t(m.labelKey) : (m.label ?? m.id),
      icon: MODE_ICONS[m.icon] ?? GraduationCap,
      // T138: origin badge — an extension-contributed mode must never be
      // indistinguishable from a builtin one (ADR-0002 §2.2).
      badge:
        m.origin === 'extension'
          ? { icon: Puzzle, title: t('folderMenu.modes.customBadge', { name: m.extensionLabel }) }
          : undefined,
      onSelect: (projectPath: string) => {
        sessions.createNewSession(projectPath, undefined, m.id)
      }
    }))
  },
  // T52 identity: rename the sidebar label + opt into branch-as-label. Always
  // available (every folder can have an alias), just below New terminal.
  {
    id: 'rename',
    label: t('folderMenu.rename'),
    icon: PencilLine,
    onSelect: folderActions.run.rename
  },
  {
    id: 'alias-from-branch',
    label: isAliasFromBranch.value ? t('folderMenu.useFolderName') : t('folderMenu.useBranchName'),
    icon: Tag,
    onSelect: folderActions.run.toggleBranchAlias
  },
  {
    id: 'boot',
    label: t('folderMenu.bootOptions'),
    icon: SlidersHorizontal,
    onSelect: folderActions.run.bootOptions
  },
  // T79 S3: open this repo's project memory (hot/decisions/timeline) in the split.
  // Always available — every folder has memory (repo-shared, or folder-local when
  // outside a git repo, §3.1).
  {
    id: 'project-memory',
    label: t('folderMenu.projectMemory'),
    icon: NotebookText,
    onSelect: folderActions.run.projectMemory
  },
  // T89: per-project override for WHERE this repo's memory is stored (in-project
  // vs a central root), with the assisted "move existing memory now" migration.
  // The override lives only in Harnu's config, never in the repo.
  {
    id: 'memory-location',
    label: t('folderMenu.memoryLocation'),
    icon: FolderCog,
    onSelect: folderActions.run.memoryLocation
  },
  // Tabs shell S-10: the Topbar's ways out of Harnu live here, on this menu's folder. Pull requests on GitHub runs
  // only for a folder with a GitHub origin (read when the menu opens, kept once read).
  {
    id: 'open-in-editor',
    separatorBefore: true,
    label: editorButton.label.value,
    icon: Code2,
    onSelect: (projectPath: string): Promise<void> => outside.openInEditor(projectPath)
  },
  {
    id: 'open-folder',
    label: t('folderMenu.openFolder'),
    icon: FolderOpen,
    onSelect: (projectPath: string): void => outside.openInFileManager(projectPath)
  },
  // Always drawn, so a late answer moves no row: disabled until the origin is read, and for good when the
  // folder's origin is not on GitHub.
  (() => {
    const projectPath = menuState.value.projectPath
    const url = projectPath ? githubPullsUrlOf(projectPath) : undefined
    return {
      id: 'github-pulls',
      label: t('folderMenu.githubPulls'),
      icon: ExternalLink,
      disabled: !url,
      title: url === null ? t('folderMenu.githubPullsNone') : undefined,
      onSelect: (path: string): Promise<void> => outside.openGithubPulls(path)
    } satisfies MenuItem
  })(),
  // Quick notes: a daily scratch note per repo. Both act on THIS menu's folder (it is selected
  // first), and each row shows the CURRENT binding of its command.
  {
    id: 'notes',
    label: t('folderMenu.notes.label'),
    icon: NotebookPen,
    children: [
      {
        id: 'notes-today',
        label: t('folderMenu.notes.today'),
        icon: NotebookPen,
        onSelect: folderActions.run.notesToday
      },
      {
        id: 'notes-all',
        label: t('folderMenu.notes.all'),
        icon: LayoutList,
        onSelect: folderActions.run.notesAll
      }
    ]
  },
  // T80 S1: open the per-repo Roadmap Kanban board (a wide main-pane view over
  // `.harnu/memory/roadmap/`). Its own block; available for any folder (the memory
  // resolves to the repo's main checkout, or folder-local outside a repo).
  {
    id: 'roadmap',
    label: t('folderMenu.roadmapBoard'),
    icon: KanbanSquare,
    separatorBefore: true,
    onSelect: (projectPath: string): void => ui.openRoadmap(projectPath, folderLabel(projectPath))
  },
  // T198: the PR Stack Canvas — the merge chain of this repo's open PRs. Sits
  // with the board because both are per-repo main-pane views over the same
  // project, read from opposite ends: the board is what we intend to do, the
  // canvas is what is already in flight on GitHub.
  {
    id: 'prStack',
    label: t('folderMenu.prStack'),
    icon: GitPullRequest,
    onSelect: (projectPath: string): void => ui.openPrStack(projectPath, folderLabel(projectPath))
  },
  // Guided walks S-4: the Walks library, a pane in the split (like Project memory: it attaches to the selected
  // worktree's stack, else to this folder's own). The walks are the repo's, whichever worktree opens it.
  {
    id: 'walks',
    label: t('folderMenu.walks'),
    icon: Library,
    onSelect: (projectPath: string): void =>
      void helpers.addWalksHelper(sessions.selectedSession?.projectPath || projectPath)
  },
  // T69: create-or-open a subfolder + pin it, replacing the "leave Harnu and run
  // `harnu .`" round-trip. Their own block (separator above), always available
  // (any folder can host subfolders). Both open a non-destructive dialog.
  {
    id: 'new-folder',
    label: t('folderMenu.newFolder'),
    icon: FolderPlus,
    separatorBefore: true,
    onSelect: folderActions.run.newSubfolder
  },
  {
    id: 'open-subfolder',
    label: t('folderMenu.openSubfolder'),
    icon: FolderSearch,
    onSelect: folderActions.run.openSubfolder
  },
  // Non-destructive: only inside a git repo. Its own block (separator above),
  // opens the plan/preview dialog (`NewWorktreeDialog`) — never runs anything
  // itself. See design.md §6 → "New worktree".
  ...(shows('newWorktree')
    ? [
        {
          id: 'new-worktree',
          label: t('folderMenu.newWorktree'),
          icon: GitBranch,
          separatorBefore: true,
          onSelect: folderActions.run.newWorktree
        } satisfies MenuItem
      ]
    : []),
  // T87: create/open the repo's WORKTREE.md manifest (option B heuristic scaffold),
  // plus the option-C "ask an agent" secondary. Its own block, git-only. The
  // primary label flips Create↔Open on the existence probe; the create IPC is
  // idempotent so it never clobbers an existing manifest.
  ...(shows('worktreeMd')
    ? [
        {
          id: 'worktree-md',
          label: worktreeMdState.value?.exists
            ? t('folderMenu.openWorktreeMd')
            : t('folderMenu.createWorktreeMd'),
          icon: FileCog,
          separatorBefore: true,
          onSelect: folderActions.run.worktreeMd
        } satisfies MenuItem,
        {
          id: 'worktree-md-agent',
          label: t('folderMenu.askAgentWorktreeMd'),
          icon: Sparkles,
          onSelect: folderActions.run.askAgentWorktreeMd
        } satisfies MenuItem
      ]
    : []),
  // T191: manual override for the `bornFrom` lineage edge — a submenu of
  // sibling worktrees in the same repo (empty candidates ⇒ no entry, never an
  // empty flyout), plus "Clear parent folder" only when one is already set.
  ...(isGitFolder.value && bornFromCandidates.value.length > 0
    ? [
        {
          id: 'set-parent-folder',
          label: t('folderMenu.setParentFolder'),
          icon: GitFork,
          children: bornFromCandidates.value.map((c) => ({
            id: `parent-${c.path}`,
            label: c.alias,
            icon: GitBranch,
            onSelect: (projectPath: string): Promise<void> => onSetParentFolder(projectPath, c.path)
          }))
        } satisfies MenuItem
      ]
    : []),
  ...(isGitFolder.value && currentBornFrom.value
    ? [
        {
          id: 'clear-parent-folder',
          label: t('folderMenu.clearParentFolder'),
          icon: Unlink,
          onSelect: (projectPath: string): Promise<void> => onSetParentFolder(projectPath, null)
        } satisfies MenuItem
      ]
    : []),
  {
    id: 'agent-control',
    label: isAgentDenied.value ? t('folderMenu.unblockAgent') : t('folderMenu.blockAgent'),
    icon: Bot,
    separatorBefore: true,
    onSelect: onToggleAgent
  },
  {
    id: 'intercept',
    label: isInterceptActive.value ? t('folderMenu.stopIntercept') : t('folderMenu.interceptHere'),
    icon: ShieldCheck,
    onSelect: folderActions.run.toggleIntercept
  },
  // T106 (D6): per-repo only — a linked worktree inherits its main worktree's
  // value server-side and never gets this entry (no re-asking per worktree).
  ...(shows('toggleAutoOrganize')
    ? [
        {
          id: 'auto-organize',
          label: isAutoOrganizeOn.value
            ? t('folderMenu.autoOrganizeOff')
            : t('folderMenu.autoOrganizeOn'),
          icon: LayoutList,
          onSelect: folderActions.run.toggleAutoOrganize
        } satisfies MenuItem
      ]
    : []),
  // T344: per EXACT folder, never inherited — shown for every folder,
  // worktree or not (see `orchestratorDefaultPaths`'s own doc comment).
  {
    id: 'orchestrator-default',
    label: isOrchestratorDefaultOn.value
      ? t('folderMenu.orchestratorDefaultOff')
      : t('folderMenu.orchestratorDefaultOn'),
    icon: Crown,
    onSelect: folderActions.run.toggleOrchestratorDefault
  },
  // T481: per EXACT folder, never inherited — same rule as the entry above. Lets agents
  // `read_terminal` the shells the operator opens here; says nothing about typing.
  {
    id: 'terminal-read',
    label: isTerminalReadOn.value
      ? t('folderMenu.terminalReadOff')
      : t('folderMenu.terminalReadOn'),
    icon: SquareTerminal,
    onSelect: onToggleTerminalRead
  },
  // T571: per EXACT folder, never inherited. Lets agents read the browser panes the operator opens; a write
  // still needs the operator's lease.
  {
    id: 'browser-read',
    label: isBrowserReadOn.value ? t('folderMenu.browserReadOff') : t('folderMenu.browserReadOn'),
    icon: Globe,
    onSelect: onToggleBrowserRead
  },
  // T571: the folder's trusted dev hosts (spec §7.2) — pages on them count as local. Operator-only.
  {
    id: 'trusted-hosts',
    label: t('folderMenu.trustedHosts'),
    icon: ShieldCheck,
    onSelect: (projectPath: string): void => ui.openTrustedHosts(projectPath)
  },
  isHidden.value
    ? {
        id: 'unhide',
        label: t('folderMenu.unhide'),
        icon: Eye,
        onSelect: folderActions.run.toggleHidden
      }
    : {
        id: 'hide',
        label: t('folderMenu.hide'),
        icon: EyeOff,
        onSelect: folderActions.run.toggleHidden
      },
  // Destructive: only for a LINKED worktree (never the main worktree). Its own
  // block, separated above, styled in `--red` (design.md §6 — Item destrutivo).
  ...(shows('removeWorktree')
    ? [
        {
          id: 'remove-worktree',
          label: t('folderMenu.removeWorktree'),
          icon: Trash2,
          separatorBefore: true,
          destructive: true,
          onSelect: folderActions.run.removeWorktree
        } satisfies MenuItem
      ]
    : [])
])

/**
 * Computed `left` / `top` re-clamped using the measured menu size once
 * the DOM is laid out. Before measurement, fall back to the store's raw
 * `x` / `y` — the `SidebarFolder.vue` callsite already clamps them via
 * `useFolderContextMenu` against an approximate size.
 */
const clamped = computed<{ left: number; top: number }>(() => {
  const { x, y } = menuState.value
  if (!measuredSize.value) return { left: x, top: y }
  const vw = window.innerWidth
  const vh = window.innerHeight
  const margin = 8
  let left = x
  let top = y
  if (left + measuredSize.value.width > vw - margin) {
    left = Math.max(margin, x - measuredSize.value.width)
  }
  if (top + measuredSize.value.height > vh - margin) {
    top = Math.max(margin, y - measuredSize.value.height)
  }
  return { left, top }
})

async function measureAndClamp(): Promise<void> {
  await nextTick()
  if (!rootRef.value) return
  const rect = rootRef.value.getBoundingClientRect()
  measuredSize.value = { width: rect.width, height: rect.height }
}

/**
 * Whether the open flyout should mirror to the LEFT of the parent row instead of
 * opening to the right (design.md §6: "if it does not fit in the viewport, it mirrors to
 * the left"). Adapts the same measure-then-clamp pattern as `clamped` above: the
 * row that owns a flyout always spans the menu's full width, so the menu's own
 * measured right edge (`rootRef`) doubles as the row's right edge. Before the
 * flyout's real size is measured, default to unmirrored — matches how `clamped`
 * falls back to the raw, unclamped position pre-measurement.
 */
const flyoutMirrored = computed<boolean>(() => {
  if (!flyoutMeasuredSize.value || !rootRef.value) return false
  const margin = 8
  const parentRight = rootRef.value.getBoundingClientRect().right
  return parentRight + 2 + flyoutMeasuredSize.value.width > window.innerWidth - margin
})

/** Function ref for the currently-open flyout's DOM node (only one open at a time). */
function setFlyoutRef(el: Element | ComponentPublicInstance | null): void {
  flyoutRootRef.value = (el as HTMLElement | null) ?? null
}

async function measureFlyout(id: string): Promise<void> {
  await nextTick()
  if (openFlyout.value !== id || !flyoutRootRef.value) return
  const rect = flyoutRootRef.value.getBoundingClientRect()
  flyoutMeasuredSize.value = { width: rect.width, height: rect.height }
}

function onWindowMousedown(e: MouseEvent): void {
  if (!menuState.value.open) return
  if (!rootRef.value) return
  if (rootRef.value.contains(e.target as Node)) return
  ui.closeFolderMenu()
}

function onWindowKeydown(e: KeyboardEvent): void {
  if (!menuState.value.open) return
  if (e.key === 'Escape') {
    e.stopPropagation()
    e.preventDefault()
    ui.closeFolderMenu()
    return
  }

  // T123 fix: while a flyout is open, Down/Up/Enter/Left drive ITS children
  // instead of the parent menu's roving focus — the top-level `entries` nav
  // below is paused until the flyout closes (`ArrowLeft`) or a child activates
  // (`Enter`, which also closes the whole menu via `activate`).
  if (openFlyout.value) {
    const openEntry = entries.value.find((it) => it.id === openFlyout.value)
    const children = openEntry?.children ?? []
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (children.length === 0) return
      const dir = e.key === 'ArrowDown' ? 1 : -1
      flyoutFocusedIndex.value =
        (flyoutFocusedIndex.value + dir + children.length) % children.length
      focusFlyoutItem()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const child = children[flyoutFocusedIndex.value]
      const projectPath = menuState.value.projectPath
      if (child && projectPath) activate(child, projectPath)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      closeFlyout()
    }
    return
  }

  if (e.key === 'ArrowDown') {
    e.preventDefault()
    const n = entries.value.length
    if (n === 0) return
    focusedIndex.value = (focusedIndex.value + 1) % n
    focusItem()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    const n = entries.value.length
    if (n === 0) return
    focusedIndex.value = (focusedIndex.value - 1 + n) % n
    focusItem()
  } else if (e.key === 'ArrowRight') {
    const item = entries.value[focusedIndex.value]
    if (item?.children) {
      e.preventDefault()
      openFlyoutForKeyboard(item.id)
    }
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const item = entries.value[focusedIndex.value]
    if (!item) return
    // T123 fix: Enter on a row with `children` used to silently no-op (no
    // `onSelect`) — it must open the flyout, mirroring `ArrowRight`.
    if (item.children) {
      openFlyoutForKeyboard(item.id)
      return
    }
    const projectPath = menuState.value.projectPath
    if (projectPath) activate(item, projectPath)
  }
}

function onWindowWheel(): void {
  if (menuState.value.open) ui.closeFolderMenu()
}

function focusItem(): void {
  if (!rootRef.value) return
  const el = rootRef.value.querySelector<HTMLElement>(`[data-menu-index="${focusedIndex.value}"]`)
  el?.focus()
}

/** Roving-focus counterpart of `focusItem`, scoped to the open flyout's children. */
function focusFlyoutItem(): void {
  if (!flyoutRootRef.value) return
  const el = flyoutRootRef.value.querySelector<HTMLElement>(
    `[data-flyout-index="${flyoutFocusedIndex.value}"]`
  )
  el?.focus()
}

/**
 * Open a row's flyout via the keyboard (`ArrowRight` or `Enter` on a row with
 * `children` — fix: Enter used to silently no-op on such a row) and move DOM
 * focus onto its first child, so the very next keypress already lands inside it.
 */
function openFlyoutForKeyboard(id: string): void {
  openFlyout.value = id
  void nextTick(() => focusFlyoutItem())
}

/** Close the open flyout and return focus to its parent row (`ArrowLeft`). */
function closeFlyout(): void {
  openFlyout.value = null
  focusItem()
}

function activate(item: MenuItem, projectPath: string): void {
  if (!item.onSelect || item.disabled) return
  void item.onSelect(projectPath)
  ui.closeFolderMenu()
}

// Fix (IMPORTANT 3): moving top-level focus away from a row must close its
// flyout — otherwise it's left floating open next to a row that no longer
// has focus. Covers every path that changes `focusedIndex` (ArrowDown/Up,
// menu reopen), not just the ArrowLeft/Enter cases handled inline above.
watch(focusedIndex, () => {
  openFlyout.value = null
})

// Reset the flyout's own roving focus on every open/close, and re-measure its
// size (for `flyoutMirrored`, CRITICAL 2) once it renders.
watch(openFlyout, (id) => {
  flyoutFocusedIndex.value = 0
  if (!id) {
    flyoutMeasuredSize.value = null
    flyoutRootRef.value = null
    return
  }
  void measureFlyout(id)
})

watch(
  () => menuState.value.open,
  async (open) => {
    if (open) {
      focusedIndex.value = 0
      openFlyout.value = null
      measuredSize.value = null
      // T87: probe for an existing WORKTREE.md so the item reads Create vs Open.
      // Git-only; harmless if it resolves after the menu closes (guarded inside).
      const gitPath = menuState.value.projectPath
      if (gitPath) void probeGithubPulls(gitPath)
      if (isGitFolder.value && gitPath) void probeWorktreeMd(gitPath)
      else worktreeMdState.value = null
      // T191: candidate mothers for "Set parent folder" — git-only, same gate.
      if (isGitFolder.value && gitPath) void probeBornFromCandidates(gitPath)
      else bornFromCandidates.value = []
      window.addEventListener('mousedown', onWindowMousedown, true)
      window.addEventListener('keydown', onWindowKeydown, true)
      window.addEventListener('wheel', onWindowWheel, { passive: true })
      await measureAndClamp()
      focusItem()
    } else {
      window.removeEventListener('mousedown', onWindowMousedown, true)
      window.removeEventListener('keydown', onWindowKeydown, true)
      window.removeEventListener('wheel', onWindowWheel)
    }
  }
)

onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onWindowMousedown, true)
  window.removeEventListener('keydown', onWindowKeydown, true)
  window.removeEventListener('wheel', onWindowWheel)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="menuState.open && menuState.projectPath"
      ref="rootRef"
      class="anim-fade-in-scale fixed border border-border-2 bg-surface"
      style="
        min-width: 180px;
        padding: 4px;
        border-radius: 7px;
        box-shadow: var(--shadow-pop);
        z-index: 50;
        transform-origin: top left;
      "
      :style="{ left: clamped.left + 'px', top: clamped.top + 'px' }"
      role="menu"
      :aria-label="t('folderMenu.label')"
    >
      <template v-for="(entry, idx) in entries" :key="entry.id">
        <div
          v-if="entry.separatorBefore"
          class="border-t border-border"
          style="margin: 4px 0"
          role="separator"
        />
        <div
          v-if="entry.children"
          class="relative"
          :data-menu-item="entry.id"
          @mouseenter="openFlyout = entry.id"
          @mouseleave="openFlyout = null"
        >
          <button
            role="menuitem"
            :aria-haspopup="true"
            :aria-expanded="openFlyout === entry.id"
            tabindex="-1"
            :data-menu-index="idx"
            class="flex w-full items-center text-left text-text-2 transition hover:bg-surface-2 hover:text-text focus:bg-surface-2 focus:text-text focus:outline-none"
            style="gap: 9px; padding: 6px 8px; font-size: 12px; border-radius: 4px; outline: none"
          >
            <component :is="entry.icon" :size="13" :stroke-width="1.6" class="shrink-0" />
            <span class="flex-1 truncate">{{ entry.label }}</span>
            <ChevronRight :size="12" :stroke-width="1.6" class="shrink-0 text-text-3" />
          </button>
          <!-- Flyout (design.md §6 — Submenu): mesmo card do menu pai. Mirrors to the
               LEFT when it wouldn't fit at the right viewport edge (`flyoutMirrored`,
               measured the same way the parent menu clamps itself via `clamped`). -->
          <div
            v-if="openFlyout === entry.id"
            :ref="setFlyoutRef"
            class="anim-fade-in absolute top-0 z-10 border border-border bg-surface"
            style="
              min-width: 160px;
              padding: 4px;
              border-radius: var(--radius);
              box-shadow: var(--shadow-pop);
            "
            :style="
              flyoutMirrored
                ? { right: '100%', marginRight: '2px' }
                : { left: '100%', marginLeft: '2px' }
            "
            role="menu"
          >
            <button
              v-for="(child, cidx) in entry.children"
              :key="child.id"
              role="menuitem"
              tabindex="-1"
              :data-flyout-index="cidx"
              :data-menu-item="child.id"
              class="flex w-full items-center text-left text-text-2 transition hover:bg-surface-2 hover:text-text focus:bg-surface-2 focus:text-text focus:outline-none"
              style="gap: 9px; padding: 6px 8px; font-size: 12px; border-radius: 4px"
              @click="menuState.projectPath && activate(child, menuState.projectPath)"
            >
              <component :is="child.icon" :size="13" :stroke-width="1.6" class="shrink-0" />
              <span class="flex-1 truncate">{{ child.label }}</span>
              <span
                v-if="child.badge"
                class="flex shrink-0 items-center justify-center rounded-full bg-surface"
                style="width: 14px; height: 14px"
                :title="child.badge.title"
                :aria-label="child.badge.title"
              >
                <component :is="child.badge.icon" :size="9" :stroke-width="2" class="text-text-3" />
              </span>
              <span
                v-if="shortcutFor(child.id)"
                data-menu-shortcut
                class="font-mono text-text-4 tabular-nums"
                style="font-size: 10.5px; letter-spacing: 0.02em"
                >{{ shortcutFor(child.id) }}</span
              >
            </button>
          </div>
        </div>
        <button
          v-else
          role="menuitem"
          tabindex="-1"
          :data-menu-index="idx"
          :data-menu-item="entry.id"
          :aria-disabled="entry.disabled ? 'true' : undefined"
          :title="entry.title"
          class="flex w-full items-center text-left transition focus:outline-none"
          :class="
            entry.disabled
              ? 'cursor-default text-text-disabled focus:bg-surface-2'
              : entry.destructive
                ? 'text-red hover:bg-red-soft hover:text-red focus:bg-red-soft focus:text-red'
                : 'text-text-2 hover:bg-surface-2 hover:text-text focus:bg-surface-2 focus:text-text'
          "
          style="gap: 9px; padding: 6px 8px; font-size: 12px; border-radius: 4px; outline: none"
          @click="menuState.projectPath && activate(entry, menuState.projectPath)"
        >
          <component :is="entry.icon" :size="13" :stroke-width="1.6" class="shrink-0" />
          <span class="flex-1 truncate">{{ entry.label }}</span>
          <span
            v-if="shortcutFor(entry.id)"
            data-menu-shortcut
            class="font-mono text-text-4 tabular-nums"
            style="font-size: 10.5px; letter-spacing: 0.02em"
            >{{ shortcutFor(entry.id) }}</span
          >
        </button>
      </template>
    </div>
  </Teleport>
</template>
