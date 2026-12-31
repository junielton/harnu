<script setup lang="ts">
/**
 * The Artifacts index (design.md §6 "Artifacts index", spec S-4): what this session delivered and what the whole
 * project delivered. The seal mounts it over the view state the artifacts store holds. It is teleported to `<body>`,
 * which makes a browser page under it freeze (lib/native-overlay.ts).
 */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  watch,
  type WritableComputedRef
} from 'vue'
import { CalendarDays, Copy, FolderOpen, Layers, PanelLeft, Search, Trash2 } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import ArtifactPreview from './ArtifactPreview.vue'
import ArtifactRow from './ArtifactRow.vue'
import Button from './ui/Button.vue'
import Dialog from './ui/Dialog.vue'
import { useArtifactsStore, type IndexView } from '../stores/artifacts'
import { useSessionsStore } from '../stores/sessions'
import { useSessionLink } from '../lib/artifact-origin'
import {
  filterRows,
  indexPlacement,
  menuPlacement,
  PREVIEW_DOCK_HEIGHT,
  PREVIEW_DOCKED_MIN_HEIGHT,
  previewPlacement,
  projectGroups,
  sessionGroups,
  sessionNameOf,
  type IndexGroup,
  type IndexRow,
  type KindFilter
} from '../lib/artifacts-view'
import { formatAge } from '../lib/your-move-view'

const props = defineProps<{
  sessionId: string
  /** The folder the session's records are listed from. */
  folder: string
  /** The seal: the popover hangs from it. */
  anchor: HTMLElement
  /** Another session whose artifact is on screen. */
  foreign?: string
}>()
/** `back`: the operator left the popover itself, so the terminal takes the focus. */
const emit = defineEmits<{ close: [back: boolean] }>()

const { t } = useI18n()
const artifacts = useArtifactsStore()
const sessions = useSessionsStore()
const link = useSessionLink()
const uid = useId()

const KINDS: KindFilter[] = ['all', 'doc', 'page', 'canvas', 'walk', 'image']
/** The seal mounts this only while the view is this session's. */
const view = artifacts.view!
const field = <K extends keyof IndexView>(key: K): WritableComputedRef<IndexView[K]> =>
  computed<IndexView[K]>({
    get: () => view[key],
    set: (value) => {
      view[key] = value
    }
  })
const scope = field('scope')
const kind = field('kind')
const query = field('query')
const groupBy = field('groupBy')
/** Frozen from the first key in the search or press of a kind filter, until the scope changes. */
const locked = field('height')
const highlighted = field('highlighted')
/** Ages and day groups are read when the popover opens. */
const now = Date.now()

/* ---- Rows -------------------------------------------------------------------------------------- */

const all = computed(() => artifacts.rowsFor(props.folder, props.sessionId))
const inScope = computed(() =>
  scope.value === 'project' ? all.value : all.value.filter((r) => r.owner === props.sessionId)
)
const matching = computed(() => filterRows(inScope.value, { kind: kind.value, query: query.value }))
const projectMatches = computed(
  () => filterRows(all.value, { kind: kind.value, query: query.value }).length
)
const groups = computed<IndexGroup[]>(() =>
  scope.value === 'session'
    ? sessionGroups(matching.value, props.sessionId)
    : projectGroups(matching.value, props.sessionId, groupBy.value, {
        now,
        liveName: artifacts.liveName,
        all: all.value
      })
)
const flat = computed(() => groups.value.flatMap((g) => g.rows))
const indexOf = computed(() => new Map(flat.value.map((r, i) => [r.key, i])))
const rowId = (row: IndexRow): string => `${uid}-row-${indexOf.value.get(row.key)}`

/** "This session" and "Origin unknown": words the app owns, which the row never cuts. */
const fixedWho = (row: IndexRow): boolean => row.owner === null || row.owner === props.sessionId
const nameOf = (owner: string): string => sessionNameOf(owner, all.value, artifacts.liveName)
const whoseRow = (row: IndexRow): string =>
  row.owner === null
    ? t('artifactsIndex.unknown')
    : row.owner === props.sessionId
      ? t('artifactsIndex.thisSession')
      : nameOf(row.owner)
const fromRow = (row: IndexRow): string =>
  row.owner === null ? t('artifactsIndex.unknown') : nameOf(row.owner)
