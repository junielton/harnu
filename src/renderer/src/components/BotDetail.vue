<script setup lang="ts">
/**
 * A bot's own screen (design.md §6 "Bot detail", PRD §7.13): Today, Suggested changes, Routines and Memory. Its
 * header (back, Edit, Talk) and the caption at the bottom belong to `AutomationsView.vue`.
 *
 * A suggestion is text a bot wrote, and a bot can be fooled. What it would change is worked out here from the
 * change itself (`lib/bot-changes.ts`) and shown whole, with nothing hidden, before Accept can apply it; the
 * bot's own title and reason are only its words.
 */
import { computed, h, nextTick, onMounted, ref, watch, type FunctionalComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  Brain,
  Check,
  CircleSlash,
  Clock,
  FileText,
  Folder as FolderIcon,
  NotebookPen,
  Plus,
  TriangleAlert,
  UserRound
} from '@lucide/vue'
import type { BotRow } from '../../../preload'
import type { AutomationDraft } from '../lib/automation-form'
import { clockTime, describeAutomation, sinceAgo, type Translate } from '../lib/automations-view'
import {
  changeOf,
  comesIn,
  firstTime,
  drawPair,
  visibleParts,
  visibleText,
  type TextPart
} from '../lib/bot-changes'
import { useChangeReview } from '../lib/change-review'
import {
  blockedText,
  causeOf,
  heldOf,
  type Held,
  waitsHeld,
  placeOf,
  routineToSave,
  usefulAge
} from '../lib/bots-view'
import { folderHue, folderInitial } from '../lib/folder-hue'
import { useAutomationsStore } from '../stores/automations'
import { useBotsStore } from '../stores/bots'
import { useHelpersStore } from '../stores/helpers'
import { useSessionsStore } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import AutomationDialog from './AutomationDialog.vue'
import { SUBJECT_ICON } from './AutomationRow.vue'
import MarkdownRenderer from './MarkdownRenderer.vue'
import Button from './ui/Button.vue'
import ToggleSwitch from './ui/ToggleSwitch.vue'

type Proposal = BotRow['proposals'][number]
type Today = BotRow['today'][number]

const props = defineProps<{
  row: BotRow
  /** A project's name. */
  nameOf: (folder: string) => string
  /** A routine's name. */
  routineName: (automationId: string) => string
  now: number
}>()
/** The dialog for a new routine is open. */
const adding = defineModel<boolean>('adding', { required: true })

const { t, te } = useI18n()
const translate = t as Translate
const bots = useBotsStore()
const automations = useAutomationsStore()
const helpers = useHelpersStore()
const sessions = useSessionsStore()
const ui = useUiStore()

const locked = computed(() => automations.readOnly !== null)
const lockedWhy = computed(() => (locked.value ? t('automations.readOnly') : undefined))

