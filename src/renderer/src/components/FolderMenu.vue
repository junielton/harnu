<script setup lang="ts">
import TagMenuRow from './TagMenuRow.vue'
import Dialog from './ui/Dialog.vue'
import Button from './ui/Button.vue'
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  watch,
  useId,
  type ComponentPublicInstance
} from 'vue'
import {
  Bot,
  Brain,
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
  History,
  LayoutList,
  NotebookText,
  ScrollText,
  KanbanSquare,
  PencilLine,
  Puzzle,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquareTerminal,
  Globe,
  Tag,
  Trash2,
  Unlink,
  Code2,
  FolderOpen,
  Plus,
  UserCheck
} from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useUiStore } from '../stores/ui'
import { useMemoryStore } from '../stores/memory'
import { useSessionsStore } from '../stores/sessions'
import { useModesStore } from '../stores/modes'
import { useKeybindingsStore } from '../stores/keybindings'
import type { ShortcutActionId } from '../../../main/keybindings-core'
import { useFolderMenuActions, type FolderAction } from '../composables/useFolderMenuActions'
import { useFolderActions } from '../composables/useFolderActions'
import { useEditorButton } from '../composables/useEditorButton'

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
const memory = useMemoryStore()
const keybindings = useKeybindingsStore()
const sessions = useSessionsStore()
const modes = useModesStore()
const { t } = useI18n()
// T486 §3.4: the items' functions, shared with their keybindings (AC-37).
const folderActions = useFolderMenuActions()
const consolidationBodyId = `memory-consolidation-body-${useId()}`
// Tabs shell S-10: Open in editor and Open folder act on this menu's folder.
const outside = useFolderActions()
const editorButton = useEditorButton()

/**
 * WORKTREE.md creator (T87). Probed when the menu opens: Worktree ▸ shows Create WORKTREE.md only while the repo
 * has no manifest (T4: there is no "Open WORKTREE.md" row). The create IPC is idempotent, so acting on a stale
 * "Create" only opens the existing manifest, never clobbers it. `null` = not yet probed (no Create row).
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
const tagRow = ref<InstanceType<typeof TagMenuRow> | null>(null)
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
  /** A word at the end of a flyout row saying what holds now, beside a label that says the action. */
  state?: string
  /** Absent when the row only opens a flyout (`children`). */
  onSelect?: (projectPath: string, keyboard: boolean) => void | Promise<void>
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
  'rename-repo': 'repoGroup.rename',
  'reset-repo-name': 'repoGroup.resetName',
  'cleanup-repo': 'repoGroup.cleanup',
  'new-session': 'session.newInFolder',
  rename: 'folder.rename',
  'alias-from-branch': 'folder.toggleBranchAlias',
  boot: 'folder.bootOptions',
  'project-memory': 'folder.projectMemory',
  'notes-all': 'notes.open',
  'open-in-editor': 'folder.openInEditor',
  'open-folder': 'folder.openInFileManager',
  'memory-location': 'folder.memoryLocation',
  'new-folder': 'folder.newSubfolder',
  'open-subfolder': 'folder.openSubfolder',
  'new-worktree': 'folder.newWorktree',
  'worktree-md': 'folder.worktreeMd',
  'worktree-md-agent': 'folder.askAgentWorktreeMd',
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
/**
 * T4: the one nested level (design.md §6 "Submenu"): a flyout row with `children` (Worktree ▸ Set parent folder ▸)
 * opens a second flyout. Its id, roving focus, node and measured size, like the first level's.
 */
const openSubFlyout = ref<string | null>(null)
const subFocusedIndex = ref(0)
const subFlyoutRootRef = ref<HTMLElement | null>(null)
const subMeasuredSize = ref<{ width: number; height: number } | null>(null)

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

/**
 * Memory U3: whether the target repository's memory consolidation is ON (default OFF). Per REPO,
 * like auto-organize: a linked worktree has no entry and reads its repository's value.
 */