const ageOf = (row: IndexRow): string | null => (row.at === null ? null : formatAge(now - row.at))

/* ---- Preview ----------------------------------------------------------------------------------- */

const highlightedRow = computed(() => flat.value.find((r) => r.key === highlighted.value) ?? null)
/** The preview's second line: whose it is, how old, and whether its worktree is gone. */
function previewMeta(row: IndexRow): string {
  const age = ageOf(row)
  return [
    whoseRow(row),
    row.site ? t('artifactsIndex.preview.live') : age && t('artifactsIndex.preview.ago', { age }),
    row.removed && t('artifactsIndex.preview.keptCopy')
  ]
    .filter(Boolean)
    .join(' · ')
}

/* ---- Group headers ----------------------------------------------------------------------------- */

function heading(group: IndexGroup): string {
  if (group.type === 'open') return t('artifactsIndex.open')
  if (group.type === 'earlier') return t('artifactsIndex.earlier')
  if (group.type === 'day') return t(`artifactsIndex.days.${group.day}`)
  if (group.owner === null) return t('artifactsIndex.unknown')
  const name =
    group.owner === props.sessionId ? t('artifactsIndex.thisSession') : group.sessionName!
  return group.branch ? `${name} · ${group.branch}` : name
}

/** A header of another session the sidebar lists is the way to it. */
const goes = (group: IndexGroup): boolean =>
  group.type === 'session' &&
  !!group.owner &&
  group.owner !== props.sessionId &&
  !!sessions.findSessionById(group.owner)

/** The words of a link to a session: they promise no click that would do nothing. */
function linkWords(id: string, name: string): string {
  const reachable = link.reachable(id)
  if (reachable) return t('terminalSeal.goTo', { name })
  const from = t('artifactOwner.otherStill', { name })
  return reachable === false ? `${from} ${t('artifactOwner.noResume')}` : from
}

function goTo(id: string): void {
  emit('close', false)
  void link.goTo(id)
}

/* ---- Highlight --------------------------------------------------------------------------------- */

const panelEl = ref<HTMLElement | null>(null)
const inputEl = ref<HTMLInputElement | null>(null)

watch(
  flat,
  (rows) => {
    if (!rows.some((r) => r.key === highlighted.value)) highlighted.value = rows[0]?.key ?? null
  },
  { immediate: true }
)

const activeId = computed(() => {
  const row = flat.value.find((r) => r.key === highlighted.value)
  return row ? rowId(row) : undefined
})

const rowEl = (key: string): HTMLElement | null =>
  [...(panelEl.value?.querySelectorAll<HTMLElement>('[data-artifact-row]') ?? [])].find(
    (el) => el.dataset.key === key
  ) ?? null
const focusIn = (key: string, part: '[data-row-open]' | '[data-row-more]'): void =>
  rowEl(key)?.querySelector<HTMLElement>(part)?.focus({ preventScroll: true })
const focusInput = (): void => inputEl.value?.focus({ preventScroll: true })
/** A press or Alt+P leaves the keyboard on the search. */
function togglePreview(): void {
  artifacts.togglePreview()
  focusInput()
}

function highlight(key: string): void {
  if (!menu.value) highlighted.value = key
}

function move(by: number): void {
  const rows = flat.value
  if (!rows.length) return
  const at = indexOf.value.get(highlighted.value ?? '') ?? 0
  const next = rows[Math.max(0, Math.min(rows.length - 1, at + by))]!
  highlighted.value = next.key
  void nextTick(() => rowEl(next.key)?.scrollIntoView?.({ block: 'nearest' }))
}

/* ---- Opening ----------------------------------------------------------------------------------- */

function open(row: IndexRow): void {
  emit('close', false)
  void artifacts.open(props.folder, row)
}

/* ---- Keys -------------------------------------------------------------------------------------- */

/**
 * Tab stays inside, so Esc always reaches the popover. Only the two ends wrap. It listens on the popover alone:
 * with the focus in the terminal, Tab is the CLI's.
 */
