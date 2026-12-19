<script setup lang="ts">
/**
 * Automations P5 S-6 — the automation dialog's _Only if_ conditions beside the window of hours
 * (design.md §6 "Automation dialog", "Only if"; spec § What each condition reads, R-10, D-6).
 *
 * Each condition is a chip; one with a detail opens its small form under the chips. "Add a
 * condition" lists only what the chosen triggers carry (`conditionsOffered`): never `failed-times`,
 * and never _Paths match_ beside a PR trigger. _From these people_ is a pill list of who can push to
 * the projects (`automationsCollaborators`, union over the projects), each a toggle, plus a field to
 * add a login; when that read fails it says why and the field still works. The window of hours
 * stays the dialog's own field (its draft refuses Save while it does not read as HH:MM), so picking
 * it here only asks the dialog to add it.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Plus, X } from '@lucide/vue'
import {
  conditionChip,
  conditionName,
  conditionsOffered,
  LOGIN_RE,
  peopleChecksAuthor,
  unofferedConditions,
  type OfferedCondition
} from '../lib/automation-form'
import type { AutomationCondition, AutomationTrigger } from '../lib/automations-view'

const props = defineProps<{
  modelValue: AutomationCondition[]
  triggers: AutomationTrigger[]
  folders: string[]
  /** Whether the window of hours is already there (the dialog draws it). */
  hasHours: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [conditions: AutomationCondition[]]
  addHours: []
}>()

const { t } = useI18n()
const tr = t as (key: string, named?: Record<string, unknown>, n?: number) => string

/**
 * The kind of the condition whose small form is open. Keyed by kind, not by position: each kind is
 * there once (the menu lists only kinds not already there), and a condition removed before it, here
 * or by the dialog (its window of hours), must not move the open form onto another.
 */
const openKind = ref<AutomationCondition['kind'] | null>(null)
/** Where the open condition is in `modelValue` now, or `null` when none is open (or it is gone). */
const openIndex = computed<number | null>(() => {
  if (openKind.value === null) return null
  const i = props.modelValue.findIndex((c) => c.kind === openKind.value)
  return i < 0 ? null : i
})
const menuOpen = ref(false)
const menuRef = ref<HTMLElement | null>(null)

const chips = computed(() =>
  props.modelValue.flatMap((c, index) => (c.kind === 'hours' ? [] : [{ c, index }]))
)
const unoffered = computed(
  () => new Set(unofferedConditions({ triggers: props.triggers, conditions: props.modelValue }))
)
const open = computed<AutomationCondition | null>(() =>
  openIndex.value === null ? null : (props.modelValue[openIndex.value] ?? null)
)

/** The kinds the menu lists: offered, and not already there. */
const menuKinds = computed<OfferedCondition[]>(() =>
  conditionsOffered(props.triggers).filter((k) =>
    k === 'hours' ? !props.hasHours : !props.modelValue.some((c) => c.kind === k)
  )
)

const hasDetail = (c: AutomationCondition): boolean =>
  c.kind === 'people' || c.kind === 'label' || c.kind === 'branch' || c.kind === 'paths'

function set(index: number, next: AutomationCondition): void {
  emit(
    'update:modelValue',
    props.modelValue.map((c, i) => (i === index ? next : c))
  )
}

function remove(index: number): void {
  emit(
    'update:modelValue',
    props.modelValue.filter((_, i) => i !== index)
  )
  if (openIndex.value === index) openKind.value = null
}

function toggleOpen(index: number): void {
  const kind = props.modelValue[index]?.kind ?? null
  openKind.value = openKind.value === kind ? null : kind
}

const FRESH: Record<Exclude<OfferedCondition, 'hours'>, () => AutomationCondition> = {
  people: () => ({ kind: 'people', logins: [] }),
  'not-draft': () => ({ kind: 'not-draft' }),
  label: () => ({ kind: 'label', name: '', has: true }),
  branch: () => ({ kind: 'branch', glob: '' }),
  paths: () => ({ kind: 'paths', globs: [] })
}