const isMemoryConsolidationOn = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? sessions.memoryConsolidationPaths.has(path) : false
})

/** Memory U3: whether the repository asks before writing memory (default OFF). */
const isMemoryApprovalOn = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? sessions.memoryApprovalPaths.has(path) : false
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

/**
 * Whether a session starting in the target folder is given the memory handoff (memory U2): default
 * ON, inherited from the main checkout, read through the memory store when the menu opens.
 */
const isHandoffInjectionOn = computed<boolean>(() => {
  const path = menuState.value.projectPath
  return path ? (memory.peekInjection(path)?.enabled ?? true) : true
})

async function onToggleHandoffInjection(folderPath: string): Promise<void> {
  try {
    await memory.setInjectionEnabled(folderPath, !isHandoffInjectionOn.value)
  } catch {
    /* Swallow: the label simply won't flip — no destructive state to undo. */
  }
}

/**
 * Whether the target folder's sessions leave a digest: default ON, inherited like the handoff switch
 * and read through the memory store when the menu opens. Null until it is read.
 */
const sessionDigests = computed<boolean | null>(() => {
  const path = menuState.value.projectPath
  return path ? memory.peekSessionDigests(path) : null
})

async function onToggleSessionDigests(folderPath: string): Promise<void> {
  try {
    await memory.setSessionDigestsEnabled(folderPath, !(sessionDigests.value ?? true))
  } catch {
    /* Swallow: the label simply won't flip — no destructive state to undo. */
  }
  const file = memory.digestsUnreadable
  if (file)
    ui.pushToast({
      kind: 'warning',
      title: t('folderMenu.sessionDigestsStopped'),
      description: t('memoryPane.injection.digestsUnreadable', { file }),
      timeoutMs: 0
    })
}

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

/**
 * Show hidden sessions (T4, design.md §6 "Four menus, one job each"): one row reveals the folder's older AND archived
 * sessions together, and hides both again. The two chords (`folder.toggleOlder`, `folder.toggleArchived`) still act
 * on one group each, so a group can be shown while the other is hidden: the row offers Show hidden sessions while any
 * group with sessions is still hidden ({n} counts only those), and Hide them again once nothing is left to show.
 * Absent while there is nothing to reveal and nothing is revealed.
 */
