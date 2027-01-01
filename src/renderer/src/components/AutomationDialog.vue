<script setup lang="ts">
/**
 * Automations P4 S-7 — the automation dialog and the delete confirmation (design.md §6 "Automation
 * dialog", "Trigger list", "Delete"; PRD §7.14).
 *
 * One component draws whichever the store's `dialog` asks for: `new` (with the project New here was
 * opened from), `edit`, or `delete`. Whoever opens it (the main screen's **New**, a detail's **Edit**
 * or **Delete**) only sets that state.
 *
 * The form edits a local draft (`lib/automation-form.ts`) and writes nothing until Save. Fields it
 * does not draw (run on boot, the system prompt, a trigger kind phase 4 cannot edit) are kept as
 * stored. Saving is refused, with the reason under the field, for no name, no trigger, a time or
 * hours field that does not read as HH:MM, no prompt or no project.
 *
 * P5 S-6: every trigger kind gets a row (`describeTrigger`); one with a detail (a clock, a file path,
 * a card column, a check's "yours") opens its small form in place. While a project is not on GitHub
 * (its origin read with `githubPullsUrl`, no `gh` call) the trigger list's GitHub items are disabled
 * and a GitHub trigger refuses Save. _Only if_ adds the event conditions and the people picker
 * (`AutomationConditions.vue`), and Save is refused for Make changes on a trigger others can cause
 * without people (R-10), naming why.
 *
 * P8 S-6: with `routine`, the bot form asks for a new routine. The store's `dialog` is not read, there is no _In_
 * field (the bot's place decides it), and the main button gives the draft back instead of saving it. The project of
 * a repo bot's routine that exists is fixed.
 */
import { computed, nextTick, ref, watch, type WritableComputedRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, ChevronRight, Pencil, Plus, TriangleAlert, X, Zap } from '@lucide/vue'
import Dialog from './ui/Dialog.vue'
import Button from './ui/Button.vue'
import SegmentedControl from './ui/SegmentedControl.vue'
import FolderCombobox from './ui/FolderCombobox.vue'
import SchedulerPromptField from './SchedulerPromptField.vue'
import TriggerPicker from './TriggerPicker.vue'
import AutomationConditions from './AutomationConditions.vue'
import { useAutomationsStore } from '../stores/automations'
import { useBotsStore } from '../stores/bots'
import { useSessionsStore } from '../stores/sessions'
import {
  CARD_COLUMNS,
  conditionName,
  draftFrom,
  draftToSave,
  effortOptions,
  filePathOk,
  MAX_TRIGGERS,
  readsGithub,
  refusals,
  triggerHasDetail,
  triggerTrustOf,
  unofferedConditions,
  runsPerWeek,
  toggleDay,
  triggerDays,
  withIntervalDays,
  type AutomationDraft,
  type Refusal
} from '../lib/automation-form'
import {
  describeTrigger,
  SUBJECTS,
  type Translate,
  DEFAULT_HOURS,
  DEFAULT_INTERVAL,
  DEFAULT_TIMES,
  hoursCondition,
  ifMissedAfterSwitch,
  MAX_PROJECTS,
  MAX_TIMES,
  normalizeTime,
  WEEK_ORDER,
  withHours,
  type AutomationTrigger,
  type ClockTrigger,
  type IntervalTrigger,
  type TimesTrigger
} from '../lib/automations-view'
import { pickProject } from '../lib/pick-project'
import type { AvailableSkill, Effort, NotifyOn } from '../../../preload'

const { t } = useI18n()
const props = defineProps<{
  /** A routine of a bot that is being made: its draft so far, its project (none: general) and the place's name. */
  routine?: { draft?: AutomationDraft; folder?: string; place: string }
}>()
const emit = defineEmits<{ routine: [draft: AutomationDraft]; close: [] }>()
const store = useAutomationsStore()
const bots = useBotsStore()
const asked = computed(() => (props.routine ? null : store.dialog))
function close(): void {
  if (props.routine) emit('close')
  else store.closeDialog()
}
const sessions = useSessionsStore()

const draft = ref<AutomationDraft | null>(null)
/** Save was pressed once: the refusals show from then on, and leave as each field is filled. */
const attempted = ref(false)
const saving = ref(false)
const saveError = ref<string | null>(null)
/** The index (in `draft.triggers`) of the trigger whose small form is open. */
const openRow = ref<number | null>(null)
const pickerOpen = ref(false)
const showMore = ref(false)
const dayRefused = ref(false)
const timeDrafts = ref<string[]>([])
const hoursDraft = ref({ from: '', to: '' })
const deleting = ref(false)

const editing = computed(() => {
  const d = asked.value
  return d?.kind === 'edit' ? (store.items.find((a) => a.id === d.id) ?? null) : null
})
const formOpen = computed(
  () =>
    props.routine !== undefined ||
    asked.value?.kind === 'new' ||
    (asked.value?.kind === 'edit' && editing.value !== null)
)
/** stp-12 delta 1: how many old entries the Remove confirm is about, while it is open. */
const unmigratedCount = computed(() =>
  asked.value?.kind === 'removeUnmigrated' ? asked.value.n : null
)
const removingOld = ref(false)

async function onConfirmRemoveOld(): Promise<void> {
  if (removingOld.value) return
  removingOld.value = true
  try {
    // A refusal keeps the confirm open; the strip says why, and Remove can be pressed again.
    const result = await store.removeUnmigrated()
    if (result?.ok) store.closeDialog()
  } finally {
    removingOld.value = false
  }
}

const deleteTarget = computed(() => {
  const d = asked.value
  return d?.kind === 'delete' ? (store.items.find((a) => a.id === d.id) ?? null) : null
})

const translate = t as Translate
const title = computed(() =>
  editing.value
    ? t('automations.form.editTitle', { name: editing.value.name })
    : t('automations.form.newTitle')
)

// ── Refusals ─────────────────────────────────────────────────────────────
/** A red time or hours field refuses Save too (it says why under the field already). */
const pending = computed(() => ({
  badTime: timeDrafts.value.some(isBadTime),
  badHours: !!hours.value && hoursProblem.value !== null,
  notOnGithub: notOnGithub.value
}))
/** A new routine names no project: the bot's place is its own. */
const wrong = (d: AutomationDraft): Refusal[] =>
  refusals(d, pending.value).filter((r) => !props.routine || r !== 'project')
const shownRefusals = computed<Refusal[]>(() =>
  attempted.value && draft.value ? wrong(draft.value) : []
)
const refused = (field: Refusal): boolean => shownRefusals.value.includes(field)