function add(kind: OfferedCondition): void {
  menuOpen.value = false
  if (kind === 'hours') {
    emit('addHours')
    return
  }
  const next = [...props.modelValue, FRESH[kind]()]
  emit('update:modelValue', next)
  openKind.value = kind === 'not-draft' ? null : kind
}

function toggleMenu(): void {
  menuOpen.value = !menuOpen.value
  if (menuOpen.value) {
    void nextTick(() => menuRef.value?.querySelector<HTMLElement>('button')?.focus())
  }
}

function moveMenu(e: KeyboardEvent, step: number): void {
  const buttons = [...(menuRef.value?.querySelectorAll<HTMLElement>('button') ?? [])]
  const i = buttons.indexOf(e.target as HTMLElement)
  buttons[(i + step + buttons.length) % buttons.length]?.focus()
}

// ── Label, branch, paths ──────────────────────────────────────────────────────────────────────
const inputValue = (e: Event): string => (e.target as HTMLInputElement).value

function onLabelName(e: Event): void {
  const c = open.value
  if (openIndex.value === null || c?.kind !== 'label') return
  set(openIndex.value, { ...c, name: inputValue(e).trim() })
}

function onLabelHas(has: boolean): void {
  const c = open.value
  if (openIndex.value === null || c?.kind !== 'label') return
  set(openIndex.value, { ...c, has })
}

function onBranch(e: Event): void {
  const c = open.value
  if (openIndex.value === null || c?.kind !== 'branch') return
  set(openIndex.value, { ...c, glob: inputValue(e).trim() })
}

function onPaths(e: Event): void {
  const c = open.value
  if (openIndex.value === null || c?.kind !== 'paths') return
  const globs = inputValue(e)
    .split(',')
    .map((g) => g.trim())
    .filter(Boolean)
  set(openIndex.value, { ...c, globs })
}

// ── People ────────────────────────────────────────────────────────────────────────────────────
type ReadStatus = 'idle' | 'loading' | 'ok' | 'no-remote' | 'missing' | 'signed-out' | 'paused'
const collaborators = ref<string[]>([])
const readStatus = ref<ReadStatus | 'failed'>('idle')
const typed = ref('')
const badLogin = ref(false)
let readFor = ''

/** Who can push to any of the projects; the first failure says why when none could be read. */
async function readCollaborators(): Promise<void> {
  const key = props.folders.join('\n')
  if (key === readFor) return
  readFor = key
  if (props.folders.length === 0) {
    collaborators.value = []
    readStatus.value = 'ok'
    return
  }
  readStatus.value = 'loading'
  const reads = await Promise.all(
    props.folders.map(async (f) => {
      try {
        return (await window.api.automationsCollaborators(f)) ?? { status: 'failed', logins: [] }
      } catch {
        return { status: 'failed' as const, logins: [] as string[] }
      }
    })
  )
  if (readFor !== key) return
  const logins = new Set(reads.flatMap((r) => r.logins))
  collaborators.value = [...logins].sort((a, b) => a.localeCompare(b))
  readStatus.value = reads.some((r) => r.status === 'ok')
    ? 'ok'
    : (reads.find((r) => r.status !== 'ok')?.status ?? 'failed')
}

watch(
  () => [open.value?.kind, props.folders.join('\n')] as const,
  ([kind]) => {
    if (kind === 'people') void readCollaborators()
  },
  { immediate: true }
)

/** The pills: everyone who can push, then anyone on the list who is not among them. */
const people = computed(() => {
  const c = open.value
  const chosen = c?.kind === 'people' ? c.logins : []
  const lower = new Set(collaborators.value.map((l) => l.toLowerCase()))
  return [...collaborators.value, ...chosen.filter((l) => !lower.has(l.toLowerCase()))]
})

const isChosen = (login: string): boolean => {
  const c = open.value
  return c?.kind === 'people' && c.logins.some((l) => l.toLowerCase() === login.toLowerCase())
}

function togglePerson(login: string): void {
  const c = open.value
  if (openIndex.value === null || c?.kind !== 'people') return
  const logins = isChosen(login)
    ? c.logins.filter((l) => l.toLowerCase() !== login.toLowerCase())
    : [...c.logins, login]
  set(openIndex.value, { ...c, logins })
}