function wrapTab(e: KeyboardEvent): void {
  // A docked preview's art holds buttons of its own (a code block's copy) and is inert: they are no stop.
  const stops = [...panelEl.value!.querySelectorAll<HTMLElement>('button, input')].filter(
    (el) => !el.closest('[inert]')
  )
  const [from, to] = e.shiftKey ? [stops[0], stops.at(-1)] : [stops.at(-1), stops[0]]
  if (e.target !== from && !(e.shiftKey && e.target === panelEl.value)) return
  e.preventDefault()
  to!.focus()
}

function onKeydown(e: KeyboardEvent): void {
  const target = e.target as HTMLElement
  const onInput = target === inputEl.value
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    if (menu.value) closeMenu(true)
    else emit('close', true)
  } else if (e.key === 'Tab') {
    wrapTab(e)
  } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyP') {
    // By `code`: with Option held, macOS gives another character for the key.
    e.preventDefault()
    e.stopPropagation()
    togglePreview()
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    if (!onInput) focusInput()
    move(e.key === 'ArrowDown' ? 1 : -1)
  } else if (e.key === 'Enter' && onInput) {
    e.preventDefault()
    const row = flat.value.find((r) => r.key === highlighted.value)
    if (row) open(row)
  } else if (e.key === 'ArrowRight') {
    const atEnd =
      onInput &&
      inputEl.value!.selectionStart === query.value.length &&
      inputEl.value!.selectionEnd === query.value.length
    const key = target.matches('[data-row-open]')
      ? target.closest<HTMLElement>('[data-artifact-row]')!.dataset.key!
      : atEnd
        ? highlighted.value
        : null
    if (!key || !rowEl(key)?.querySelector('[data-row-more]')) return
    e.preventDefault()
    focusIn(key, '[data-row-more]')
  } else if (e.key === 'ArrowLeft' && target.matches('[data-row-more]')) {
    e.preventDefault()
    focusIn(target.closest<HTMLElement>('[data-artifact-row]')!.dataset.key!, '[data-row-open]')
  } else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    // The character then lands in the field that has just taken the focus.
    if (!onInput) focusInput()
  }
}

/* ---- Height and place -------------------------------------------------------------------------- */

const place = ref({ left: 0, top: 0, maxHeight: 384 })
const viewportHeight = ref(window.innerHeight)
/** Where the preview goes, or `null` while it is off. */
const preview = computed(() =>
  artifacts.previewOn
    ? previewPlacement({ popover: place.value, viewportHeight: viewportHeight.value })
    : null
)
const docked = computed(() => preview.value?.docked === true)
const sideBox = computed(() => {
  const at = preview.value
  if (!at || at.docked) return undefined
  return {
    left: `${at.left}px`,
    top: `${at.top}px`,
    width: `${at.width}px`,
    height: `${at.height}px`
  }
})
/** What the docked preview adds to the popover, with its margin. */
const dockRoom = (): number => (docked.value ? PREVIEW_DOCK_HEIGHT + 4 : 0)
/** The docked preview grows the popover downward, so no row moves; a locked height stays the list's own. */
const panelStyle = computed(() => ({
  left: `${place.value.left}px`,
  top: `${place.value.top}px`,
  maxHeight: `${
    docked.value
      ? Math.max(place.value.maxHeight, PREVIEW_DOCKED_MIN_HEIGHT)
      : place.value.maxHeight
  }px`,
  minHeight: docked.value ? `${PREVIEW_DOCKED_MIN_HEIGHT}px` : undefined,
  height: locked.value === null ? undefined : `${locked.value + dockRoom()}px`
}))
function lock(): void {
  if (locked.value === null && panelEl.value?.offsetHeight) {
    locked.value = panelEl.value.offsetHeight - dockRoom()
  }
}

function onSearch(e: Event): void {
  lock()
  query.value = (e.target as HTMLInputElement).value
}

function setKind(value: KindFilter): void {
  lock()
  kind.value = value
  focusInput()
}

function setScope(value: 'session' | 'project'): void {
  if (scope.value !== value) locked.value = null
  scope.value = value
  focusInput()
}

function setGroup(value: 'session' | 'day'): void {
  groupBy.value = value
  focusInput()
}

function clear(): void {
  query.value = ''
  kind.value = 'all'
  focusInput()
}