const showHiddenEntries = computed<MenuItem[]>(() => {
  const path = menuState.value.projectPath
  const folder = path && sessions.findFolderByPath(path)
  if (!folder) return []
  const older = sessions.isOlderRevealed(folder.path)
  const archived = sessions.isArchivedRevealed(folder.path)
  const hiddenOlder = !older && folderActions.visible('toggleOlder', folder.path)
  const hiddenArchived = !archived && folderActions.visible('toggleArchived', folder.path)
  const toShow = hiddenOlder || hiddenArchived
  if (!toShow && !older && !archived) return []
  const n =
    (hiddenOlder ? sessions.olderSessionCount(folder) : 0) +
    (hiddenArchived ? sessions.archivedSessionCount(folder) : 0)
  return [
    {
      id: 'show-hidden',
      label: toShow ? t('folderMenu.showHidden', { n }) : t('folderMenu.hideHidden'),
      icon: toShow ? Eye : EyeOff,
      onSelect: (projectPath: string): void => {
        // Something still hidden: show it and leave what is shown. Nothing left: hide every group that is shown.
        if (toShow) {
          if (hiddenOlder) folderActions.run.toggleOlder(projectPath)
          if (hiddenArchived) folderActions.run.toggleArchived(projectPath)
          return
        }
        if (older) folderActions.run.toggleOlder(projectPath)
        if (archived) folderActions.run.toggleArchived(projectPath)
      }
    }
  ]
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

/**
 * Worktree ▸ (T4): the git checkout's own rows. New worktree… opens the plan/preview dialog (`NewWorktreeDialog`).
 * Create WORKTREE.md (T87) shows only while the repo has no manifest (there is no "Open WORKTREE.md": the Explorer
 * opens it); the create IPC is idempotent, so it never clobbers one. Set parent folder ▸ (T191) is the nested flyout of
 * sibling worktrees (no candidates ⇒ no row, never an empty flyout); Clear parent folder only when one is set.
 */
const worktreeChildren = computed<MenuItem[]>(() => {
  if (!isGitFolder.value) return []
  const items: MenuItem[] = []
  if (shows('newWorktree')) {
    items.push({
      id: 'new-worktree',
      label: t('folderMenu.newWorktree'),
      icon: GitBranch,
      onSelect: folderActions.run.newWorktree
    })
  }
  if (shows('worktreeMd')) {
    if (worktreeMdState.value?.exists === false) {
      items.push({
        id: 'worktree-md',
        label: t('folderMenu.createWorktreeMd'),
        icon: FileCog,
        onSelect: folderActions.run.worktreeMd
      })
    }
    items.push({
      id: 'worktree-md-agent',
      label: t('folderMenu.askAgentWorktreeMd'),
      icon: Sparkles,
      onSelect: folderActions.run.askAgentWorktreeMd
    })
  }
  if (bornFromCandidates.value.length > 0) {
    items.push({
      id: 'set-parent-folder',
      label: t('folderMenu.setParentFolder'),
      icon: GitFork,
      children: bornFromCandidates.value.map((c) => ({
        id: `parent-${c.path}`,
        label: c.alias,
        icon: GitBranch,
        onSelect: (projectPath: string): Promise<void> => onSetParentFolder(projectPath, c.path)
      }))
    })
  }
  if (currentBornFrom.value) {
    items.push({
      id: 'clear-parent-folder',
      label: t('folderMenu.clearParentFolder'),
      icon: Unlink,
      onSelect: (projectPath: string): Promise<void> => onSetParentFolder(projectPath, null)
    })
  }
  return items
})

/** Agent access ▸ (T4): every switch of what agents may do in this folder, each keeping its on/off label flip. */
const agentAccessChildren = computed<MenuItem[]>(() => [
  {
    id: 'agent-control',
    label: isAgentDenied.value ? t('folderMenu.unblockAgent') : t('folderMenu.blockAgent'),
    icon: Bot,
    onSelect: onToggleAgent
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
  // Memory U3: per-repo. Turning it on opens the disclosure below, never flips at once.
  ...(shows('toggleMemoryConsolidation')
    ? [
        {
          id: 'memory-consolidation',
          label: isMemoryConsolidationOn.value
            ? t('folderMenu.memoryConsolidationOff')
            : t('folderMenu.memoryConsolidationOn'),
          icon: Brain,
          onSelect: folderActions.run.toggleMemoryConsolidation
        } satisfies MenuItem
      ]
    : []),
  // Only where something is consolidated: there is nothing to approve otherwise.
  ...(shows('toggleMemoryApproval') && isMemoryConsolidationOn.value
    ? [
        {
          id: 'memory-approval',
          label: isMemoryApprovalOn.value
            ? t('folderMenu.memoryApprovalOff')
            : t('folderMenu.memoryApprovalOn'),
          icon: UserCheck,
          onSelect: folderActions.run.toggleMemoryApproval
        } satisfies MenuItem
      ]
    : []),
  // T344: per EXACT folder, never inherited — shown for every folder, worktree or not.
  {
    id: 'orchestrator-default',
    label: isOrchestratorDefaultOn.value
      ? t('folderMenu.orchestratorDefaultOff')
      : t('folderMenu.orchestratorDefaultOn'),
    icon: Crown,
    onSelect: folderActions.run.toggleOrchestratorDefault
  },
  // T481: per EXACT folder, never inherited. Lets agents `read_terminal` the shells the operator opens here.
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
  }
])

/**
 * The folder menu (T4, design.md §6 "Four menus, one job each"): New session and the open actions on top, then the
 * folder's views and makers, then the three settings flyouts, then the repo-group rows and Hide, and Remove worktree
 * last. New terminal, Today's note, PR Stack, Walks and Pull requests on GitHub live in the strip's `+` and dots.
 */
const entries = computed<MenuItem[]>(() => [
  // The same dialog as the strip's `+`, on this menu's folder (a repo group header passes its main checkout).
  // Unfolding first puts the rows the new session lands in on screen.
  {
    id: 'new-session',
    label: t('sidebar.newSession'),
    icon: Plus,
    onSelect: (projectPath: string): void => {
      sessions.revealCheckout(projectPath)
      ui.openNewSession(projectPath)
    }
  },
  // Tabs shell S-10: the ways out of Harnu, on this menu's folder.
  {
    id: 'open-in-editor',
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
  // T52 identity: rename the sidebar label + opt into branch-as-label. Every folder can have an alias.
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
  ...showHiddenEntries.value,
  // T80 S1: the per-repo Roadmap Kanban board (a wide main-pane view over `.harnu/memory/roadmap/`). Also in the dots.
  {
    id: 'roadmap',
    label: t('folderMenu.roadmapBoard'),
    icon: KanbanSquare,
    separatorBefore: true,
    onSelect: (projectPath: string): void => ui.openRoadmap(projectPath, folderLabel(projectPath))
  },
  // T79 S3 / memory first use S-2: this folder's project memory, next to the board. Also in the dots.
  {
    id: 'project-memory',
    label: t('folderMenu.projectMemory'),
    icon: NotebookText,
    onSelect: folderActions.run.projectMemory
  },
  // Quick notes: the picker of this folder's notes (today's note is in the strip's `+`).
  {
    id: 'notes-all',
    label: t('folderMenu.notes.all'),
    icon: LayoutList,
    onSelect: folderActions.run.notesAll
  },
  // T123: boots a session ALREADY carrying a role's contract (Modes ▸ Learning). T138: the list itself (builtins ∪
  // extension-contributed modes) comes from `modes:list` via the modes store, not a compile-time import.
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
  // T69: create-or-open a subfolder + pin it. Both open a non-destructive dialog.
  {
    id: 'subfolder',
    label: t('folderMenu.subfolder'),
    icon: FolderPlus,
    children: [
      {
        id: 'new-folder',
        label: t('folderMenu.newFolder'),
        icon: FolderPlus,
        onSelect: folderActions.run.newSubfolder
      },
      {
        id: 'open-subfolder',
        label: t('folderMenu.openSubfolder'),
        icon: FolderSearch,
        onSelect: folderActions.run.openSubfolder
      }
    ]
  },
  ...(worktreeChildren.value.length > 0
    ? [
        {
          id: 'worktree',
          label: t('folderMenu.worktree'),
          icon: GitBranch,
          separatorBefore: true,
          children: worktreeChildren.value
        } satisfies MenuItem
      ]
    : []),
  {
    id: 'agent-access',
    label: t('folderMenu.agentAccess'),
    icon: Bot,
    separatorBefore: worktreeChildren.value.length === 0,
    children: agentAccessChildren.value
  },
  // T89: where this repo's project memory is stored and what a session is given; the folder's Claude Boot.
  {
    id: 'folder-settings',
    label: t('folderMenu.folderSettings'),
    icon: FolderCog,
    children: [
      {
        id: 'boot',
        label: t('folderMenu.bootOptions'),
        icon: SlidersHorizontal,
        onSelect: folderActions.run.bootOptions
      },
      {
        id: 'handoff-injection',
        label: isHandoffInjectionOn.value
          ? t('folderMenu.handoffInjectionOff')
          : t('folderMenu.handoffInjectionOn'),
        icon: History,
        onSelect: onToggleHandoffInjection
      },
      {
        id: 'session-digests',
        label:
          sessionDigests.value === false
            ? t('folderMenu.sessionDigestsOn')
            : t('folderMenu.sessionDigestsOff'),
        icon: ScrollText,
        ...(sessionDigests.value === null
          ? {}
          : { state: sessionDigests.value ? t('folderMenu.stateOn') : t('folderMenu.stateOff') }),
        onSelect: onToggleSessionDigests
      },
      {
        id: 'memory-location',
        label: t('folderMenu.memoryLocation'),
        icon: FolderCog,
        onSelect: folderActions.run.memoryLocation
      }
    ]
  },
  ...repoEntries.value,
  isHidden.value
    ? {
        id: 'unhide',
        label: t('folderMenu.unhide'),
        icon: Eye,
        separatorBefore: repoEntries.value.length === 0,
        onSelect: folderActions.run.toggleHidden
      }
    : {
        id: 'hide',
        label: t('folderMenu.hide'),
        icon: EyeOff,
        separatorBefore: repoEntries.value.length === 0,
        onSelect: folderActions.run.toggleHidden
      },
  ...(menuState.value.tagKind
    ? [{ id: 'tag', label: t('colourTags.label'), icon: EyeOff, separatorBefore: true }]
    : []),
  // Destructive: only for a LINKED worktree (never the main worktree). Its own
  // block, separated above, styled in `--red`, never in a flyout (design.md §6).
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
    top = y - measuredSize.value.height
  }
  return {
    left: Math.max(margin, Math.min(left, vw - margin - measuredSize.value.width)),
    top: Math.max(margin, Math.min(top, vh - margin - measuredSize.value.height))
  }
})

async function measureAndClamp(): Promise<void> {
  await nextTick()
  if (!rootRef.value) return
  measuredSize.value = { width: rootRef.value.offsetWidth, height: rootRef.value.offsetHeight }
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

/**
 * Whether the second-level flyout opens to the left: always when its parent flyout mirrored (unless it has no room
 * there), otherwise when it would cross the window's right edge.
 */
const subFlyoutMirrored = computed<boolean>(() => {
  if (!subMeasuredSize.value || !flyoutRootRef.value) return flyoutMirrored.value
  const margin = 8
  const rect = flyoutRootRef.value.getBoundingClientRect()
  const width = subMeasuredSize.value.width
  if (flyoutMirrored.value) return rect.left - 2 - width >= margin
  return rect.right + 2 + width > window.innerWidth - margin
})

/** The rows of the open first-level flyout, and of the open second-level one. */
const flyoutChildren = computed<MenuItem[]>(
  () => entries.value.find((it) => it.id === openFlyout.value)?.children ?? []
)
const subFlyoutChildren = computed<MenuItem[]>(
  () => flyoutChildren.value.find((it) => it.id === openSubFlyout.value)?.children ?? []
)

function setSubFlyoutRef(el: Element | ComponentPublicInstance | null): void {
  subFlyoutRootRef.value = (el as HTMLElement | null) ?? null
}

async function measureSubFlyout(id: string): Promise<void> {
  await nextTick()
  if (openSubFlyout.value !== id || !subFlyoutRootRef.value) return
  const rect = subFlyoutRootRef.value.getBoundingClientRect()
  subMeasuredSize.value = { width: rect.width, height: rect.height }
}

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
  if (rootRef.value.contains(e.target as Node) || tagRow.value?.pickerContains(e.target)) return
  ui.closeFolderMenu()
}

function onWindowKeydown(e: KeyboardEvent): void {
  if (!menuState.value.open) return
  if (e.key === 'Escape') {
    e.stopPropagation()
    e.preventDefault()
    if (!tagRow.value?.closePicker()) ui.closeFolderMenu()
    return
  }

  if (tagRow.value?.pickerContains(e.target)) return
  if (e.key === 'Enter' && tagRow.value?.contains(e.target)) return

  // T123 fix: while a flyout is open, Down/Up/Enter/Left drive ITS children
  // instead of the parent menu's roving focus — the top-level `entries` nav
  // below is paused until the flyout closes (`ArrowLeft`) or a child activates
  // (`Enter`, which also closes the whole menu via `activate`).
  // T4: the second level first — its keys are its own until `ArrowLeft` closes it back to its row.
  if (openSubFlyout.value) {
    const children = subFlyoutChildren.value
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (children.length === 0) return
      const dir = e.key === 'ArrowDown' ? 1 : -1
      subFocusedIndex.value = (subFocusedIndex.value + dir + children.length) % children.length
      focusSubFlyoutItem()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const child = children[subFocusedIndex.value]
      const projectPath = menuState.value.projectPath
      if (child && projectPath) activate(child, projectPath, true)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      closeSubFlyout()
    }
    return
  }

  if (openFlyout.value) {
    const children = flyoutChildren.value
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (children.length === 0) return
      const dir = e.key === 'ArrowDown' ? 1 : -1
      flyoutFocusedIndex.value =
        (flyoutFocusedIndex.value + dir + children.length) % children.length
      focusFlyoutItem()
    } else if (e.key === 'ArrowRight') {
      const child = children[flyoutFocusedIndex.value]
      if (child?.children) {
        e.preventDefault()
        openSubFlyoutForKeyboard(child.id)
      }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const child = children[flyoutFocusedIndex.value]
      const projectPath = menuState.value.projectPath
      if (child?.children) openSubFlyoutForKeyboard(child.id)
      else if (child && projectPath) activate(child, projectPath, true)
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
    if (projectPath) activate(item, projectPath, true)
  }
}

function onWindowWheel(e: WheelEvent): void {
  if (menuState.value.open && !tagRow.value?.pickerContains(e.target)) ui.closeFolderMenu()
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

/** Roving-focus counterpart of `focusFlyoutItem`, scoped to the second-level flyout. */
function focusSubFlyoutItem(): void {
  if (!subFlyoutRootRef.value) return
  const el = subFlyoutRootRef.value.querySelector<HTMLElement>(
    `[data-sub-flyout-index="${subFocusedIndex.value}"]`
  )
  el?.focus()
}

/** Open a flyout row's own flyout from the keyboard and focus its first row. */
function openSubFlyoutForKeyboard(id: string): void {
  openSubFlyout.value = id
  void nextTick(() => focusSubFlyoutItem())
}

/** Close the second-level flyout and return focus to its row in the first-level flyout (`ArrowLeft`). */
function closeSubFlyout(): void {
  openSubFlyout.value = null
  focusFlyoutItem()
}

/** Close the open flyout and return focus to its parent row (`ArrowLeft`). */
function closeFlyout(): void {
  openFlyout.value = null
  focusItem()
}

function activate(item: MenuItem, projectPath: string, keyboard: boolean): void {
  if (!item.onSelect || item.disabled) return
  void item.onSelect(projectPath, keyboard)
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
  openSubFlyout.value = null
  if (!id) {
    flyoutMeasuredSize.value = null
    flyoutRootRef.value = null
    return
  }
  void measureFlyout(id)
})

// Moving focus inside the first-level flyout closes the second level, like the top level does for the first.
watch(flyoutFocusedIndex, () => {
  openSubFlyout.value = null
})

watch(openSubFlyout, (id) => {
  subFocusedIndex.value = 0
  if (!id) {
    subMeasuredSize.value = null
    subFlyoutRootRef.value = null
    return
  }
  void measureSubFlyout(id)
})

watch(
  () => menuState.value.open,
  async (open) => {
    if (open) {
      focusedIndex.value = 0
      openFlyout.value = null
      measuredSize.value = null
      // Memory U2: the handoff switch is inherited, so it is read from main, not from the folder's record.
      const folder = menuState.value.projectPath
      if (folder) void memory.loadInjection(folder)
      if (folder) void memory.loadSessionDigests(folder)
      // T87: probe for an existing WORKTREE.md, so Worktree ▸ shows Create only while there is none.
      // Git-only; harmless if it resolves after the menu closes (guarded inside).
      const gitPath = menuState.value.projectPath
      if (isGitFolder.value && gitPath) void probeWorktreeMd(gitPath)
      else worktreeMdState.value = null
      // T191: candidate mothers for "Set parent folder" — git-only, same gate.
      if (isGitFolder.value && gitPath) void probeBornFromCandidates(gitPath)
      else bornFromCandidates.value = []
      window.addEventListener('resize', measureAndClamp)
      window.addEventListener('mousedown', onWindowMousedown, true)
      window.addEventListener('keydown', onWindowKeydown, true)
      window.addEventListener('wheel', onWindowWheel, { passive: true })
      await measureAndClamp()
      focusItem()
    } else {
      window.removeEventListener('resize', measureAndClamp)
      window.removeEventListener('mousedown', onWindowMousedown, true)
      window.removeEventListener('keydown', onWindowKeydown, true)
      window.removeEventListener('wheel', onWindowWheel)
    }
  }
)

onBeforeUnmount(() => {
  window.removeEventListener('resize', measureAndClamp)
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
      :data-sidebar-tag-menu="menuState.tagKind ? '' : undefined"
      class="anim-fade-in-scale fixed border border-border-2 bg-surface transition-none"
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
        <TagMenuRow
          v-if="entry.id === 'tag' && menuState.tagKind"
          :key="`${menuState.tagKind}:${menuState.projectPath}`"
          :ref="(component) => (tagRow = component as InstanceType<typeof TagMenuRow> | null)"
          :kind="menuState.tagKind"
          :id="menuState.projectPath"
          :menu="rootRef"
          :menu-index="idx"
          @choose="ui.closeFolderMenu()"
          @focus="focusedIndex = idx"
        />
        <div
          v-else-if="entry.children"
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
            style="
              gap: 9px;
              padding: var(--folder-menu-item-y, 6px) 8px;
              font-size: 12px;
              border-radius: 4px;
              outline: none;
            "
          >
            <component :is="entry.icon" :size="13" :stroke-width="1.6" class="shrink-0" />
            <span class="flex-1 truncate">{{ entry.label }}</span>
            <ChevronRight :size="12" :stroke-width="1.6" class="shrink-0 text-text-3" />
          </button>
          <!-- Flyout (design.md §6 — Submenu): the same card as the parent menu. Mirrors to the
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
            :data-flyout="entry.id"
          >
            <template v-for="(child, cidx) in entry.children" :key="child.id">
              <!-- T4: a flyout row with children opens the one nested level (design.md §6 — Submenu). -->
              <div
                v-if="child.children"
                class="relative"
                :data-menu-item="child.id"
                @mouseenter="openSubFlyout = child.id"
                @mouseleave="openSubFlyout = null"
              >
                <button
                  role="menuitem"
                  :aria-haspopup="true"
                  :aria-expanded="openSubFlyout === child.id"
                  tabindex="-1"
                  :data-flyout-index="cidx"
                  class="flex w-full items-center text-left text-text-2 transition hover:bg-surface-2 hover:text-text focus:bg-surface-2 focus:text-text focus:outline-none"
                  style="gap: 9px; padding: 6px 8px; font-size: 12px; border-radius: 4px"
                  @click="openSubFlyout = child.id"
                >
                  <component :is="child.icon" :size="13" :stroke-width="1.6" class="shrink-0" />
                  <span class="flex-1 truncate">{{ child.label }}</span>
                  <ChevronRight :size="12" :stroke-width="1.6" class="shrink-0 text-text-3" />
                </button>
                <div
                  v-if="openSubFlyout === child.id"
                  :ref="setSubFlyoutRef"
                  class="anim-fade-in absolute top-0 z-10 border border-border bg-surface"
                  style="
                    min-width: 160px;
                    padding: 4px;
                    border-radius: var(--radius);
                    box-shadow: var(--shadow-pop);
                  "
                  :style="
                    subFlyoutMirrored
                      ? { right: '100%', marginRight: '2px' }
                      : { left: '100%', marginLeft: '2px' }
                  "
                  role="menu"
                  :data-sub-flyout="child.id"
                >
                  <button
                    v-for="(leaf, lidx) in child.children"
                    :key="leaf.id"
                    role="menuitem"
                    tabindex="-1"
                    :data-sub-flyout-index="lidx"
                    :data-menu-item="leaf.id"
                    class="flex w-full items-center text-left text-text-2 transition hover:bg-surface-2 hover:text-text focus:bg-surface-2 focus:text-text focus:outline-none"
                    style="gap: 9px; padding: 6px 8px; font-size: 12px; border-radius: 4px"
                    @click="
                      menuState.projectPath &&
                      activate(leaf, menuState.projectPath, $event.detail === 0)
                    "
                  >
                    <component :is="leaf.icon" :size="13" :stroke-width="1.6" class="shrink-0" />
                    <span class="flex-1 truncate">{{ leaf.label }}</span>
                  </button>
                </div>
              </div>
              <button
                v-else
                role="menuitem"
                tabindex="-1"
                :data-flyout-index="cidx"
                :data-menu-item="child.id"
                class="flex w-full items-center text-left text-text-2 transition hover:bg-surface-2 hover:text-text focus:bg-surface-2 focus:text-text focus:outline-none"
                style="gap: 9px; padding: 6px 8px; font-size: 12px; border-radius: 4px"
                @click="
                  menuState.projectPath &&
                  activate(child, menuState.projectPath, $event.detail === 0)
                "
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
                  <component
                    :is="child.badge.icon"
                    :size="9"
                    :stroke-width="2"
                    class="text-text-3"
                  />
                </span>
                <span
                  v-if="child.state"
                  data-menu-state
                  class="shrink-0 text-text-4"
                  style="font-size: 10.5px"
                  >{{ child.state }}</span
                >
                <span
                  v-if="shortcutFor(child.id)"
                  data-menu-shortcut
                  class="font-mono text-text-4 tabular-nums"
                  style="font-size: 10.5px; letter-spacing: 0.02em"
                  >{{ shortcutFor(child.id) }}</span
                >
              </button>
            </template>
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
          style="
            gap: 9px;
            padding: var(--folder-menu-item-y, 6px) 8px;
            font-size: 12px;
            border-radius: 4px;
            outline: none;
          "
          @click="
            menuState.projectPath && activate(entry, menuState.projectPath, $event.detail === 0)
          "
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
  <!-- Memory U3: what turning consolidation on sends, said before the switch flips. -->
  <Dialog
    :open="sessions.consolidationPrompt !== null"
    size="sm"
    :title="$t('folderMenu.memoryConsolidationTitle')"
    :subtitle="sessions.consolidationPrompt ? folderLabel(sessions.consolidationPrompt) : ''"
    :describedby="consolidationBodyId"
    initial-focus="[data-test='consolidation-cancel']"
    data-test="consolidation-disclosure"
    @close="sessions.cancelMemoryConsolidation()"
  >
    <div
      :id="consolidationBodyId"
      class="flex flex-col gap-2 text-text-2"
      style="font-size: 12.5px; line-height: 19px"
    >
      <p>{{ $t('folderMenu.memoryConsolidationDisclosure') }}</p>
      <p>{{ $t('folderMenu.memoryConsolidationRollupDisclosure') }}</p>
    </div>
    <template #footer>
      <Button
        variant="ghost"
        size="sm"
        data-test="consolidation-cancel"
        @click="sessions.cancelMemoryConsolidation()"
      >
        {{ $t('actions.cancel') }}
      </Button>
      <Button
        variant="primary"
        size="sm"
        data-test="consolidation-confirm"
        @click="sessions.confirmMemoryConsolidation()"
      >
        {{ $t('folderMenu.memoryConsolidationConfirm') }}
      </Button>
    </template>
  </Dialog>
</template>