// ── When ─────────────────────────────────────────────────────────────────
const isClock = (tr: AutomationTrigger): tr is ClockTrigger =>
  tr.kind === 'interval' || tr.kind === 'times'

const triggerRows = computed(() =>
  (draft.value?.triggers ?? []).map((tr, index) => ({ tr, index }))
)
/** The open row's trigger, of any kind. */
const openAny = computed<AutomationTrigger | null>(() => {
  const i = openRow.value
  return i === null ? null : (draft.value?.triggers[i] ?? null)
})
const hasEventTrigger = computed(() => (draft.value?.triggers ?? []).some((tr) => !isClock(tr)))
const openTrigger = computed<ClockTrigger | null>(() => {
  const i = openRow.value
  const tr = i === null ? undefined : draft.value?.triggers[i]
  return tr && isClock(tr) ? tr : null
})

function setTrigger(index: number, next: AutomationTrigger): void {
  if (!draft.value) return
  draft.value.triggers = draft.value.triggers.map((tr, i) => (i === index ? next : tr))
}

function editRow(index: number): void {
  pickerOpen.value = false
  dayRefused.value = false
  openRow.value = openRow.value === index ? null : index
  syncTimes()
}

function removeRow(index: number): void {
  if (!draft.value) return
  draft.value.triggers = draft.value.triggers.filter((_, i) => i !== index)
  remembered.delete(index)
  if (openRow.value === index) {
    // Its red time field goes with it, so Save is not refused for a field no longer on screen.
    openRow.value = null
    syncTimes()
  } else if (openRow.value !== null && openRow.value > index) openRow.value -= 1
}

const canAddTrigger = computed(() => (draft.value?.triggers.length ?? 0) < MAX_TRIGGERS)

function addTrigger(picked: AutomationTrigger): void {
  pickerOpen.value = false
  if (!draft.value || !canAddTrigger.value) return
  const fresh: AutomationTrigger =
    picked.kind === 'times'
      ? { ...DEFAULT_TIMES, days: [...DEFAULT_TIMES.days], at: [...DEFAULT_TIMES.at] }
      : picked.kind === 'interval'
        ? { ...DEFAULT_INTERVAL }
        : { ...picked }
  draft.value.triggers = [...draft.value.triggers, fresh]
  if (triggerHasDetail(fresh)) editRow(draft.value.triggers.length - 1)
}

// ── Event triggers' small forms (P5 S-6) ───────────────────────────────────────────────────────
function onFilePath(e: Event): void {
  const tr = openAny.value
  if (openRow.value === null || tr?.kind !== 'file') return
  setTrigger(openRow.value, { ...tr, path: (e.target as HTMLInputElement).value.trim() })
}

function onCardColumn(to: string | null): void {
  const tr = openAny.value
  if (openRow.value === null || tr?.kind !== 'card') return
  const { to: _old, ...rest } = tr
  void _old
  setTrigger(openRow.value, to ? { ...rest, to } : rest)
}

function onMine(e: Event): void {
  const tr = openAny.value
  if (openRow.value === null || tr?.kind !== 'pr') return
  const { mine: _old, ...rest } = tr
  void _old
  setTrigger(openRow.value, (e.target as HTMLInputElement).checked ? { ...rest, mine: true } : rest)
}

/** A row's file path refuses Save only once Save was pressed, or once something was typed. */
const pathBad = (tr: AutomationTrigger): boolean =>
  tr.kind === 'file' && !filePathOk(tr.path) && (attempted.value || tr.path !== '')

// ── GitHub (P5 S-6, PRD §10) ─────────────────────────────────────────────────────────────────
/** Each project's origin, read once: `true` on GitHub, `false` not, absent while unknown. */
const onGithub = ref<Record<string, boolean>>({})
watch(
  () => draft.value?.folders.join('\n') ?? '',
  () => {
    for (const folder of draft.value?.folders ?? []) {
      if (folder in onGithub.value) continue
      void Promise.resolve()
        .then(() => window.api.githubPullsUrl(folder))
        .then((url: unknown) => {
          // Only a read that answered decides; a missing answer leaves it unknown.
          if (url === null || typeof url === 'string') {
            onGithub.value = { ...onGithub.value, [folder]: typeof url === 'string' }
          }
        })
        .catch(() => undefined)
    }
  },
  { immediate: true }
)
const notOnGithub = computed(() =>
  // A general bot's home is no repository.
  props.routine && !props.routine.folder
    ? [props.routine.place]
    : (draft.value?.folders ?? []).filter((f) => onGithub.value[f] === false)
)
const notGithubName = computed(() =>
  props.routine ? props.routine.place : folderAlias(notOnGithub.value[0] ?? '')
)
const githubBlocked = computed(() =>
  notOnGithub.value.length > 0
    ? t('automations.trigger.notOnGithub', { name: notGithubName.value })
    : null
)
/** Make changes on a trigger other people can cause: the red note says people are required. */
const othersCanStart = computed(() =>
  (draft.value?.triggers ?? []).some((tr) => triggerTrustOf(tr) === 'others')
)
const unofferedNames = computed(() =>
  draft.value ? unofferedConditions(draft.value).map((c) => conditionName(c.kind, t)) : []
)
const detailMissingNames = computed(() =>
  (draft.value?.conditions ?? [])
    .filter(
      (c) =>
        (c.kind === 'label' && c.name.trim() === '') ||
        (c.kind === 'branch' && c.glob.trim() === '') ||
        (c.kind === 'paths' && c.globs.length === 0)
    )
    .map((c) => conditionName(c.kind, t))
)

/** What each kind last held, per row, so switching back and forth loses nothing. */
const remembered = new Map<number, { interval?: IntervalTrigger; times?: TimesTrigger }>()

function setKind(kind: ClockTrigger['kind']): void {
  const index = openRow.value
  const prev = openTrigger.value
  if (index === null || !prev || !draft.value || prev.kind === kind) return
  const memory = remembered.get(index) ?? {}
  if (prev.kind === 'interval') memory.interval = prev
  else memory.times = prev
  remembered.set(index, memory)
  const next: ClockTrigger =
    memory[kind] ??
    (kind === 'times'
      ? { ...DEFAULT_TIMES, days: [...DEFAULT_TIMES.days] }
      : { ...DEFAULT_INTERVAL })
  setTrigger(index, next)
  draft.value.ifMissed = ifMissedAfterSwitch(draft.value.ifMissed, prev.kind, kind)
  dayRefused.value = false
  syncTimes()
}

function onMinutes(e: Event): void {
  const tr = openTrigger.value
  const raw = Number((e.target as HTMLInputElement).value)
  if (openRow.value === null || tr?.kind !== 'interval' || !Number.isFinite(raw) || raw < 1) return
  setTrigger(openRow.value, { ...tr, everyMinutes: Math.round(raw) })
}