function measure(): void {
  const seal = props.anchor.getBoundingClientRect()
  const terminal = props.anchor.closest('[data-terminal-session]') ?? props.anchor
  place.value = indexPlacement({
    seal,
    terminalBottom: terminal.getBoundingClientRect().bottom,
    viewportWidth: window.innerWidth
  })
  viewportHeight.value = window.innerHeight
}
// Before the first render: a preview placed from an unmeasured popover would mount docked, then move.
measure()

/* ---- Row menu ---------------------------------------------------------------------------------- */

const menuEl = ref<HTMLElement | null>(null)
const menu = ref<{
  row: IndexRow
  button: HTMLElement
  point: { x: number; y: number } | null
  style: { left: string; top: string; transformOrigin: string } | null
} | null>(null)

async function openMenu(
  row: IndexRow,
  button: HTMLElement,
  point: { x: number; y: number } | null
): Promise<void> {
  highlighted.value = row.key
  menu.value = { row, button, point, style: null }
  await nextTick()
  const el = menuEl.value
  if (!el || !menu.value) return
  const { left, top, up } = menuPlacement({
    anchor: button.getBoundingClientRect(),
    point,
    size: { width: el.offsetWidth, height: el.offsetHeight },
    viewport: { width: window.innerWidth, height: window.innerHeight }
  })
  menu.value.style = {
    left: `${left}px`,
    top: `${top}px`,
    transformOrigin: up ? 'bottom right' : 'top right'
  }
  // Only once it is placed: a browser ignores `focus()` on a hidden element.
  await nextTick()
  el.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })
}

function closeMenu(focusRow: boolean): void {
  const key = menu.value?.row.key
  menu.value = null
  if (focusRow && key) focusIn(key, '[data-row-open]')
}

function onMenuKeydown(e: KeyboardEvent): void {
  const items = [...menuEl.value!.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  const at = items.indexOf(document.activeElement as HTMLElement)
  if (e.key === 'Escape' || e.key === 'Tab' || e.key === 'ArrowLeft') {
    e.preventDefault()
    e.stopPropagation()
    closeMenu(true)
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    e.stopPropagation()
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
}

function fromMenu(action: 'showInFiles' | 'copyPath'): void {
  const row = menu.value!.row
  closeMenu(true)
  void artifacts[action](props.folder, row)
}

/* ---- Remove ------------------------------------------------------------------------------------ */

const confirming = ref<IndexRow | null>(null)

/**
 * Closing the artifact's tab may rebuild the terminal, and this popover with it: where the focus goes next is
 * written to the view first, so whichever instance is on screen takes it.
 */
async function remove(row: IndexRow): Promise<void> {
  confirming.value = null
  const at = indexOf.value.get(row.key) ?? 0
  const next = (flat.value[at + 1] ?? flat.value[at - 1])?.key ?? null
  view.highlighted = view.focusRow = next
  if (!(await artifacts.remove(props.folder, row))) {
    view.highlighted = view.focusRow = row.key
  } else if (!artifacts.rowsFor(props.folder, props.sessionId).length) {
    return emit('close', true)
  }
  await nextTick()
  takeFocus()
}

function takeFocus(): void {
  const key = view.focusRow
  if (key && rowEl(key)) focusIn(key, '[data-row-open]')
  else focusInput()
}

function askRemove(): void {
  const row = menu.value!.row
  closeMenu(false)
  if (artifacts.isUnsaved(row)) confirming.value = row
  else void remove(row)
}

function cancelRemove(): void {
  const key = confirming.value?.key
  confirming.value = null
  if (key) focusIn(key, '[data-row-open]')
}

/* ---- Outside presses --------------------------------------------------------------------------- */

const outsideMenu = (e: Event): boolean => !!menu.value && !menuEl.value?.contains(e.target as Node)
const previewEl = ref<InstanceType<typeof ArtifactPreview> | null>(null)

/** With a menu open, a press outside it closes that menu and does nothing else. */
function onDown(e: MouseEvent): void {
  if (confirming.value) return
  if (menu.value) {
    if (outsideMenu(e)) e.preventDefault()
    return
  }
  const target = e.target as Node
  const inside = [panelEl.value, previewEl.value?.$el as Node | undefined, props.anchor]
  if (!inside.some((el) => el?.contains(target))) emit('close', false)
}

function onClick(e: MouseEvent): void {
  if (!outsideMenu(e)) return
  e.preventDefault()
  e.stopPropagation()
  closeMenu(true)
}

function onWheel(e: WheelEvent): void {
  if (menu.value) e.preventDefault()
}

function onResize(): void {
  if (menu.value) closeMenu(true)
  measure()
}

onMounted(() => {
  window.addEventListener('mousedown', onDown, true)
  window.addEventListener('click', onClick, true)
  window.addEventListener('wheel', onWheel, { passive: false, capture: true })
  window.addEventListener('resize', onResize)
  takeFocus()
})
onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onDown, true)
  window.removeEventListener('click', onClick, true)
  window.removeEventListener('wheel', onWheel, true)
  window.removeEventListener('resize', onResize)
})