function addTyped(): void {
  const login = typed.value.trim().replace(/^@/, '')
  badLogin.value = !LOGIN_RE.test(login)
  if (badLogin.value) return
  if (!isChosen(login)) togglePerson(login)
  typed.value = ''
}

const peopleStatusText = computed(() => {
  const s = readStatus.value
  if (s === 'loading') return t('automations.people.loading')
  if (s === 'ok') return collaborators.value.length === 0 ? t('automations.people.none') : ''
  if (s === 'idle') return ''
  return t(`automations.people.unavailable.${s}`)
})

const INPUT =
  'h-8 rounded-[5px] border border-border-2 bg-bg px-2.5 text-[12.5px] text-text outline-none focus-visible:border-accent-line'
const HINT = 'text-[11px] leading-4 text-text-3'
const SMALL_BUTTON =
  'inline-flex h-[22px] items-center gap-1 rounded border border-border-2 px-2 text-[11px] text-text-2 transition-colors duration-(--dur-fast) ease-(--ease) hover:bg-surface-2 disabled:opacity-40'
const PILL =
  'h-7 rounded-[5px] border px-2.5 text-[12px] transition-colors duration-(--dur-fast) ease-(--ease)'
const pillClass = (on: boolean): string =>
  on
    ? 'border-accent-line bg-accent-soft text-accent'
    : 'border-border bg-surface text-text-3 hover:bg-surface-2'
</script>