const shownDays = computed<readonly number[]>(() =>
  openTrigger.value ? triggerDays(openTrigger.value) : []
)

function onDay(day: number): void {
  const tr = openTrigger.value
  if (openRow.value === null || !tr) return
  const next = toggleDay(triggerDays(tr), day)
  dayRefused.value = next === null
  if (next === null) return
  setTrigger(
    openRow.value,
    tr.kind === 'times' ? { ...tr, days: next } : withIntervalDays(tr, next)
  )
}

// Times: what is typed, kept until every filled row reads as HH:MM.
const isBadTime = (s: string): boolean => s.trim() !== '' && normalizeTime(s) === null

function syncTimes(): void {
  const tr = openTrigger.value
  timeDrafts.value = tr?.kind === 'times' ? [...tr.at] : []
}

function commitTimes(): void {
  const tr = openTrigger.value
  if (openRow.value === null || tr?.kind !== 'times' || timeDrafts.value.some(isBadTime)) return
  const at = timeDrafts.value.filter((s) => s.trim() !== '').map((s) => normalizeTime(s) as string)
  if (at.length === 0 || at.length > MAX_TIMES) return
  timeDrafts.value = timeDrafts.value.map((s) => normalizeTime(s) ?? s)
  setTrigger(openRow.value, { ...tr, at })
}

function onTime(index: number, e: Event): void {
  timeDrafts.value[index] = (e.target as HTMLInputElement).value
  commitTimes()
}

function addTime(): void {
  if (timeDrafts.value.length < MAX_TIMES) timeDrafts.value.push('')
}

const canRemoveTime = (index: number): boolean =>
  timeDrafts.value.some((s, i) => i !== index && normalizeTime(s) !== null)

function removeTime(index: number): void {
  if (!canRemoveTime(index)) return
  timeDrafts.value.splice(index, 1)
  commitTimes()
}

// ── Only if ──────────────────────────────────────────────────────────────
const hours = computed(() => (draft.value ? hoursCondition(draft.value.conditions) : undefined))

function syncHours(): void {
  hoursDraft.value = { from: hours.value?.from ?? '', to: hours.value?.to ?? '' }
}

function setHours(on: boolean): void {
  if (!draft.value) return
  draft.value.conditions = withHours(draft.value.conditions, on ? { ...DEFAULT_HOURS } : null)
  syncHours()
}

const hoursProblem = computed<'invalid' | 'same' | null>(() => {
  const from = normalizeTime(hoursDraft.value.from)
  const to = normalizeTime(hoursDraft.value.to)
  if (!from || !to) return 'invalid'
  return from === to ? 'same' : null
})
const crossesMidnight = computed(
  () =>
    hoursProblem.value === null &&
    (normalizeTime(hoursDraft.value.from) as string) >
      (normalizeTime(hoursDraft.value.to) as string)
)

function onHours(end: 'from' | 'to', e: Event): void {
  hoursDraft.value[end] = (e.target as HTMLInputElement).value
  if (!draft.value || hoursProblem.value) return
  draft.value.conditions = withHours(draft.value.conditions, {
    kind: 'hours',
    from: normalizeTime(hoursDraft.value.from) as string,
    to: normalizeTime(hoursDraft.value.to) as string
  })
}

// ── Do ───────────────────────────────────────────────────────────────────
const skills = ref<AvailableSkill[]>([])
watch(
  () => draft.value?.folders[0],
  async (folder) => {
    if (!folder) {
      skills.value = []
      return
    }
    try {
      skills.value = (await window.api.skillsAvailable(folder)) ?? []
    } catch {
      skills.value = []
    }
  },
  { immediate: true }
)

// ── In ───────────────────────────────────────────────────────────────────
function folderAlias(path: string): string {
  const known = sessions.folders.find((f) => f.path === path)
  return known?.alias || path.split(/[/\\]/).filter(Boolean).pop() || path
}

/** The routine of a bot that lives in a project works in that project (main holds it to that too). */
const placeFixed = computed(() => {
  const owner = editing.value?.ownerBot
  return bots.rows.some((r) => r.bot.id === owner && r.bot.home === 'repo')
})

const atProjectLimit = computed(() => (draft.value?.folders.length ?? 0) >= MAX_PROJECTS)
const addableFolders = computed(() =>
  sessions.folders.filter((f) => !draft.value?.folders.includes(f.path))
)

function addProject(path: string): void {
  if (!draft.value || !path || atProjectLimit.value || draft.value.folders.includes(path)) return
  draft.value.folders = [...draft.value.folders, path]
  draft.value.chosen = [...(draft.value.chosen ?? []), path]
}

/** The projects of a bot's routine that lead elsewhere now, until they are picked again. */
const movedProjects = computed(() =>
  Object.entries(editing.value?.moved ?? {})
    .filter(([path]) => draft.value?.folders.includes(path) && !draft.value.chosen?.includes(path))
    .map(([path, real]) => ({ path, real }))
)

/** The projects that main found to be links, and where they lead: nothing is saved until the operator says yes. */
const linked = ref<Record<string, string>>({})
const linkedProjects = computed(() =>
  Object.entries(linked.value).map(([name, path]) => ({ name, path }))
)
const linkedStrip = ref<HTMLElement>()
watch(linkedStrip, (strip) => strip?.scrollIntoView?.({ block: 'nearest' }))
watch(
  () => draft.value?.folders,
  () => (linked.value = {})
)

function removeProject(path: string): void {
  if (!draft.value) return
  draft.value.folders = draft.value.folders.filter((f) => f !== path)
}

async function onChooseFolder(): Promise<void> {
  const path = await pickProject()
  if (path) addProject(path)
}

// ── Choices ──────────────────────────────────────────────────────────────
const modeOptions = computed(() => [
  { value: 'observe', label: t('automations.form.readOnly') },
  { value: 'act', label: t('automations.form.act'), danger: true }
])

const EFFORT_KEY: Record<Effort, string> = {
  low: 'automations.form.effortLow',
  medium: 'automations.form.effortMedium',
  high: 'automations.form.effortHigh',
  xhigh: 'automations.form.effortXhigh',
  max: 'automations.form.effortMax'
}
/** Fixed when the dialog opens, so choosing Low does not drop the stored `xhigh` from the list. */
const storedEffort = computed<Effort>(() => editing.value?.effort ?? 'low')
const effortChoices = computed(() =>
  effortOptions(storedEffort.value).map((e) => ({ value: e, label: t(EFFORT_KEY[e]) }))
)