const SEGMENT = 'h-5 rounded-xs px-2 text-[11px] text-text-2'
const MENU_ITEM =
  'flex w-full items-center gap-[9px] rounded py-1.5 pr-3 pl-2 text-left text-xs/4 outline-none'
</script>

<template>
  <Teleport to="body">
    <div
      ref="panelEl"
      role="dialog"
      tabindex="-1"
      :aria-label="$t('artifactsIndex.title')"
      class="anim-fade-in-scale app-no-drag fixed z-40 flex w-[356px] flex-col rounded-lg border border-border-2 bg-surface-2 p-1 shadow-pop outline-none"
      :style="panelStyle"
      data-testid="artifacts-index"
      @keydown="onKeydown"
    >
      <div class="flex h-7 shrink-0 items-center gap-1 px-0.5">
        <label
          class="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-sm border border-border-2 bg-surface px-1.5 text-text-2 focus-within:border-accent"
        >
          <Search :size="12" :stroke-width="1.7" class="shrink-0" aria-hidden="true" />
          <input
            ref="inputEl"
            type="text"
            :value="query"
            class="no-default-ring min-w-0 flex-1 bg-transparent text-xs/4 text-text outline-none"
            :placeholder="$t('artifactsIndex.search')"
            :aria-label="$t('artifactsIndex.search')"
            :aria-controls="`${uid}-list`"
            :aria-activedescendant="activeId"
            autocomplete="off"
            spellcheck="false"
            data-artifacts-search
            @input="onSearch"
          />
        </label>
        <div
          role="group"
          :aria-label="$t('artifactsIndex.scopeGroup')"
          class="flex h-6 shrink-0 gap-px rounded-sm border border-border-2 p-px"
        >
          <button
            v-for="value in ['session', 'project'] as const"
            :key="value"
            type="button"
            :class="[SEGMENT, scope === value ? 'bg-accent-soft font-semibold text-text' : '']"
            :aria-pressed="scope === value"
            :title="$t(`artifactsIndex.${value}Tip`)"
            :data-scope="value"
            @click="setScope(value)"
          >
            {{ $t(`artifactsIndex.${value}`) }}
          </button>
        </div>
        <button
          type="button"
          class="grid h-6 w-6 shrink-0 place-items-center rounded-sm"
          :class="
            artifacts.previewOn
              ? 'bg-accent-soft text-text'
              : 'text-text-2 hover:bg-surface hover:text-text'
          "
          :aria-pressed="artifacts.previewOn"
          :title="$t('artifactsIndex.preview.toggle')"
          :aria-label="$t('artifactsIndex.preview.toggle')"
          data-preview-toggle
          @click="togglePreview"
        >
          <PanelLeft :size="14" :stroke-width="1.7" aria-hidden="true" />
        </button>
      </div>

      <div class="flex h-7 shrink-0 items-center gap-1 px-0.5">
        <div
          role="group"
          :aria-label="$t('artifactsIndex.kindGroup')"
          class="flex min-w-0 flex-1 gap-0.5"
        >
          <button
            v-for="value in KINDS"
            :key="value"
            type="button"
            class="h-5 rounded-full px-1.5 text-[11px]/4 hover:bg-surface hover:text-text"
            :class="kind === value ? 'bg-accent-soft font-semibold text-text' : 'text-text-2'"
            :aria-pressed="kind === value"
            :data-kind="value"
            @click="setKind(value)"
          >
            {{ $t(`artifactsIndex.kinds.${value}`) }}
          </button>
        </div>
        <!-- The box stays in Session, so the filters never move. -->
        <div
          role="group"
          :aria-label="$t('artifactsIndex.groupBy')"
          class="flex h-5 w-11 shrink-0 justify-end gap-1"
        >
          <template v-if="scope === 'project'">
            <button
              v-for="value in ['session', 'day'] as const"
              :key="value"
              type="button"
              class="grid h-5 w-5 place-items-center rounded-xs"
              :class="groupBy === value ? 'bg-accent-soft text-text' : 'text-text-2'"
              :aria-pressed="groupBy === value"
              :title="$t(value === 'day' ? 'artifactsIndex.byDay' : 'artifactsIndex.bySession')"
              :aria-label="
                $t(value === 'day' ? 'artifactsIndex.byDay' : 'artifactsIndex.bySession')
              "
              :data-group="value"
              @click="setGroup(value)"
            >
              <component
                :is="value === 'day' ? CalendarDays : Layers"
                :size="12"
                :stroke-width="1.7"
                aria-hidden="true"
              />
            </button>
          </template>
        </div>
      </div>

      <template v-if="foreign">
        <button
          type="button"
          class="flex h-7 w-full shrink-0 items-center gap-2 rounded-sm pr-1 pl-3 text-left text-xs text-text hover:bg-surface focus-visible:bg-surface"
          :title="linkWords(foreign, link.name(foreign))"
          :aria-label="linkWords(foreign, link.name(foreign))"
          data-goto-owner
          @click="goTo(foreign)"
        >
          <span class="grid h-4 w-4 shrink-0 place-items-center">
            <span class="grid h-3.5 w-3.5 place-items-center rounded-xs bg-warning text-bg">
              <Layers :size="10" :stroke-width="2.2" aria-hidden="true" />
            </span>
          </span>
          <span class="min-w-0 truncate">{{
            link.reachable(foreign)
              ? $t('terminalSeal.goTo', { name: link.name(foreign) })
              : $t('artifactsIndex.ownerStill', { name: link.name(foreign) })
          }}</span>
        </button>
        <div class="my-1 shrink-0 border-t border-border" />
      </template>

      <div
        :id="`${uid}-list`"
        class="scrollable mt-0.5 min-h-0 overflow-y-auto [scrollbar-gutter:stable]"
        :class="locked === null ? 'flex-initial' : 'flex-1'"
        data-artifacts-list
      >
        <div
          v-for="group in groups"
          :key="group.id"
          role="group"
          :aria-label="heading(group)"
          data-artifact-group
        >
          <component
            :is="goes(group) ? 'button' : 'div'"
            :type="goes(group) ? 'button' : undefined"
            class="group/head sticky top-0 z-10 flex h-6 w-full items-center gap-2 bg-surface-2 pr-1 pl-3 text-left text-[11px] text-text-2 focus-visible:-outline-offset-2!"
            :title="goes(group) ? linkWords(group.owner!, group.sessionName!) : undefined"
            data-artifact-head
            @click="goes(group) && goTo(group.owner!)"
          >
            <span
              v-if="group.type === 'session' && group.owner === sessionId"
              class="grid h-4 w-4 shrink-0 place-items-center text-artifact-own"
            >
              <Layers :size="12" :stroke-width="1.8" aria-hidden="true" />
            </span>
            <span
              class="min-w-0 flex-1 truncate"
              :class="goes(group) ? 'group-hover/head:text-text group-hover/head:underline' : ''"
              data-head-name
              >{{ heading(group) }}</span
            >
            <span class="tabular-nums" data-head-count>{{ group.rows.length }}</span>
          </component>
          <ArtifactRow
            v-for="row in group.rows"
            :key="row.key"
            :row="row"
            :row-id="rowId(row)"
            :who="group.rowsNameSession ? whoseRow(row) : null"
            :who-fixed="fixedWho(row)"
            :from="fromRow(row)"
            :age="ageOf(row)"
            :highlighted="highlighted === row.key"
            :menu-open="menu?.row.key === row.key"
            @open="open(row)"
            @highlight="highlight(row.key)"
            @menu="(button, point) => openMenu(row, button, point)"
          />
        </div>

        <div
          v-if="!flat.length"
          class="flex flex-col items-center gap-2 px-3 py-5 text-center text-xs text-text-2"
          data-artifacts-empty
        >
          <template v-if="query || kind !== 'all'">
            <p>
              {{
                query ? $t('artifactsIndex.noMatchQuery', { query }) : $t('artifactsIndex.noMatch')
              }}
            </p>
            <button
              v-if="scope === 'session' && projectMatches"
              type="button"
              class="text-text underline"
              @click="setScope('project')"
            >
              {{ $t('artifactsIndex.searchProject', { n: projectMatches }) }}
            </button>
            <button v-else type="button" class="text-text underline" @click="clear">
              {{ $t('artifactsIndex.clear') }}
            </button>
          </template>
          <template v-else>
            <p>{{ $t('artifactsIndex.nothing') }}</p>
            <button
              v-if="scope === 'session' && all.length"
              type="button"
              class="text-text underline"
              @click="setScope('project')"
            >
              {{ $t('artifactsIndex.seeProject', { n: all.length }) }}
            </button>
          </template>
        </div>
      </div>

      <ArtifactPreview
        v-if="docked"
        ref="previewEl"
        docked
        :folder="folder"
        :row="highlightedRow"
        :meta="previewMeta"
        :style="{ height: `${PREVIEW_DOCK_HEIGHT}px` }"
      />
    </div>

    <ArtifactPreview
      v-if="sideBox"
      ref="previewEl"
      :docked="false"
      :folder="folder"
      :row="highlightedRow"
      :meta="previewMeta"
      :style="sideBox"
    />

    <div
      v-if="menu"
      ref="menuEl"
      role="menu"
      :aria-label="$t('artifactsIndex.more')"
      class="anim-fade-in-scale app-no-drag fixed z-50 min-w-[200px] rounded-[7px] border border-border-2 bg-surface p-1 shadow-pop"
      :style="menu.style ?? { left: '0px', top: '0px', visibility: 'hidden' }"
      data-artifact-menu
      @keydown="onMenuKeydown"
      @mousedown.prevent
      @contextmenu.prevent
    >
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        :class="[
          MENU_ITEM,
          'text-text-2 hover:bg-surface-2 hover:text-text focus:bg-surface-2 focus:text-text'
        ]"
        @click="fromMenu('showInFiles')"
      >
        <FolderOpen :size="13" :stroke-width="1.6" class="shrink-0" aria-hidden="true" />
        <span>{{ $t('artifactsIndex.showInFiles') }}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        :class="[
          MENU_ITEM,
          'text-text-2 hover:bg-surface-2 hover:text-text focus:bg-surface-2 focus:text-text'
        ]"
        @click="fromMenu('copyPath')"
      >
        <Copy :size="13" :stroke-width="1.6" class="shrink-0" aria-hidden="true" />
        <span>{{ $t('artifactsIndex.copyPath') }}</span>
      </button>
      <div role="separator" class="mx-0.5 my-1 border-t border-border" />
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        :class="[MENU_ITEM, 'text-red hover:bg-red-soft focus:bg-red-soft']"
        :title="$t('artifactsIndex.removeTip')"
        :aria-label="$t('artifactsIndex.removeTip')"
        @click="askRemove"
      >
        <Trash2 :size="13" :stroke-width="1.6" class="shrink-0" aria-hidden="true" />
        <span>{{ $t('artifactsIndex.remove') }}</span>
      </button>
    </div>
  </Teleport>

  <Dialog
    :open="!!confirming"
    size="sm"
    :title="$t('artifactsIndex.confirm.title', { name: confirming?.name ?? '' })"
    initial-focus="[data-test='artifact-remove-cancel']"
    data-test="artifact-remove-dialog"
    @close="cancelRemove"
  >
    <p class="text-[12.5px] leading-[19px] text-text-2">{{ $t('artifactsIndex.confirm.body') }}</p>
    <template #footer>
      <Button variant="ghost" size="sm" data-test="artifact-remove-cancel" @click="cancelRemove">
        {{ $t('artifactsIndex.confirm.cancel') }}
      </Button>
      <Button variant="danger" size="sm" @click="remove(confirming!)">
        {{ $t('artifactsIndex.confirm.discard') }}
      </Button>
    </template>
  </Dialog>
</template>