<template>
  <div class="flex min-w-0 flex-col gap-1.5" data-dsqa-part="conditions">
    <div class="flex flex-wrap items-center gap-1.5">
      <span
        v-for="chip in chips"
        :key="chip.index"
        data-test="condition-chip"
        class="inline-flex h-[26px] max-w-full items-center gap-1 rounded-[5px] border bg-surface pr-1 pl-2 text-[11.5px] text-text"
        :class="unoffered.has(chip.c) ? 'border-red-line' : 'border-border-2'"
      >
        <button
          v-if="hasDetail(chip.c)"
          type="button"
          class="min-w-0 truncate hover:text-accent"
          :aria-expanded="openIndex === chip.index"
          :title="t('automations.cond.edit', { name: conditionName(chip.c.kind, t) })"
          @click="toggleOpen(chip.index)"
        >
          {{ conditionChip(chip.c, tr) }}
        </button>
        <span v-else class="min-w-0 truncate">{{ conditionChip(chip.c, tr) }}</span>
        <button
          type="button"
          data-test="condition-remove"
          class="flex size-4 flex-none items-center justify-center rounded text-text-3 hover:bg-surface-2 hover:text-text"
          :title="t('automations.cond.remove', { name: conditionName(chip.c.kind, t) })"
          :aria-label="t('automations.cond.remove', { name: conditionName(chip.c.kind, t) })"
          @click="remove(chip.index)"
        >
          <X :size="11" :stroke-width="1.7" aria-hidden="true" />
        </button>
      </span>

      <div v-if="menuKinds.length > 0" class="relative">
        <button
          type="button"
          data-test="add-condition"
          :class="SMALL_BUTTON"
          :aria-expanded="menuOpen"
          @click="toggleMenu"
        >
          <Plus :size="11" :stroke-width="1.7" aria-hidden="true" />
          {{ t('automations.form.addCondition') }}
        </button>
        <div
          v-if="menuOpen"
          ref="menuRef"
          data-dsqa-part="condition-menu"
          data-esc-owner
          role="menu"
          :aria-label="t('automations.cond.menu')"
          class="anim-fade-in absolute top-full left-0 z-20 mt-1 flex w-[240px] flex-col rounded border border-border bg-sidebar p-1 shadow-pop"
          @keydown.esc.stop.prevent="menuOpen = false"
          @keydown.down.prevent="moveMenu($event, 1)"
          @keydown.up.prevent="moveMenu($event, -1)"
        >
          <button
            v-for="kind in menuKinds"
            :key="kind"
            type="button"
            role="menuitem"
            class="flex h-7 w-full items-center rounded px-2 text-left text-[12.5px] text-text-2 transition-colors duration-(--dur-fast) ease-(--ease) hover:bg-surface-2 hover:text-text focus-visible:bg-surface-2 focus-visible:outline-none"
            @click="add(kind)"
          >
            {{ t(`automations.cond.${kind}`) }}
          </button>
        </div>
      </div>
    </div>

    <!-- The open condition's small form -->
    <div
      v-if="open && hasDetail(open)"
      data-dsqa-part="condition-editor"
      class="flex flex-col gap-2 rounded-[5px] border border-border bg-surface-2 p-3"
    >
      <template v-if="open.kind === 'people'">
        <div data-dsqa-part="people-picker" class="flex flex-col gap-2">
          <div
            v-if="people.length > 0"
            class="flex flex-wrap gap-1"
            role="group"
            :aria-label="t('automations.people.label')"
          >
            <button
              v-for="login in people"
              :key="login"
              type="button"
              data-test="person"
              :aria-pressed="isChosen(login)"
              :class="[PILL, pillClass(isChosen(login))]"
              @click="togglePerson(login)"
            >
              {{ login }}
            </button>
          </div>
          <p v-if="peopleStatusText" data-test="people-status" :class="HINT">
            {{ peopleStatusText }}
          </p>
          <div class="flex items-center gap-1.5">
            <input
              v-model="typed"
              type="text"
              data-test="person-add"
              class="w-48 font-mono"
              :class="INPUT"
              :placeholder="t('automations.people.add')"
              :aria-label="t('automations.people.add')"
              :aria-invalid="badLogin ? 'true' : undefined"
              @keydown.enter.prevent="addTyped"
              @input="badLogin = false"
            />
            <button
              type="button"
              data-test="person-add-button"
              :class="SMALL_BUTTON"
              @click="addTyped"
            >
              {{ t('automations.people.addButton') }}
            </button>
          </div>
          <p v-if="badLogin" data-test="person-bad" class="text-[11px] leading-4 text-red">
            {{ t('automations.people.badLogin') }}
          </p>
          <p v-if="peopleChecksAuthor(props.triggers)" :class="HINT" data-test="people-author-hint">
            {{ t('automations.people.hint') }}
          </p>
        </div>
      </template>

      <template v-else-if="open.kind === 'label'">
        <div class="flex flex-wrap items-center gap-2">
          <input
            type="text"
            data-test="label-name"
            class="w-48"
            :class="INPUT"
            :value="open.name"
            :aria-label="t('automations.cond.labelName')"
            :placeholder="t('automations.cond.labelName')"
            @change="onLabelName"
          />
          <div class="flex gap-1" role="group" :aria-label="t('automations.cond.label')">
            <button
              v-for="has in [true, false]"
              :key="String(has)"
              type="button"
              :aria-pressed="open.has === has"
              :class="[PILL, pillClass(open.has === has)]"
              @click="onLabelHas(has)"
            >
              {{ t(has ? 'automations.cond.labelHas' : 'automations.cond.labelHasNot') }}
            </button>
          </div>
        </div>
      </template>

      <template v-else-if="open.kind === 'branch'">
        <input
          type="text"
          data-test="branch-glob"
          class="w-64 font-mono"
          :class="INPUT"
          :value="open.glob"
          :aria-label="t('automations.cond.branchGlob')"
          :placeholder="t('automations.cond.branchGlob')"
          @change="onBranch"
        />
        <p :class="HINT">{{ t('automations.cond.branchHint') }}</p>
      </template>

      <template v-else-if="open.kind === 'paths'">
        <input
          type="text"
          data-test="paths-globs"
          class="w-full font-mono"
          :class="INPUT"
          :value="open.globs.join(', ')"
          :aria-label="t('automations.cond.pathsGlobs')"
          :placeholder="t('automations.cond.pathsGlobs')"
          @change="onPaths"
        />
        <p :class="HINT">{{ t('automations.cond.pathsHint') }}</p>
      </template>
    </div>
  </div>
</template>