const NOTIFY_KEY: Record<NotifyOn, string> = {
  silent: 'automations.form.tellNever',
  failure: 'automations.form.tellFailure',
  found: 'automations.form.tellFound',
  every: 'automations.form.tellEvery'
}
const notifyChoices = computed(() =>
  (Object.keys(NOTIFY_KEY) as NotifyOn[]).map((n) => ({ value: n, label: t(NOTIFY_KEY[n]) }))
)
const subjectChoices = computed(() =>
  SUBJECTS.map((s) => ({ value: s, label: t(`automations.subject.${s}`) }))
)
const missedChoices = computed(() => [
  { value: 'run-once', label: t('automations.form.missedRun') },
  { value: 'skip', label: t('automations.form.missedSkip') }
])

const timeLimitMinutes = computed(() => Math.ceil((draft.value?.timeoutSeconds ?? 0) / 60))
function onTimeLimit(e: Event): void {
  const raw = Number((e.target as HTMLInputElement).value)
  if (!draft.value || !Number.isFinite(raw) || raw < 1) return
  draft.value.timeoutSeconds = Math.round(raw) * 60
}

// v-model adapters for SegmentedControl, whose value type is wider than each field's.
function choice<K extends 'mode' | 'subject' | 'effort' | 'notifyOn' | 'ifMissed'>(
  key: K
): WritableComputedRef<string | undefined> {
  return computed<string | undefined>({
    get: () => draft.value?.[key],
    set: (v) => {
      if (draft.value && v !== undefined) (draft.value[key] as unknown) = v
    }
  })
}
const modeModel = choice('mode')
const subjectModel = choice('subject')
const effortModel = choice('effort')
const notifyModel = choice('notifyOn')
const missedModel = choice('ifMissed')

// ── Footer ───────────────────────────────────────────────────────────────
/** The estimate counts clock runs only, so it is left out once an event can start it. */
const estimate = computed(() => {
  const n = draft.value ? runsPerWeek(draft.value) : 0
  return t('automations.form.estimate', { n }, n)
})

const saveButton = ref<InstanceType<typeof Button>>()
/** The button goes away with the press, and Save is disabled until the answer: then the focus is there. */
async function onYes(): Promise<void> {
  await onSave(linked.value)
  await nextTick()
  ;(saveButton.value?.$el as HTMLElement | undefined)?.focus()
}

/** `links` is where the form said that the projects lead, once the operator said yes. */
async function onSave(links?: Record<string, string>): Promise<void> {
  if (!draft.value || saving.value || store.readOnly) return
  attempted.value = true
  if (wrong(draft.value).length > 0) return
  if (props.routine) {
    emit('routine', draft.value)
    return
  }
  saving.value = true
  saveError.value = null
  linked.value = {}
  try {
    const asks = await store.save({ ...draftToSave(draft.value), ...(links ? { links } : {}) })
    if (asks) linked.value = asks
    else close()
  } catch (err) {
    saveError.value = err instanceof Error ? err.message : String(err)
  } finally {
    saving.value = false
  }
}

async function onConfirmDelete(): Promise<void> {
  const target = deleteTarget.value
  if (!target || deleting.value) return
  deleting.value = true
  try {
    await store.remove(target.id)
    store.closeDialog()
  } finally {
    deleting.value = false
  }
}

// Every dialog that opens starts from a fresh draft (declared last: the immediate run reads the
// helpers above).
watch(
  asked,
  (d) => {
    attempted.value = false
    saving.value = false
    saveError.value = null
    pickerOpen.value = false
    showMore.value = false
    dayRefused.value = false
    deleting.value = false
    remembered.clear()
    openRow.value = null
    const routine = props.routine
    if (routine) {
      // A copy: Cancel leaves the form's own. A bot's routine is personal unless the operator says otherwise.
      draft.value = routine.draft
        ? (JSON.parse(JSON.stringify(routine.draft)) as AutomationDraft)
        : { ...draftFrom(null, routine.folder), subject: 'personal' }
    } else if (d?.kind === 'new') draft.value = draftFrom(null, d.folder)
    else if (d?.kind === 'edit') draft.value = editing.value ? draftFrom(editing.value) : null
    else draft.value = null
    syncHours()
  },
  { immediate: true }
)

const INPUT =
  'h-8 rounded-[5px] border bg-bg px-2.5 text-[12.5px] text-text outline-none focus-visible:border-accent-line'
const inputBorder = (bad: boolean): string => (bad ? 'border-red-line' : 'border-border-2')
const LABEL = 'pt-1.5 text-[12.5px] leading-5 text-text-2'
const HINT = 'mt-1.5 text-[11px] leading-4 text-text-3'
const REFUSAL = 'mt-1.5 text-[11px] leading-4 text-red'
const ICON_BUTTON =
  'flex size-[22px] flex-none items-center justify-center rounded text-text-3 transition-colors duration-(--dur-fast) ease-(--ease) hover:bg-surface-2 hover:text-text disabled:opacity-40'
const SMALL_BUTTON =
  'inline-flex h-[22px] items-center gap-1 rounded border border-border-2 px-2 text-[11px] text-text-2 transition-colors duration-(--dur-fast) ease-(--ease) hover:bg-surface-2 disabled:opacity-40'
</script>