// ── bot.md ───────────────────────────────────────────────────────────────────────────────────────
/** The text of `bot.md`; undefined while it is not read, or cannot be. */
const who = ref<string>()
let reading: Promise<void> = Promise.resolve()
let reads = 0
async function readWho(): Promise<void> {
  const read = ++reads
  try {
    const got = await bots.get(props.row.bot.id)
    if (read === reads) who.value = 'ok' in got ? undefined : got.who
  } catch (err) {
    if (read === reads) who.value = undefined
    console.warn('[bots] bot.md could not be read', err)
  }
}
// Every time the row is read again: what a suggestion is held against must be as new as the suggestion.
watch(
  () => props.row,
  () => (reading = readWho()),
  { immediate: true }
)
const firstLine = computed(
  () =>
    who.value
      ?.split('\n')
      .map((l) => l.replace(/^#+\s+/, '').trim())
      .find(Boolean) ?? ''
)
const place = computed(() =>
  t('automations.bot.livesInPlace', { place: placeOf(props.row, props.nameOf) })
)
const blocked = computed(() => blockedText(props.row, translate))

// ── Today ────────────────────────────────────────────────────────────────────────────────────────
const LOOK = {
  done: { icon: Check, colour: 'text-green' },
  failed: { icon: TriangleAlert, colour: 'text-red' },
  missed: { icon: CircleSlash, colour: 'text-red' },
  running: { icon: undefined, colour: '' },
  next: { icon: Clock, colour: 'text-text-3' },
  later: { icon: Clock, colour: 'text-text-3' }
} as const

const keyOf = (r: Today): string => `${r.automationId} ${r.at}`
const stateOf = (r: Today): keyof typeof LOOK => (r.failed ? 'failed' : r.state)
const both = (first: string, second: string): string =>
  t('automations.rule.row', { when: first, where: second })

function lineOf(r: Today): string {
  switch (stateOf(r)) {
    case 'done':
      return r.line ?? t('automations.bots.done')
    case 'failed':
      return r.line ? both(t('automations.bots.failed'), r.line) : t('automations.bots.failed')
    case 'missed':
      return t('automations.bot.missed')
    case 'running':
      return t('automations.state.running')
    default: {
      // A blocked bot runs nothing: no time is promised.
      if (props.row.blocked) return t('automations.bots.later')
      const routine = automations.items.find((a) => a.id === r.automationId)
      const waits = r.at <= props.now && routine && waitsHeld(routine, translate)
      if (waits) return waits.text
      const when = comesIn(r.at, props.now, translate)
      return r.state === 'next' && routine && firstTime(routine, props.now)
        ? t('automations.bot.firstTime', { when })
        : when
    }
  }
}
/** The row whose whole result is open. */
const readKey = ref<string | null>(null)
const age = computed(() => usefulAge(props.row, props.now, translate))

// ── Suggested changes ────────────────────────────────────────────────────────────────────────────
/**
 * Text a bot wrote, with every character that hides drawn as its code, and words that run from right to left kept
 * apart from the rest. Text nodes only, never HTML.
 */
const BotText: FunctionalComponent<{ value: string | TextPart[] }> = ({ value }) =>
  (typeof value === 'string' ? visibleParts(value) : value).map((p) => {
    if (p.alone) return h('bdi', { dir: p.alone }, p.text)
    if (!p.hidden && !p.alike) return p.text
    const title = p.hidden
      ? t('automations.bot.hidden', { code: p.text })
      : t('automations.bot.lookAlike', { code: p.text })
    return h('span', { class: 'hidden-char', 'data-hidden': '', title }, p.text)
  })
BotText.props = ['value']

/** A change with more parts than this says how many are left. */
const FEW = 5

const openId = ref<string | null>(null)
/** Those main gave back without applying them. */
const notApplied = ref<ReadonlySet<string>>(new Set())
const busy = ref(false)
const title = ref<HTMLElement>()
const list = ref<HTMLElement>()
const card = ref<HTMLElement>()

const shownOf = (p: Proposal): ReturnType<typeof changeOf> =>
  changeOf(p.change, who.value, automations.items, translate)
const open = computed(() => props.row.proposals.find((p) => p.id === openId.value))
const shown = computed(() => (open.value ? shownOf(open.value) : undefined))
/** What is changed, and which field of it, as Harnu found it: never the bot's own words. */
const target = computed(() => {
  if (shown.value?.routine === undefined) return t('automations.bot.changeRules')
  const routine = shown.value.routine || t('automations.bot.routines')
  return [t('automations.bot.changeRoutine', { routine }), ...(shown.value.fields ?? [])].join(
    ' · '
  )
})
const unfit = (p: Proposal): boolean => p.state === 'unfit' || shownOf(p).fits === false
const noteOf = (p: Proposal): string =>
  unfit(p)
    ? t('automations.bot.unfit')
    : p.state === 'moved' || notApplied.value.has(p.id)
      ? t('automations.bot.moved', { bot: props.row.bot.name })
      : ''
/** What stands on the screen now, to see whether it is still the same later. */
const face = computed(() =>
  open.value && shown.value ? JSON.stringify([open.value.targetHash, shown.value]) : undefined
)

/** The open change as it is drawn: each value in parts, numbered over the whole change. */
const pairs = computed(() => {
  let n = 0
  return (shown.value?.pairs ?? []).map((pair) => {
    const drawn = drawPair(pair)
    const numbered = (parts: typeof drawn.before): { n: number; texts: (typeof parts)[number] }[] =>
      parts.map((texts) => ({ n: n++, texts }))
    return {
      label: pair.label,
      sides: [
        { word: t('automations.bot.before'), parts: numbered(drawn.before) },
        { word: t('automations.bot.after'), parts: numbered(drawn.after) }
      ]
    }
  })
})
/** What is changed is a part too, and so is the name of each field. */
const count = computed(() =>
  pairs.value.reduce(
    (n, p) => n + (p.label ? 1 : 0) + p.sides.reduce((m, s) => m + s.parts.length, 0),
    1
  )
)
const review = useChangeReview(list, face, count)
const { left, tooSmall } = review
const progress = computed(() => {
  if (tooSmall.value) return t('automations.bot.tooSmall')
  if (count.value <= FEW) return ''
  return left.value > 0
    ? t('automations.bot.left', { left: left.value, n: count.value })
    : t('automations.bot.allShown', { n: count.value })
})

const toggle = (p: Proposal): void => {
  openId.value = openId.value === p.id ? null : p.id
}

async function accept(p: Proposal, e: MouseEvent): Promise<void> {
  if (!review.isNewPress(e) || busy.value) return
  if (openId.value !== p.id) {
    openId.value = p.id
    return
  }
  if (left.value > 0) return review.showNext()
  // Only what is on the screen is accepted: `bot.md` may be being read again right now.
  const before = face.value
  await reading
  await nextTick()
  if (face.value !== before || openId.value !== p.id || left.value > 0) return
  await answer(p, 'accept')
}

async function refuse(p: Proposal, e: MouseEvent): Promise<void> {
  if (review.isNewPress(e)) await answer(p, 'refuse')
}

async function answer(p: Proposal, what: 'accept' | 'refuse'): Promise<void> {
  if (busy.value) return
  busy.value = true
  const at = props.row.proposals.findIndex((x) => x.id === p.id)
  try {
    const got = await bots.answer(p, what)
    if (got && ['open', 'moved', 'unfit'].includes(got.state)) {
      notApplied.value = new Set([...notApplied.value, p.id])
      openId.value = p.id
    }
  } finally {
    busy.value = false
  }
  await nextTick()
  review.changed()
  const still = props.row.proposals.findIndex((x) => x.id === p.id)
  // Its button can be gone: one that no longer fits has no Accept.
  if (still >= 0 && list.value?.contains(document.activeElement)) return
  focusRow(still >= 0 ? still : at)
}

/** Focus the suggestion at `at`, else the last one; the bot's name when none is left. */
function focusRow(at: number): void {
  const rows = list.value?.querySelectorAll<HTMLElement>('[data-row-main]') ?? []
  ;(rows[Math.min(at, rows.length - 1)] ?? title.value)?.focus()
}

// Review in Needs you: the screen opens at the suggestions, which can come a moment after it.
watch(
  () => bots.reviewing === props.row.bot.id && props.row.proposals.length > 0,
  (go) => {
    if (!go) return
    bots.reviewing = null
    card.value?.scrollIntoView({ block: 'start' })
    focusRow(0)
  },
  { flush: 'post' }
)
onMounted(() => {
  if (bots.reviewing !== props.row.bot.id || props.row.proposals.length === 0) return
  bots.reviewing = null
  card.value?.scrollIntoView({ block: 'start' })
  focusRow(0)
})

// ── Routines ─────────────────────────────────────────────────────────────────────────────────────
const routines = computed(() => automations.items.filter((a) => a.ownerBot === props.row.bot.id))
/** Why a routine did not start. The strip says it already for a bot that is blocked itself. */
const held = (a: (typeof routines.value)[number]): Held | undefined =>
  blocked.value ? undefined : heldOf(a, translate)
const routineAsk = computed(() => ({
  ...(props.row.bot.home === 'repo' ? { folder: props.row.bot.folder } : {}),
  place: placeOf(props.row, props.nameOf)
}))
const addButton = ref<InstanceType<typeof Button>>()

async function closeAdd(): Promise<void> {
  adding.value = false
  await nextTick()
  ;(addButton.value?.$el as HTMLElement | undefined)?.focus()
}

/** A new routine is saved with its bot, whose instructions stay as they are. */
async function addRoutine(draft: AutomationDraft): Promise<void> {
  if (busy.value) return
  busy.value = true
  const { id, name, home, folder, connectors } = props.row.bot
  try {
    const refused = await bots.save({
      id,
      name,
      home,
      ...(home === 'repo' ? { folder } : {}),
      connectors: [...connectors],
      newRoutines: [routineToSave(draft)]
    })
    if (!refused) return await closeAdd()
    const key = `automations.bot.${refused.error}`
    notSaved(te(key, 'en') ? t(key, { bot: name, path: props.row.path }) : causeOf(refused.error))
  } catch (err) {
    notSaved(causeOf(err))
  } finally {
    busy.value = false
  }
}
const notSaved = (description: string): void => {
  ui.pushToast({ kind: 'danger', title: t('automations.notSaved'), description })
}

// ── Memory ───────────────────────────────────────────────────────────────────────────────────────
/** The folder its files open in: its project, or a general bot's own home. */
const works = computed(() =>
  props.row.bot.home === 'repo' ? props.row.bot.folder : props.row.path
)
function leaveTo(show: (folder: string) => void): void {
  sessions.selectFolder(works.value)
  show(works.value)
  ui.closeScheduler()
}
const openWho = (): void =>
  leaveTo((folder) => helpers.addMarkdownHelper(folder, `${props.row.path}/bot.md`, folder))
const openNotes = (): void =>
  leaveTo((folder) => helpers.revealInExplorer(folder, props.row.path, `${props.row.path}/memory`))

/** The latest page of the journal; the folder of them when it cannot be told. */
async function openJournal(): Promise<void> {
  const dir = `${props.row.path}/journal`
  const listing = await window.api.explorerListDir(props.row.path, dir).catch(() => undefined)
  const page = listing?.entries
    .filter((e) => !e.isDir && /^\d{4}-\d\d-\d\d\.md$/.test(e.name))
    .map((e) => e.name)
    .sort()
    .at(-1)
  leaveTo((folder) =>
    page
      ? helpers.addMarkdownHelper(folder, `${dir}/${page}`, folder)
      : helpers.revealInExplorer(folder, props.row.path, dir)
  )
}

async function openFolder(): Promise<void> {
  const problem = await window.api.openPath(props.row.path).catch(causeOf)
  if (!problem) return
  ui.pushToast({
    kind: 'danger',
    title: t('automations.bot.openFailed', { path: props.row.path }),
    description: problem
  })
}

const memory = computed(() => [
  {
    key: 'who',
    icon: UserRound,
    label: t('automations.bot.who'),
    value: 'bot.md',
    mono: true,
    tip: `${props.row.path}/bot.md`,
    // A missing file has nothing to open; the strip says so.
    open: props.row.blocked === 'homeGone' ? undefined : openWho
  },
  {
    key: 'notes',
    icon: Brain,
    label: t('automations.bot.learned'),
    value:
      props.row.notes === 0
        ? t('automations.bot.nothingYet')
        : props.row.notes === 1
          ? t('automations.bot.notesOne')
          : t('automations.bot.notesMany', { n: props.row.notes }),
    tip: t('automations.bot.openNotes'),
    open: props.row.notes > 0 ? openNotes : undefined
  },
  {
    key: 'journal',
    icon: NotebookPen,
    label: t('automations.bot.journal'),
    value:
      props.row.journalDays > 0
        ? t('automations.bot.journalDays', { n: props.row.journalDays })
        : t('automations.bot.journalStarts'),
    tip: t('automations.bot.openJournal'),
    open: props.row.journalDays > 0 ? openJournal : undefined
  }
])

const CARD = 'min-w-0 rounded-[var(--radius-lg)] border bg-sidebar px-3.5 py-3'
const HEAD =
  'mb-1 flex min-h-6 items-center gap-2 text-[13px] leading-[18px] font-semibold text-text'
const NAME = 'truncate text-[12.5px] leading-[18px] font-medium text-text'
const CAPTION = 'text-[11px] leading-4 text-text-3'
</script>

<template>
  <div
    data-dsqa-part="bot-detail"
    class="flex min-w-0 flex-col gap-4"
    :class="`fh-${folderHue(row.bot.folder)}`"
  >
    <div data-dsqa-part="title-block" class="flex min-w-0 items-center gap-3">
      <span class="bot-avatar" data-dsqa-part="bot-avatar" aria-hidden="true">{{
        folderInitial(row.bot.name)
      }}</span>
      <div class="flex min-w-0 flex-col">
        <h2
          ref="title"
          data-dsqa-part="title"
          tabindex="-1"
          class="truncate text-[20px] leading-7 font-medium tracking-[-0.015em] text-text"
          :title="row.bot.name"
        >
          {{ row.bot.name }}
        </h2>
        <p
          data-dsqa-part="bot-about"
          class="flex min-w-0 gap-1 text-[12.5px] leading-[18px] text-text-2"
        >
          <template v-if="firstLine"
            ><span class="min-w-0 truncate" :title="firstLine">{{ firstLine }}</span
            >{{ ' ' }}</template
          ><span class="flex-none" :title="row.path">{{ place }}</span>
        </p>
      </div>
    </div>

    <div
      v-if="blocked"
      data-dsqa-part="strip"
      role="status"
      class="flex min-w-0 items-start gap-2 rounded-[var(--radius-lg)] border border-warning-line bg-warning-soft px-3.5 py-2.5 text-[12.5px] leading-[18px] text-text-2"
    >
      <TriangleAlert
        :size="14"
        :stroke-width="1.7"
        class="mt-0.5 flex-none text-warning"
        aria-hidden="true"
      />
      <span class="min-w-0 [overflow-wrap:anywhere]">{{ blocked }}</span>
    </div>

    <div class="bot-columns grid min-w-0 items-start gap-4">
      <div class="flex min-w-0 flex-col gap-4">
        <section data-dsqa-part="today" class="border-border" :class="CARD">
          <h3 :class="HEAD">{{ $t('automations.detail.today') }}</h3>
          <p v-if="row.today.length === 0" class="py-1.5" :class="CAPTION">
            {{ $t('automations.bot.nothingToday') }}
          </p>
          <template v-for="r in row.today" :key="keyOf(r)">
            <div data-dsqa-part="today-row" :data-state="stateOf(r)" class="line-row min-h-12">
              <span
                data-dsqa-part="today-time"
                class="w-10 flex-none font-mono text-[11px] leading-4 text-text-3 tabular-nums"
                >{{ clockTime(r.at) }}</span
              >
              <span class="flex w-3.5 flex-none justify-center" aria-hidden="true">
                <component
                  :is="LOOK[stateOf(r)].icon"
                  v-if="LOOK[stateOf(r)].icon"
                  :size="14"
                  :stroke-width="1.7"
                  :class="LOOK[stateOf(r)].colour"
                />
                <span v-else class="anim-pulse-halo size-[7px] rounded-full bg-green" />
              </span>
              <span class="flex min-w-0 flex-1 flex-col">
                <span :class="NAME">{{ routineName(r.automationId) }}</span>
                <span
                  data-dsqa-part="today-line"
                  class="truncate"
                  :class="CAPTION"
                  :title="lineOf(r)"
                  >{{ lineOf(r) }}</span
                >
              </span>
              <Button
                v-if="r.result?.trim()"
                variant="ghost"
                size="xs"
                data-action="read"
                :aria-expanded="readKey === keyOf(r) ? 'true' : 'false'"
                @click="readKey = readKey === keyOf(r) ? null : keyOf(r)"
              >
                <FileText :size="12" :stroke-width="1.7" aria-hidden="true" />{{
                  $t('automations.bot.read')
                }}
              </Button>
            </div>
            <div
              v-if="readKey === keyOf(r) && r.result"
              data-dsqa-part="run-result"
              class="mt-0.5 mb-2 ml-[74px] rounded-[var(--radius)] bg-surface px-3 py-2.5 text-[12.5px] leading-[18px] text-text-2"
            >
              <div
                class="result-prose scrollable max-h-[220px] overflow-auto"
                tabindex="0"
                role="region"
                :aria-label="routineName(r.automationId)"
              >
                <MarkdownRenderer :source="r.result" />
              </div>
            </div>
          </template>
          <p
            v-if="age && row.lastUseful"
            data-dsqa-part="last-useful"
            class="mt-1.5 truncate"
            :class="CAPTION"
            :title="row.lastUseful.line"
          >
            {{
              $t('automations.bot.lastUseful', {
                ago: sinceAgo(row.lastUseful.at, now, translate),
                line: row.lastUseful.line
              })
            }}
          </p>
        </section>

        <section
          v-if="row.proposals.length > 0 || row.unread > 0"
          ref="card"
          data-dsqa-part="proposals"
          class="border-warning-line"
          :class="CARD"
        >
          <h3 class="mb-0!" :class="HEAD">
            {{ $t('automations.bot.suggested') }}
            <span v-if="row.proposals.length > 0" class="font-mono font-normal" :class="CAPTION">{{
              row.proposals.length
            }}</span>
          </h3>
          <p v-if="row.proposals.length > 0" class="mb-1" :class="CAPTION">
            {{ $t('automations.bot.nothingChanges') }}
          </p>
          <div ref="list" @keydown.capture="review.onDown" @pointerdown.capture="review.onDown">
            <template v-for="p in row.proposals" :key="p.id">
              <div
                data-dsqa-part="proposal-row"
                class="line-row min-h-14"
                :data-open="openId === p.id ? '' : undefined"
                :data-over="openId === p.id ? '' : undefined"
              >
                <button
                  type="button"
                  data-row-main
                  class="flex min-w-0 flex-1 flex-col py-1.5 text-left"
                  :aria-expanded="openId === p.id ? 'true' : 'false'"
                  :title="both(visibleText(p.title), visibleText(p.reason))"
                  @click="toggle(p)"
                >
                  <span class="max-w-full" :class="NAME"><BotText :value="p.title" /></span>
                  <span class="max-w-full truncate" :class="CAPTION"
                    ><BotText :value="p.reason"
                  /></span>
                </button>
                <Button
                  variant="ghost"
                  size="xs"
                  data-action="refuse"
                  :disabled="locked"
                  :title="lockedWhy"
                  @click="refuse(p, $event)"
                  >{{ $t('automations.bot.no') }}</Button
                >
                <Button
                  v-if="!unfit(p)"
                  variant="soft"
                  size="xs"
                  data-action="accept"
                  :aria-describedby="
                    openId !== p.id
                      ? undefined
                      : progress
                        ? 'proposal-target proposal-progress'
                        : 'proposal-target'
                  "
                  :disabled="locked"
                  :title="lockedWhy"
                  @click="accept(p, $event)"
                  >{{ $t('automations.bot.accept') }}</Button
                >
                <div v-if="openId === p.id && shown" class="basis-full pb-1.5">
                  <p
                    id="proposal-target"
                    data-target
                    data-dsqa-part="proposal-target"
                    class="target text-[11px] leading-4 text-text"
                  >
                    <span data-part><BotText :value="target" /></span>
                  </p>
                  <p
                    v-if="progress"
                    id="proposal-progress"
                    data-dsqa-part="proposal-progress"
                    role="status"
                    class="mt-1 tabular-nums"
                    :class="CAPTION"
                  >
                    {{ progress }}
                  </p>
                </div>
              </div>
              <div v-if="openId === p.id && shown" data-dsqa-part="proposal-open" class="pb-2.5">
                <p
                  v-if="noteOf(p)"
                  data-dsqa-part="proposal-note"
                  role="status"
                  class="mb-1.5 text-[11px] leading-4 text-warning"
                >
                  {{ noteOf(p) }}
                </p>
                <dl data-dsqa-part="proposal-change" data-change class="change">
                  <template v-for="(pair, i) in pairs" :key="i">
                    <dt v-if="pair.label" class="col-span-2 font-medium text-text-2">
                      <span data-part>{{ pair.label }}</span>
                    </dt>
                    <template v-for="side in pair.sides" :key="side.word">
                      <dt>{{ side.word }}</dt>
                      <dd v-if="side.parts.length === 0" class="empty">
                        {{ $t('automations.bot.nothingLeft') }}
                      </dd>
                      <dd v-else dir="ltr">
                        <span v-for="part in side.parts" :key="part.n" data-part
                          ><span
                            v-for="(text, k) in part.texts"
                            :key="k"
                            :class="{ differs: text.differs }"
                            ><BotText :value="[text]" /></span
                        ></span>
                      </dd>
                    </template>
                  </template>
                </dl>
              </div>
            </template>
          </div>
          <p v-if="row.unread > 0" data-dsqa-part="unread" class="pt-1.5" :class="CAPTION">
            {{
              row.unread === 1
                ? $t('automations.bot.ignoredOne')
                : $t('automations.bot.ignoredMany', { n: row.unread })
            }}
          </p>
        </section>
      </div>

      <div class="flex min-w-0 flex-col gap-4">
        <section data-dsqa-part="routines" class="border-border" :class="CARD">
          <h3 :class="HEAD">
            <span class="min-w-0 flex-1">{{ $t('automations.bot.routines') }}</span>
            <Button
              ref="addButton"
              variant="ghost"
              size="xs"
              data-action="add-routine"
              :disabled="locked || !!row.blocked"
              :title="lockedWhy ?? (blocked || undefined)"
              @click="adding = true"
            >
              <Plus :size="12" :stroke-width="1.7" aria-hidden="true" />{{
                $t('automations.bot.addRoutine')
              }}
            </Button>
          </h3>
          <div
            v-for="a in routines"
            :key="a.id"
            data-dsqa-part="routine-row"
            :data-routine-id="a.id"
            class="line-row min-h-11"
          >
            <component
              :is="SUBJECT_ICON[a.subject]"
              :size="14"
              :stroke-width="1.7"
              class="flex-none text-text-3"
              aria-hidden="true"
            />
            <button
              type="button"
              data-row-main
              class="group flex min-w-0 flex-1 flex-col text-left"
              @click="automations.openRoutine(a.id, row.bot.id)"
            >
              <span class="max-w-full group-hover:underline" :class="NAME">{{ a.name }}</span>
              <span
                v-if="held(a)"
                :data-warn="held(a)!.warn ? '' : undefined"
                class="max-w-full text-[11px] leading-4 [overflow-wrap:anywhere]"
                :class="held(a)!.warn ? 'text-warning' : 'text-text-3'"
                >{{ held(a)!.text }}</span
              >
              <span v-else class="max-w-full truncate" :class="CAPTION">{{
                describeAutomation(a, translate, 'row')
              }}</span>
            </button>
            <ToggleSwitch
              :model-value="a.enabled"
              :disabled="locked"
              :title="lockedWhy"
              :aria-label="a.name"
              @update:model-value="(on) => automations.setEnabled(a.id, on)"
            />
          </div>
        </section>

        <section data-dsqa-part="memory" class="border-border" :class="CARD">
          <h3 :class="HEAD">
            <span class="min-w-0 flex-1">{{ $t('automations.bot.memory') }}</span>
            <Button variant="ghost" size="xs" data-action="open-folder" @click="openFolder">
              <FolderIcon :size="12" :stroke-width="1.7" aria-hidden="true" />{{
                $t('automations.bot.openFolder')
              }}
            </Button>
          </h3>
          <div
            v-for="m in memory"
            :key="m.key"
            data-dsqa-part="memory-row"
            class="flex min-w-0 items-start gap-2.5 py-1.5"
          >
            <component
              :is="m.icon"
              :size="14"
              :stroke-width="1.7"
              class="mt-0.5 flex-none text-text-3"
              aria-hidden="true"
            />
            <span class="flex min-w-0 flex-1 flex-col items-start">
              <span :class="CAPTION">{{ m.label }}</span>
              <button
                v-if="m.open"
                type="button"
                :data-memory="m.key"
                class="max-w-full truncate text-left text-text hover:underline"
                :class="
                  m.mono ? 'font-mono text-[11.5px] leading-[18px]' : 'text-[12.5px] leading-[18px]'
                "
                :title="m.tip"
                @click="m.open"
              >
                {{ m.value }}
              </button>
              <span
                v-else
                :data-memory="m.key"
                class="max-w-full truncate text-[12.5px] leading-[18px] text-text-2"
                >{{ m.value }}</span
              >
            </span>
          </div>
        </section>
      </div>
    </div>

    <AutomationDialog v-if="adding" :routine="routineAsk" @routine="addRoutine" @close="closeAdd" />
  </div>
</template>

<style scoped>
.bot-columns {
  grid-template-columns: minmax(0, 1fr) 340px;
}
@container (max-width: 1000px) {
  .bot-columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
.bot-avatar {
  display: flex;
  width: 44px;
  height: 44px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
  font-size: 18px;
  font-weight: 700;
}
.line-row {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 10px;
}
.line-row + .line-row,
[data-dsqa-part='run-result'] + .line-row,
[data-dsqa-part='proposal-open'] + .line-row {
  border-top: 1px solid var(--color-border);
}
/* Accept, what it changes and how much is left stay in view while a long change is read. */
.line-row[data-open] {
  flex-wrap: wrap;
  row-gap: 0;
  position: sticky;
  z-index: 1;
  top: -18px;
  background: var(--color-sidebar);
}
.line-row[data-open] > [data-row-main] {
  min-height: 56px;
  justify-content: center;
}
/* A long name scrolls after 3 lines; each of them counts. */
.target {
  max-height: 48px;
  overflow-y: auto;
  overflow-wrap: anywhere;
}
/* In a low window the lines of the change need the room. */
@media (max-height: 420px) {
  .target {
    max-height: 16px;
  }
}
.change {
  display: grid;
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  gap: 6px 10px;
  grid-template-columns: 72px minmax(0, 1fr);
}
.change dt {
  color: var(--color-text-3);
  font-size: 11.5px;
  line-height: 17px;
}
.change dd {
  min-width: 0;
  margin: 0;
  color: var(--color-text);
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 17px;
  overflow-wrap: anywhere;
  white-space: break-spaces;
}
.change dd.empty {
  color: var(--color-text-3);
  font-family: inherit;
}
/* In a narrow pane a value goes under its word, for more of it to fit on a line. */
@container (max-width: 420px) {
  .change {
    grid-template-columns: minmax(0, 1fr);
  }
  .change dt {
    grid-column: 1;
  }
}
.differs {
  border-radius: 3px;
  background: var(--color-accent-soft);
}
:deep(.hidden-char),
.hidden-char {
  margin: 0 1px;
  padding: 0 3px;
  border-radius: 3px;
  background: var(--color-warning-soft);
  color: var(--color-warning);
  font-family: var(--font-mono);
  font-size: 10px;
  white-space: nowrap;
}
.result-prose :deep(p) {
  white-space: pre-wrap;
}
</style>