<template>
  <Dialog
    :open="formOpen && draft !== null"
    data-dsqa-part="dialog"
    size="lg"
    :title="title"
    initial-focus="#automation-name"
    @close="close()"
  >
    <div v-if="draft" class="flex flex-col gap-4" data-dsqa-part="dialog-fields">
      <!-- Name -->
      <div
        data-dsqa-part="field"
        class="grid grid-cols-[92px_minmax(0,1fr)] gap-3"
        data-field="name"
      >
        <label for="automation-name" :class="LABEL">{{ t('automations.form.name') }}</label>
        <div>
          <input
            id="automation-name"
            v-model="draft.name"
            data-dsqa-part="input"
            type="text"
            class="w-full"
            :class="[INPUT, inputBorder(refused('name'))]"
            :aria-invalid="refused('name') ? 'true' : undefined"
          />
          <p v-if="refused('name')" data-refusal="name" :class="REFUSAL">
            {{ t('automations.form.needName') }}
          </p>
        </div>
      </div>

      <!-- When -->
      <div
        data-dsqa-part="field"
        class="grid grid-cols-[92px_minmax(0,1fr)] gap-3"
        data-field="trigger"
      >
        <span :class="LABEL">{{ t('automations.form.when') }}</span>
        <div class="flex min-w-0 flex-col gap-1.5">
          <template v-for="row in triggerRows" :key="row.index">
            <div
              data-test="trigger-row"
              data-dsqa-part="trigger-row"
              class="flex min-h-8 items-center gap-2 rounded-[5px] border bg-bg px-2.5"
              :class="
                pathBad(row.tr) || (refused('github') && readsGithub(row.tr))
                  ? 'border-red-line'
                  : 'border-border-2'
              "
            >
              <Zap
                :size="14"
                :stroke-width="1.7"
                class="flex-none text-text-3"
                aria-hidden="true"
              />
              <span class="min-w-0 flex-1 truncate text-[12.5px] text-text">{{
                describeTrigger(row.tr, translate)
              }}</span>
              <button
                v-if="triggerHasDetail(row.tr)"
                type="button"
                data-test="trigger-edit"
                :class="ICON_BUTTON"
                :title="t('automations.form.editTrigger')"
                :aria-label="t('automations.form.editTrigger')"
                :aria-expanded="openRow === row.index"
                @click="editRow(row.index)"
              >
                <Pencil :size="13" :stroke-width="1.7" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-test="trigger-remove"
                :class="ICON_BUTTON"
                :title="t('automations.form.removeTrigger')"
                :aria-label="t('automations.form.removeTrigger')"
                @click="removeRow(row.index)"
              >
                <X :size="13" :stroke-width="1.7" aria-hidden="true" />
              </button>
            </div>

            <!-- The open row's small form -->
            <div
              v-if="openRow === row.index && openTrigger"
              data-dsqa-part="when-editor"
              class="flex flex-col gap-3 rounded-[5px] border border-border bg-surface-2 p-3"
            >
              <div
                data-dsqa-part="when-kind"
                class="seg flex flex-wrap gap-1"
                role="group"
                :aria-label="t('automations.form.when')"
              >
                <button
                  v-for="kind in ['interval', 'times'] as const"
                  :key="kind"
                  type="button"
                  :aria-pressed="openTrigger.kind === kind"
                  class="h-7 rounded-[5px] border px-2.5 text-[12px] transition-colors duration-(--dur-fast) ease-(--ease)"
                  :class="
                    openTrigger.kind === kind
                      ? 'border-accent-line bg-accent-soft text-accent'
                      : 'border-border bg-surface text-text-3 hover:bg-surface-2'
                  "
                  @click="setKind(kind)"
                >
                  {{ t(`automations.trigger.${kind}`) }}
                </button>
              </div>

              <div
                v-if="openTrigger.kind === 'interval'"
                class="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-x-3"
              >
                <label :for="`automation-every-${row.index}`" class="text-[12px] text-text-2">{{
                  t('scheduler.settings.every')
                }}</label>
                <div class="flex items-center gap-2" data-dsqa-part="minutes-field">
                  <input
                    :id="`automation-every-${row.index}`"
                    type="number"
                    min="1"
                    class="w-16 font-mono tabular-nums"
                    :class="[INPUT, inputBorder(false)]"
                    :value="openTrigger.everyMinutes"
                    @change="onMinutes"
                  />
                  <span class="text-[12px] text-text-3">{{
                    t('scheduler.settings.everyUnit')
                  }}</span>
                </div>
              </div>

              <div class="grid grid-cols-[64px_minmax(0,1fr)] gap-x-3">
                <span class="pt-1.5 text-[12px] text-text-2">{{
                  t('scheduler.settings.days')
                }}</span>
                <div>
                  <div
                    class="flex flex-wrap gap-1"
                    role="group"
                    :aria-label="t('scheduler.settings.days')"
                    data-dsqa-part="day-buttons"
                  >
                    <button
                      v-for="d in WEEK_ORDER"
                      :key="d"
                      type="button"
                      :aria-pressed="shownDays.includes(d)"
                      :aria-label="t(`scheduler.days.long.${d}`)"
                      :title="t(`scheduler.days.long.${d}`)"
                      class="h-7 min-w-[38px] rounded-[5px] border px-2 text-[11.5px] transition-colors duration-(--dur-fast) ease-(--ease)"
                      :class="
                        shownDays.includes(d)
                          ? 'border-accent-line bg-accent-soft text-accent'
                          : 'border-border bg-surface text-text-3 hover:bg-surface-2'
                      "
                      @click="onDay(d)"
                    >
                      {{ t(`scheduler.days.short.${d}`) }}
                    </button>
                  </div>
                  <p v-if="dayRefused" data-test="days-refused" :class="REFUSAL">
                    {{ t('scheduler.settings.daysEmpty') }}
                  </p>
                </div>
              </div>

              <div
                v-if="openTrigger.kind === 'times'"
                class="grid grid-cols-[64px_minmax(0,1fr)] gap-x-3"
              >
                <span class="pt-1.5 text-[12px] text-text-2">{{
                  t('scheduler.settings.times')
                }}</span>
                <div class="flex flex-col gap-1.5" data-dsqa-part="time-list">
                  <div
                    v-for="(time, i) in timeDrafts"
                    :key="i"
                    class="flex items-center gap-1.5"
                    data-dsqa-part="time-field"
                  >
                    <input
                      type="text"
                      maxlength="5"
                      inputmode="numeric"
                      class="w-16 font-mono tabular-nums"
                      :class="[INPUT, inputBorder(isBadTime(time))]"
                      :value="time"
                      :aria-label="t('scheduler.settings.timeLabel', { n: i + 1 })"
                      :aria-invalid="isBadTime(time) ? 'true' : undefined"
                      @change="onTime(i, $event)"
                    />
                    <button
                      type="button"
                      :class="ICON_BUTTON"
                      :disabled="!canRemoveTime(i)"
                      :title="t('scheduler.settings.removeTime', { time })"
                      :aria-label="t('scheduler.settings.removeTime', { time })"
                      @click="removeTime(i)"
                    >
                      <X :size="13" :stroke-width="1.7" aria-hidden="true" />
                    </button>
                  </div>
                  <p v-if="timeDrafts.some(isBadTime)" data-refusal="times" :class="REFUSAL">
                    {{ t('scheduler.settings.timeInvalid') }}
                  </p>
                  <div>
                    <button
                      type="button"
                      :class="SMALL_BUTTON"
                      :disabled="timeDrafts.length >= MAX_TIMES"
                      @click="addTime"
                    >
                      <Plus :size="11" :stroke-width="1.7" aria-hidden="true" />
                      {{ t('scheduler.settings.addTime') }}
                    </button>
                  </div>
                  <span :class="HINT">{{
                    timeDrafts.length >= MAX_TIMES
                      ? t('scheduler.settings.timesLimit')
                      : t('scheduler.settings.timesHint')
                  }}</span>
                </div>
              </div>
            </div>

            <!-- An event trigger's small form (P5 S-6) -->
            <div
              v-else-if="openRow === row.index && openAny && triggerHasDetail(openAny)"
              data-dsqa-part="when-editor"
              class="flex flex-col gap-2 rounded-[5px] border border-border bg-surface-2 p-3"
            >
              <div
                v-if="openAny.kind === 'file'"
                class="grid grid-cols-[64px_minmax(0,1fr)] gap-x-3"
              >
                <label
                  :for="`automation-path-${row.index}`"
                  class="pt-1.5 text-[12px] text-text-2"
                  >{{ t('automations.trigger.path') }}</label
                >
                <div class="min-w-0">
                  <input
                    :id="`automation-path-${row.index}`"
                    type="text"
                    data-test="file-path"
                    class="w-full font-mono"
                    :class="[INPUT, inputBorder(pathBad(openAny))]"
                    :value="openAny.path"
                    :aria-invalid="pathBad(openAny) ? 'true' : undefined"
                    placeholder="docs/plan.md"
                    @change="onFilePath"
                  />
                  <p v-if="pathBad(openAny)" data-refusal="path" :class="REFUSAL">
                    {{ t('automations.trigger.pathBad') }}
                  </p>
                  <p v-else :class="HINT">{{ t('automations.trigger.pathHint') }}</p>
                </div>
              </div>

              <div
                v-else-if="openAny.kind === 'card'"
                class="grid grid-cols-[64px_minmax(0,1fr)] gap-x-3"
              >
                <span class="pt-1.5 text-[12px] text-text-2">{{
                  t('automations.trigger.to')
                }}</span>
                <div
                  data-test="card-column"
                  class="flex flex-wrap gap-1"
                  role="group"
                  :aria-label="t('automations.trigger.to')"
                >
                  <button
                    v-for="col in [null, ...CARD_COLUMNS]"
                    :key="col ?? 'any'"
                    type="button"
                    :aria-pressed="(openAny.to ?? null) === col"
                    class="h-7 rounded-[5px] border px-2.5 text-[12px] transition-colors duration-(--dur-fast) ease-(--ease)"
                    :class="
                      (openAny.to ?? null) === col
                        ? 'border-accent-line bg-accent-soft text-accent'
                        : 'border-border bg-surface text-text-3 hover:bg-surface-2'
                    "
                    @click="onCardColumn(col)"
                  >
                    {{
                      col
                        ? t(`automations.trigger.column.${col}`)
                        : t('automations.trigger.anyColumn')
                    }}
                  </button>
                </div>
              </div>

              <div v-else-if="openAny.kind === 'pr'">
                <label class="flex h-[34px] items-center gap-2 text-[12.5px] text-text">
                  <input
                    type="checkbox"
                    data-test="trigger-mine"
                    class="size-3.5 accent-(--color-accent)"
                    :checked="openAny.mine === true"
                    @change="onMine"
                  />
                  {{ t('automations.trigger.mineLabel') }}
                </label>
                <p :class="HINT" class="mt-0">{{ t('automations.trigger.mineHint') }}</p>
              </div>
            </div>
          </template>

          <div class="relative">
            <button
              type="button"
              data-test="add-trigger"
              :class="SMALL_BUTTON"
              :disabled="!canAddTrigger"
              :aria-expanded="pickerOpen"
              @click="pickerOpen = !pickerOpen"
            >
              <Plus :size="11" :stroke-width="1.7" aria-hidden="true" />
              {{ t('automations.form.addTrigger') }}
            </button>
            <TriggerPicker
              v-if="pickerOpen"
              :github-blocked="githubBlocked"
              class="absolute top-full right-0 left-0 z-20 mt-1"
              @pick="addTrigger"
              @close="pickerOpen = false"
            />
          </div>
          <span :class="HINT">{{
            hasEventTrigger ? t('automations.form.whenHintEvents') : t('automations.form.whenHint')
          }}</span>
          <p v-if="refused('trigger')" data-refusal="trigger" :class="REFUSAL">
            {{ t('automations.form.needTrigger') }}
          </p>
          <p
            v-if="refused('path') && !triggerRows.some((r) => openRow === r.index && pathBad(r.tr))"
            data-refusal="path"
            :class="REFUSAL"
          >
            {{ t('automations.trigger.pathBad') }}
          </p>
          <p v-if="refused('github')" data-refusal="github" :class="REFUSAL">
            {{ t('automations.form.needGithub', { name: notGithubName }) }}
          </p>
        </div>
      </div>

      <!-- Only if -->
      <div data-dsqa-part="field" class="grid grid-cols-[92px_minmax(0,1fr)] gap-3">
        <span :class="LABEL">{{ t('automations.form.onlyIf') }}</span>
        <div>
          <div v-if="hours" class="flex flex-wrap items-center gap-2" data-test="hours">
            <span class="text-[12px] text-text-3">{{ t('scheduler.settings.hoursFrom') }}</span>
            <input
              type="text"
              maxlength="5"
              inputmode="numeric"
              class="w-16 font-mono tabular-nums"
              :class="[INPUT, inputBorder(normalizeTime(hoursDraft.from) === null)]"
              :value="hoursDraft.from"
              :aria-label="t('scheduler.settings.hoursFrom')"
              @change="onHours('from', $event)"
            />
            <span class="text-[12px] text-text-3">{{ t('scheduler.settings.hoursTo') }}</span>
            <input
              type="text"
              maxlength="5"
              inputmode="numeric"
              class="w-16 font-mono tabular-nums"
              :class="[INPUT, inputBorder(normalizeTime(hoursDraft.to) === null)]"
              :value="hoursDraft.to"
              :aria-label="t('scheduler.settings.hoursTo')"
              @change="onHours('to', $event)"
            />
            <button
              type="button"
              :class="ICON_BUTTON"
              :title="t('automations.form.removeTrigger')"
              :aria-label="t('automations.form.removeTrigger')"
              @click="setHours(false)"
            >
              <X :size="13" :stroke-width="1.7" aria-hidden="true" />
            </button>
          </div>
          <AutomationConditions
            v-model="draft.conditions"
            :class="hours ? 'mt-1.5' : ''"
            :triggers="draft.triggers"
            :folders="draft.folders"
            :has-hours="!!hours"
            @add-hours="setHours(true)"
          />
          <p v-if="hours && hoursProblem === 'same'" data-refusal="hours" :class="REFUSAL">
            {{ t('scheduler.settings.hoursSame') }}
          </p>
          <p v-else-if="hours && hoursProblem === 'invalid'" data-refusal="hours" :class="REFUSAL">
            {{ t('scheduler.settings.timeInvalid') }}
          </p>
          <p v-else-if="crossesMidnight" :class="HINT">
            {{ t('scheduler.settings.hoursMidnight') }}
          </p>
          <p
            v-for="name in refused('condition') ? unofferedNames : []"
            :key="`unoffered-${name}`"
            data-refusal="condition"
            :class="REFUSAL"
          >
            {{ t('automations.cond.notOffered', { name }) }}
          </p>
          <p
            v-for="name in refused('conditionDetail') ? detailMissingNames : []"
            :key="`detail-${name}`"
            data-refusal="conditionDetail"
            :class="REFUSAL"
          >
            {{ t('automations.form.needConditionDetail', { name }) }}
          </p>
          <p v-if="refused('people')" data-refusal="people" :class="REFUSAL">
            {{ t('automations.form.needPeople') }}
          </p>
          <p v-if="refused('peopleEmpty')" data-refusal="peopleEmpty" :class="REFUSAL">
            {{ t('automations.form.needPeopleList') }}
          </p>
        </div>
      </div>

      <!-- Do -->
      <div
        data-dsqa-part="field"
        class="grid grid-cols-[92px_minmax(0,1fr)] gap-3"
        data-field="prompt"
      >
        <span :class="LABEL">{{ t('automations.form.do') }}</span>
        <div class="min-w-0" :class="refused('prompt') ? 'is-refused' : ''">
          <SchedulerPromptField v-if="!draft.otherDo" v-model="draft.prompt" :skills="skills" />
          <span :class="HINT">{{ t('automations.form.promptHint') }}</span>
          <p v-if="refused('prompt')" data-refusal="prompt" :class="REFUSAL">
            {{ t('automations.form.needPrompt') }}
          </p>
        </div>
      </div>

      <!-- In -->
      <div
        v-if="!routine"
        data-dsqa-part="field"
        class="grid grid-cols-[92px_minmax(0,1fr)] gap-3"
        data-field="project"
      >
        <span :class="LABEL">{{ t('automations.form.in') }}</span>
        <div class="flex min-w-0 flex-col gap-1.5">
          <div v-if="draft.folders.length > 0" class="flex flex-wrap gap-1.5">
            <span
              v-for="path in draft.folders"
              :key="path"
              data-test="project-chip"
              :title="path"
              class="inline-flex h-[26px] items-center gap-1 rounded-[5px] border border-border-2 bg-surface pr-1 pl-2 text-[11.5px] text-text"
            >
              {{ folderAlias(path) }}
              <button
                v-if="!placeFixed"
                type="button"
                class="flex size-4 items-center justify-center rounded text-text-3 hover:bg-surface-2 hover:text-text"
                :title="t('automations.form.removeProject', { name: folderAlias(path) })"
                :aria-label="t('automations.form.removeProject', { name: folderAlias(path) })"
                @click="removeProject(path)"
              >
                <X :size="11" :stroke-width="1.7" aria-hidden="true" />
              </button>
            </span>
          </div>
          <div
            v-if="linkedProjects.length > 0"
            ref="linkedStrip"
            data-test="linked-ask"
            role="alert"
            class="flex items-start gap-2 rounded-[5px] border border-warning-line bg-warning-soft px-2.5 py-[9px] text-[11.5px] leading-[17px] text-text-2"
          >
            <TriangleAlert
              :size="13"
              :stroke-width="1.7"
              class="mt-0.5 flex-none text-warning"
              aria-hidden="true"
            />
            <div class="flex min-w-0 flex-col items-start gap-1.5 break-words">
              <span v-for="l in linkedProjects" :key="l.path" class="max-w-full">{{
                t('automations.form.linkedAsk', { name: folderAlias(l.name), path: l.path })
              }}</span>
              <Button
                variant="soft"
                size="xs"
                data-test="linked-yes"
                :disabled="saving"
                @click="onYes"
              >
                {{ t('automations.bot.linkedYes') }}
              </Button>
            </div>
          </div>
          <p
            v-for="m in movedProjects"
            :key="m.path"
            data-test="moved-project"
            :class="[REFUSAL, 'break-words']"
          >
            {{ t('automations.form.movedProject', m) }}
          </p>
          <template v-if="placeFixed" />
          <p v-else-if="atProjectLimit" :class="HINT">
            {{ t('scheduler.settings.projectsLimit') }}
          </p>
          <FolderCombobox
            v-else
            model-value=""
            :folders="addableFolders"
            :placeholder="t('automations.form.addProject')"
            :search-placeholder="t('scheduler.folderCombobox.searchPlaceholder')"
            :no-match-label="t('scheduler.folderCombobox.noMatch')"
            :choose-another-label="t('scheduler.folderCombobox.chooseAnother')"
            @update:model-value="addProject"
            @choose-folder="onChooseFolder"
          />
          <p v-if="refused('project')" data-refusal="project" :class="REFUSAL">
            {{ t('automations.form.needProject') }}
          </p>
        </div>
      </div>

      <!-- Allowed to -->
      <div data-dsqa-part="field" class="grid grid-cols-[92px_minmax(0,1fr)] gap-3">
        <span :class="LABEL">{{ t('automations.form.allowed') }}</span>
        <div class="flex flex-col gap-2">
          <SegmentedControl
            v-model="modeModel"
            data-dsqa-part="choices"
            :options="modeOptions"
            :aria-label="t('automations.form.allowed')"
          />
          <div
            v-if="draft.mode === 'act'"
            data-test="act-note"
            data-dsqa-part="red-note"
            class="flex items-start gap-2 rounded-[5px] border border-red-line bg-red-soft px-2.5 py-[9px] text-[11.5px] leading-[17px] text-text-2"
          >
            <TriangleAlert
              :size="13"
              :stroke-width="1.7"
              class="mt-0.5 flex-none text-red"
              aria-hidden="true"
            />
            <span
              ><b class="font-semibold text-text">{{ t('automations.form.actWarnLead') }}</b>
              {{ t('automations.form.actWarn') }}
              <template v-if="othersCanStart">{{
                t('automations.form.actNeedsPeople')
              }}</template></span
            >
          </div>
        </div>
      </div>

      <!-- More -->
      <button
        type="button"
        data-test="more"
        class="flex h-6 items-center gap-1.5 self-start text-[12px] text-text-3 transition-colors duration-(--dur-fast) ease-(--ease) hover:text-text"
        :aria-expanded="showMore"
        @click="showMore = !showMore"
      >
        <component
          :is="showMore ? ChevronDown : ChevronRight"
          :size="13"
          :stroke-width="1.7"
          aria-hidden="true"
        />
        {{ t('automations.form.more') }}
      </button>

      <template v-if="showMore">
        <div data-dsqa-part="field" class="grid grid-cols-[92px_minmax(0,1fr)] gap-3">
          <span :class="LABEL">{{ t('automations.form.subject') }}</span>
          <div>
            <SegmentedControl
              v-model="subjectModel"
              :options="subjectChoices"
              :aria-label="t('automations.form.subject')"
            />
            <span :class="HINT">{{ t('automations.form.subjectHint') }}</span>
          </div>
        </div>
        <div data-dsqa-part="field" class="grid grid-cols-[92px_minmax(0,1fr)] gap-3">
          <label for="automation-model" :class="LABEL">{{ t('automations.form.model') }}</label>
          <input
            id="automation-model"
            v-model="draft.model"
            type="text"
            class="w-48 font-mono"
            :class="[INPUT, inputBorder(false)]"
          />
        </div>
        <div data-dsqa-part="field" class="grid grid-cols-[92px_minmax(0,1fr)] gap-3">
          <span :class="LABEL">{{ t('automations.form.effort') }}</span>
          <SegmentedControl
            v-model="effortModel"
            :options="effortChoices"
            :aria-label="t('automations.form.effort')"
          />
        </div>
        <div data-dsqa-part="field" class="grid grid-cols-[92px_minmax(0,1fr)] gap-3">
          <label for="automation-time-limit" :class="LABEL">{{
            t('automations.form.timeLimit')
          }}</label>
          <div class="flex items-center gap-2">
            <input
              id="automation-time-limit"
              type="number"
              min="1"
              class="w-16 font-mono tabular-nums"
              :class="[INPUT, inputBorder(false)]"
              :value="timeLimitMinutes"
              @change="onTimeLimit"
            />
            <span class="text-[12px] text-text-3">{{ t('automations.form.minutesRun') }}</span>
          </div>
        </div>
        <div data-dsqa-part="field" class="grid grid-cols-[92px_minmax(0,1fr)] gap-3">
          <span :class="LABEL">{{ t('automations.form.ifMissed') }}</span>
          <SegmentedControl
            v-model="missedModel"
            :options="missedChoices"
            :aria-label="t('automations.form.ifMissed')"
          />
        </div>
        <div data-dsqa-part="field" class="grid grid-cols-[92px_minmax(0,1fr)] gap-3">
          <span :class="LABEL">{{ t('automations.form.tells') }}</span>
          <SegmentedControl
            v-model="notifyModel"
            :options="notifyChoices"
            :aria-label="t('automations.form.tells')"
          />
        </div>
        <div data-dsqa-part="field" class="grid grid-cols-[92px_minmax(0,1fr)] gap-3">
          <span :class="LABEL">{{ t('automations.form.extras') }}</span>
          <div class="flex flex-col">
            <label class="flex h-[34px] items-center gap-2 text-[12.5px] text-text-2">
              <input
                v-model="draft.carryLastResult"
                type="checkbox"
                class="size-3.5 accent-(--color-accent)"
              />
              {{ t('automations.form.carry') }}
            </label>
            <label
              v-if="draft.mode === 'observe'"
              class="flex h-[34px] items-center gap-2 text-[12.5px] text-text-2"
            >
              <input
                v-model="draft.allowNetwork"
                type="checkbox"
                class="size-3.5 accent-(--color-accent)"
              />
              {{ t('automations.form.network') }}
            </label>
          </div>
        </div>
      </template>

      <p
        v-if="saveError"
        class="rounded-[5px] border border-red-line bg-red-soft px-2.5 py-2 text-[11.5px] text-text-2"
      >
        {{ saveError }}
      </p>
    </div>

    <template #meta>
      <span
        v-if="!hasEventTrigger"
        data-test="estimate"
        class="text-[11px] leading-4 text-text-3"
        >{{ estimate }}</span
      >
    </template>
    <template #footer>
      <Button variant="ghost" size="sm" data-test="cancel" @click="close()">
        {{ t('automations.form.cancel') }}
      </Button>
      <span :title="store.readOnly ? t('automations.readOnly') : undefined" class="inline-flex">
        <Button
          ref="saveButton"
          variant="primary"
          size="sm"
          data-test="save"
          :disabled="saving || store.readOnly !== null"
          @click="onSave()"
        >
          {{
            editing || routine?.draft ? t('automations.form.save') : t('automations.form.create')
          }}
        </Button>
      </span>
    </template>
  </Dialog>

  <Dialog
    :open="deleteTarget !== null"
    data-dsqa-part="dialog"
    size="md"
    :title="deleteTarget ? t('automations.delete.title', { name: deleteTarget.name }) : ''"
    describedby="automation-delete-body"
    initial-focus='[data-test="delete-cancel"]'
    @close="store.closeDialog()"
  >
    <p
      id="automation-delete-body"
      data-test="delete-body"
      class="text-[12.5px] leading-[18px] text-text-2"
    >
      {{ t('automations.delete.body') }}
    </p>
    <template #footer>
      <Button variant="ghost" size="sm" data-test="delete-cancel" @click="store.closeDialog()">
        {{ t('automations.delete.cancel') }}
      </Button>
      <Button
        variant="danger"
        size="sm"
        data-test="delete-confirm"
        :disabled="deleting || store.readOnly !== null"
        @click="onConfirmDelete"
      >
        {{ t('automations.delete.confirm') }}
      </Button>
    </template>
  </Dialog>

  <Dialog
    :open="unmigratedCount !== null"
    data-dsqa-part="dialog"
    size="md"
    :title="
      unmigratedCount !== null
        ? t('automations.unmigrated.title', { n: unmigratedCount }, unmigratedCount)
        : ''
    "
    describedby="automation-unmigrated-body"
    initial-focus='[data-test="unmigrated-cancel"]'
    @close="store.closeDialog()"
  >
    <p id="automation-unmigrated-body" class="text-[12.5px] leading-[18px] text-text-2">
      {{ t('automations.unmigrated.body', { n: unmigratedCount ?? 0 }, unmigratedCount ?? 0) }}
    </p>
    <template #footer>
      <Button variant="ghost" size="sm" data-test="unmigrated-cancel" @click="store.closeDialog()">
        {{ t('automations.delete.cancel') }}
      </Button>
      <Button
        variant="danger"
        size="sm"
        data-test="unmigrated-confirm"
        :disabled="removingOld || store.readOnly !== null"
        @click="onConfirmRemoveOld"
      >
        {{ t('automations.needs.remove') }}
      </Button>
    </template>
  </Dialog>
</template>
