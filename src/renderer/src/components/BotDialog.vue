<script setup lang="ts">
/**
 * The form that makes and edits a bot (design.md §6 "Bot form"), for what the bots store's `dialog` asks. It is
 * mounted while that is set. Name, place, who it is and new routines are written together by the main button. A
 * routine that exists is an automation like any other: its switch and its dialog save at once.
 *
 * A blocked bot says why on top. When its files are missing, saving its instructions makes them again. When its
 * folder leads elsewhere now, the operator can choose that, and the save keeps it. With any other reason a save
 * would be refused, so the form offers none, and Remove bot still works.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Plus, TriangleAlert, X } from '@lucide/vue'
import type { BotRefusal, BotRow } from '../../../preload'
import type { AutomationDraft } from '../lib/automation-form'
import { describeAutomation, refusalText, type Translate } from '../lib/automations-view'
import {
  blockedText,
  causeOf,
  BOT_NAME_LIMIT,
  BOT_WHO_LIMIT,
  clampBytes,
  FIELD_WORDS,
  filterBots,
  GENERAL_PLACE,
  placeOf,
  routineToSave
} from '../lib/bots-view'
import { folderHue, folderInitial } from '../lib/folder-hue'
import { pickProject } from '../lib/pick-project'
import { useAutomationsStore } from '../stores/automations'
import { useBotsStore } from '../stores/bots'
import { useSessionsStore, type Folder } from '../stores/sessions'
import AutomationDialog from './AutomationDialog.vue'
import { SUBJECT_ICON } from './AutomationRow.vue'
import Button from './ui/Button.vue'
import Dialog from './ui/Dialog.vue'
import FolderCombobox from './ui/FolderCombobox.vue'
import ToggleSwitch from './ui/ToggleSwitch.vue'

const { t, te } = useI18n()
const translate = t as Translate
const bots = useBotsStore()
const automations = useAutomationsStore()
const sessions = useSessionsStore()

const asked = bots.dialog
const id = asked?.kind === 'edit' ? asked.id : undefined
/** The bot as `bots:get` read it; the list's row until then. */
const row = ref<BotRow | undefined>(bots.rows.find((r) => r.bot.id === id))

const name = ref(row.value?.bot.name ?? '')
/** The project it lives in; '' is General. */
const folder = ref(asked?.kind === 'new' ? (asked.folder ?? '') : '')
const who = ref('')
/** The instructions as they were read; undefined until then, and for a new bot. */
const whoWas = ref<string>()
const added = ref<AutomationDraft[]>([])

const attempted = ref(false)
const busy = ref(false)
const refused = ref<BotRefusal | null>(null)
const failed = ref('')

// The form is mounted open, so the dialog never sees itself close: it gives the focus back here.
const opener = document.activeElement
let removedAt: number | undefined
onBeforeUnmount(async () => {
  await nextTick()
  const back = removedAt === undefined ? opener : nextCard(removedAt)
  if (back instanceof HTMLElement && back.isConnected) back.focus()
})

onMounted(async () => {
  if (id === undefined) return
  try {
    const got = await bots.get(id)
    if ('ok' in got) {
      refused.value = got
      return
    }
    row.value = got.row
    who.value = whoWas.value = got.who
  } catch (err) {
    failed.value = causeOf(err)
  }
})

// ── Lives in ─────────────────────────────────────────────────────────────────────────────────────
function nameOf(path: string): string {
  const known = sessions.folders.find((f) => f.path === path)
  return known?.alias || path.split(/[/\\]/).filter(Boolean).pop() || path
}
const general = computed((): Folder => ({
  path: '',
  alias: t('automations.bot.general', { path: GENERAL_PLACE }),
  sessions: [],
  expanded: false,
  pinned: false
}))
/** General, then the projects: a general bot's home is a folder too, and no bot lives in another's. */
const places = computed(() => [
  general.value,
  ...sessions.folders.filter((f) => !bots.homes.has(f.path))
])
async function onChooseFolder(): Promise<void> {
  const path = await pickProject()
  if (path) folder.value = path
}
const hue = computed(() => folderHue(row.value?.bot.folder ?? (folder.value || GENERAL_PLACE)))

// ── Who it is ────────────────────────────────────────────────────────────────────────────────────
function onWho(e: Event): void {
  const field = e.target as HTMLTextAreaElement
  who.value = clampBytes(field.value, BOT_WHO_LIMIT)
  // What does not fit is not on screen either.
  if (field.value !== who.value) field.value = who.value
}

// ── Blocked ──────────────────────────────────────────────────────────────────────────────────────
const blocked = computed(() => (row.value ? blockedText(row.value, translate) : ''))
/** A save with its instructions makes the files again. */
const canMend = computed(() => row.value?.blocked === 'homeGone')
/** Where its folder leads now, once the operator chose that in place of the folder they chose before. */
const chosen = ref<string>()
const saveButton = ref<InstanceType<typeof Button>>()
/** The button goes away with the press, so the focus moves to what is next. */
async function chooseAgain(real: string): Promise<void> {
  chosen.value = real
  await nextTick()
  focusSave()
}
const focusSave = (): void => (saveButton.value?.$el as HTMLElement | undefined)?.focus()
/** No save can go through: not read yet, not to be read, or blocked by what a save cannot mend. */
const locked = computed(
  () =>
    automations.readOnly !== null ||
    (id !== undefined && whoWas.value === undefined) ||
    (!!row.value?.blocked && !canMend.value && chosen.value === undefined)
)
const lockedWhy = computed(() =>
  automations.readOnly ? t('automations.readOnly') : blocked.value || undefined
)

// ── Routines ─────────────────────────────────────────────────────────────────────────────────────
const own = computed(() => automations.items.filter((a) => id !== undefined && a.ownerBot === id))
/** The routine the automation dialog is open for: an index of `added`, or a new one. */
const editingRoutine = ref<{ index?: number } | null>(null)
const routineAsk = computed(() => {
  const at = editingRoutine.value
  if (!at) return undefined
  const project = row.value
    ? row.value.bot.home === 'repo'
      ? row.value.bot.folder
      : undefined
    : folder.value || undefined
  return {
    ...(at.index !== undefined ? { draft: added.value[at.index] } : {}),
    ...(project ? { folder: project } : {}),
    place: row.value ? placeOf(row.value, nameOf) : project ? nameOf(project) : GENERAL_PLACE
  }
})
function onRoutine(draft: AutomationDraft): void {
  const index = editingRoutine.value?.index
  if (index === undefined) added.value.push(draft)
  else added.value[index] = draft
  editingRoutine.value = null
}
const addButton = ref<InstanceType<typeof Button>>()
const addedList = ref<HTMLElement>()
/** The button goes with its row: the next row not saved yet has the focus then, or Add. */
async function dropRoutine(index: number): Promise<void> {
  added.value.splice(index, 1)
  await nextTick()
  const rows = addedList.value?.querySelectorAll<HTMLElement>('[data-added]')
  const next = rows?.[index]?.querySelector<HTMLElement>('[data-action="edit-routine"]')
  ;(next ?? (addButton.value?.$el as HTMLElement | undefined))?.focus()
}
const routineText = (r: Pick<AutomationDraft, 'name' | 'triggers'>): string =>
  t('automations.rule.row', { when: r.name.trim(), where: describeAutomation(r, translate, 'row') })

// ── Save ─────────────────────────────────────────────────────────────────────────────────────────
type Field = NonNullable<BotRefusal['field']>
const missing = computed<Partial<Record<Field, string>>>(() =>
  attempted.value
    ? {
        ...(name.value.trim() === '' ? { name: 'needName' } : {}),
        ...(who.value.trim() === '' ? { who: 'needWho' } : {})
      }
    : {}
)
/** A refusal's words: a key of ours, or what main says of a routine. */
function words(error: string, params?: Record<string, string>): string {
  const key = FIELD_WORDS[error] ?? `automations.bot.${error}`
  if (!te(key, 'en')) return refusalText(error)
  return t(key, {
    bot: name.value.trim() || (row.value?.bot.name ?? ''),
    path: row.value?.path ?? (folder.value || GENERAL_PLACE),
    ...params
  })
}
const wrong = (field: Field): string => {
  const no = refused.value?.field === field ? refused.value : undefined
  const error = missing.value[field] ?? no?.error
  return error ? words(error, no?.params) : ''
}
const elsewhere = computed(() =>
  refused.value && !refused.value.field
    ? words(refused.value.error, refused.value.params)
    : failed.value
)
// What main refused was said of what stood there then.
watch([name, folder, who], () => (refused.value = null))

async function act(what: () => Promise<BotRefusal | null>): Promise<void> {
  if (busy.value) return
  busy.value = true
  refused.value = null
  failed.value = ''
  try {
    refused.value = await what()
    // It leads elsewhere again since the form said where: say that, and let them choose anew.
    if (refused.value?.error === 'linkedFolder' && id !== undefined) {
      chosen.value = undefined
      const got = await bots.get(id)
      if (!('ok' in got)) row.value = got.row
    }
    if (!refused.value) bots.closeDialog()
  } catch (err) {
    failed.value = `${t('automations.notSaved')} ${causeOf(err)}`
  } finally {
    busy.value = false
  }
}

/** The folder of a new bot is a link: where it leads, for the operator to say yes to. */
const linkedTo = computed(() =>
  refused.value?.error === 'linkedAsk' ? refused.value.params?.real : undefined
)
const linkedStrip = ref<HTMLElement>()
watch(linkedStrip, (strip) => strip?.scrollIntoView?.({ block: 'nearest' }))

/** The button goes away with the press here too, and Save is disabled until the answer. */
async function onYes(): Promise<void> {
  await onSave(linkedTo.value)
  await nextTick()
  focusSave()
}

/** `yes` is where the form said that the folder leads. */
function onSave(yes = chosen.value): Promise<void> | void {
  if (locked.value) return
  attempted.value = true
  if (Object.keys(missing.value).length > 0) return
  const home = row.value?.bot.home ?? (folder.value ? 'repo' : 'general')
  const changed = whoWas.value !== who.value || canMend.value
  return act(() =>
    bots.save({
      ...(id !== undefined ? { id } : {}),
      name: name.value.trim(),
      home,
      ...(home === 'repo' ? { folder: row.value?.bot.folder ?? folder.value } : {}),
      ...(changed ? { who: who.value } : {}),
      ...(yes !== undefined ? { chosen: yes } : {}),
      connectors: [...(row.value?.bot.connectors ?? [])],
      newRoutines: added.value.map(routineToSave)
    })
  )
}

// ── Remove ───────────────────────────────────────────────────────────────────────────────────────
const removing = ref(false)
/** Where the focus goes when this bot is gone and the list shows: the next card, else the last one, or New. */
function nextCard(gone: number): Element | null {
  const cards = document.querySelectorAll('[data-dsqa-part="bot-card"] [data-action="open-bot"]')
  return (
    cards[Math.min(gone, cards.length - 1)] ??
    document.querySelector('[data-dsqa-part="new-button"]')
  )
}
async function onRemove(): Promise<void> {
  if (id === undefined) return
  // Its place among the cards, which the list draws in this order.
  const gone = filterBots(bots.rows, automations.appliedQuery, nameOf).findIndex(
    (r) => r.bot.id === id
  )
  await act(() => bots.remove(id))
  if (bots.dialog === null) removedAt = Math.max(gone, 0)
  // Refused: the form says why.
  removing.value = false
}

const LABEL = 'pt-1.5 text-[12.5px] leading-5 text-text-2'
const HINT = 'mt-1.5 text-[11px] leading-4 text-text-3'
const REFUSAL = 'mt-1.5 text-[11px] leading-4 text-red'
const FIELD = 'grid grid-cols-[92px_minmax(0,1fr)] gap-3'
const INPUT =
  'rounded-[5px] border bg-bg px-2.5 text-[12.5px] text-text outline-none placeholder:text-text-4 focus-visible:border-accent-line disabled:opacity-50'
const border = (field: Field): string => (wrong(field) ? 'border-red-line' : 'border-border-2')
</script>

<template>
  <Dialog
    open
    size="md"
    data-dsqa-part="dialog"
    :title="id === undefined ? $t('automations.bot.new') : $t('automations.bot.edit')"
    initial-focus="#bot-name"
    @close="bots.closeDialog()"
  >
    <div class="flex flex-col gap-4">
      <div
        v-if="blocked"
        data-test="bot-blocked"
        class="flex items-start gap-2 rounded-[5px] border border-warning-line bg-warning-soft px-2.5 py-[9px] text-[11.5px] leading-[17px] text-text-2"
      >
        <TriangleAlert
          :size="13"
          :stroke-width="1.7"
          class="mt-0.5 flex-none text-warning"
          aria-hidden="true"
        />
        <div class="flex min-w-0 flex-col items-start gap-1.5 break-words">
          <span class="max-w-full">{{
            chosen === undefined
              ? blocked
              : $t('automations.bot.choosesAgain', { bot: row?.bot.name, path: chosen })
          }}</span>
          <Button
            v-if="row?.leads && chosen === undefined"
            variant="soft"
            size="xs"
            data-test="bot-choose-again"
            :disabled="automations.readOnly !== null"
            :title="row.leads"
            @click="chooseAgain(row.leads)"
          >
            {{ $t('automations.bot.chooseAgain') }}
          </Button>
        </div>
      </div>

      <div :class="FIELD" data-field="name">
        <label for="bot-name" :class="LABEL">{{ $t('automations.bot.name') }}</label>
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span
              data-dsqa-part="bot-avatar"
              aria-hidden="true"
              class="bot-form-avatar"
              :class="`fh-${hue}`"
              >{{ folderInitial(name) }}</span
            >
            <input
              id="bot-name"
              v-model="name"
              type="text"
              class="h-8 min-w-0 flex-1"
              :class="[INPUT, border('name')]"
              :maxlength="BOT_NAME_LIMIT"
              :aria-invalid="wrong('name') ? 'true' : undefined"
              :aria-describedby="wrong('name') ? 'bot-name-wrong' : undefined"
            />
          </div>
          <p v-if="wrong('name')" id="bot-name-wrong" data-refusal="name" :class="REFUSAL">
            {{ wrong('name') }}
          </p>
        </div>
      </div>

      <div :class="FIELD" data-field="home">
        <label :for="id === undefined ? 'bot-home' : undefined" :class="LABEL">{{
          $t('automations.bot.livesIn')
        }}</label>
        <div class="min-w-0">
          <FolderCombobox
            v-if="id === undefined"
            id="bot-home"
            v-model="folder"
            :folders="places"
            :placeholder="general.alias"
            :search-placeholder="$t('scheduler.folderCombobox.searchPlaceholder')"
            :no-match-label="$t('scheduler.folderCombobox.noMatch')"
            :choose-another-label="$t('scheduler.folderCombobox.chooseAnother')"
            @choose-folder="onChooseFolder"
          />
          <p
            v-else-if="row"
            data-test="fixed-place"
            class="flex h-8 items-center rounded-[5px] border border-border px-2.5 text-[12.5px] text-text-2"
            :title="row.path"
          >
            <span class="truncate">{{ placeOf(row, nameOf) }}</span>
          </p>
          <p :class="HINT">{{ $t('automations.bot.livesInHint') }}</p>
          <div
            v-if="linkedTo"
            ref="linkedStrip"
            data-test="linked-ask"
            role="alert"
            class="mt-1.5 flex items-start gap-2 rounded-[5px] border border-warning-line bg-warning-soft px-2.5 py-[9px] text-[11.5px] leading-[17px] text-text-2"
          >
            <TriangleAlert
              :size="13"
              :stroke-width="1.7"
              class="mt-0.5 flex-none text-warning"
              aria-hidden="true"
            />
            <div class="flex min-w-0 flex-col items-start gap-1.5 break-words">
              <span class="max-w-full">{{ wrong('home') }}</span>
              <Button
                variant="soft"
                size="xs"
                data-test="linked-yes"
                :disabled="busy"
                @click="onYes"
              >
                {{ $t('automations.bot.linkedYes') }}
              </Button>
            </div>
          </div>
          <p v-else-if="wrong('home')" data-refusal="home" :class="REFUSAL">{{ wrong('home') }}</p>
        </div>
      </div>

      <div :class="FIELD" data-field="who">
        <label for="bot-who" :class="LABEL">{{ $t('automations.bot.who') }}</label>
        <div class="min-w-0">
          <textarea
            id="bot-who"
            :value="who"
            class="block h-[84px] w-full resize-y py-[7px] leading-[18px]"
            :class="[INPUT, border('who')]"
            :placeholder="$t('automations.bot.whoHint')"
            :disabled="locked"
            :title="locked ? lockedWhy : undefined"
            :aria-invalid="wrong('who') ? 'true' : undefined"
            :aria-describedby="wrong('who') ? 'bot-who-wrong' : undefined"
            @input="onWho"
          />
          <p v-if="wrong('who')" id="bot-who-wrong" data-refusal="who" :class="REFUSAL">
            {{ wrong('who') }}
          </p>
        </div>
      </div>

      <div :class="FIELD" data-field="routines">
        <span :class="LABEL">{{ $t('automations.bot.routines') }}</span>
        <div class="min-w-0">
          <ul v-if="own.length + added.length > 0" ref="addedList" class="bot-routines">
            <li v-for="a in own" :key="a.id" data-test="routine-row">
              <component
                :is="SUBJECT_ICON[a.subject]"
                :size="14"
                :stroke-width="1.7"
                class="flex-none text-text-3"
                aria-hidden="true"
              />
              <button
                type="button"
                data-action="edit-routine"
                class="min-w-0 flex-1 truncate text-left text-[12.5px] text-text hover:underline"
                :disabled="!!automations.readOnly"
                :title="routineText(a)"
                @click="automations.openEdit(a.id)"
              >
                {{ routineText(a) }}
              </button>
              <ToggleSwitch
                :model-value="a.enabled"
                :disabled="!!automations.readOnly"
                :aria-label="a.name"
                @update:model-value="(on) => automations.setEnabled(a.id, on)"
              />
            </li>
            <li v-for="(a, i) in added" :key="i" data-test="routine-row" data-added>
              <component
                :is="SUBJECT_ICON[a.subject]"
                :size="14"
                :stroke-width="1.7"
                class="flex-none text-text-3"
                aria-hidden="true"
              />
              <button
                type="button"
                data-action="edit-routine"
                class="min-w-0 flex-1 truncate text-left text-[12.5px] text-text hover:underline"
                :title="routineText(a)"
                @click="editingRoutine = { index: i }"
              >
                {{ routineText(a) }}
              </button>
              <button
                type="button"
                data-action="remove-routine"
                class="flex size-[22px] flex-none items-center justify-center rounded text-text-3 transition-colors duration-(--dur-fast) ease-(--ease) hover:bg-surface-2 hover:text-text"
                :title="$t('automations.form.removeProject', { name: a.name })"
                :aria-label="$t('automations.form.removeProject', { name: a.name })"
                @click="dropRoutine(i)"
              >
                <X :size="13" :stroke-width="1.7" aria-hidden="true" />
              </button>
              <ToggleSwitch v-model="a.enabled" :aria-label="a.name" />
            </li>
          </ul>
          <div class="flex items-start gap-3">
            <p class="min-w-0 flex-1" :class="HINT">{{ $t('automations.bot.routinesHint') }}</p>
            <Button
              ref="addButton"
              variant="ghost"
              size="xs"
              class="mt-1"
              data-test="add-routine"
              :disabled="locked"
              :title="locked ? lockedWhy : undefined"
              @click="editingRoutine = {}"
            >
              <Plus :size="12" :stroke-width="1.7" aria-hidden="true" />{{
                $t('automations.bot.addRoutine')
              }}
            </Button>
          </div>
          <p v-if="wrong('routines')" data-refusal="routines" :class="REFUSAL">
            {{ wrong('routines') }}
          </p>
        </div>
      </div>

      <p
        v-if="elsewhere"
        role="alert"
        data-test="bot-error"
        class="rounded-[5px] border border-red-line bg-red-soft px-2.5 py-2 text-[11.5px] text-text-2"
      >
        {{ elsewhere }}
      </p>
    </div>

    <template v-if="id !== undefined" #meta>
      <Button
        variant="ghost"
        size="sm"
        class="text-red!"
        data-test="bot-remove"
        :disabled="busy || !!automations.readOnly"
        :title="automations.readOnly ? $t('automations.readOnly') : undefined"
        @click="removing = true"
      >
        {{ $t('automations.bot.remove') }}
      </Button>
    </template>
    <template #footer>
      <Button variant="ghost" size="sm" data-test="bot-cancel" @click="bots.closeDialog()">
        {{ $t('automations.bot.cancel') }}
      </Button>
      <span :title="locked ? lockedWhy : undefined" class="inline-flex">
        <Button
          ref="saveButton"
          variant="primary"
          size="sm"
          data-test="bot-save"
          :disabled="busy || locked"
          @click="onSave()"
        >
          {{ id === undefined ? $t('automations.bot.create') : $t('automations.bot.save') }}
        </Button>
      </span>
    </template>
  </Dialog>

  <AutomationDialog
    v-if="routineAsk"
    :routine="routineAsk"
    @routine="onRoutine"
    @close="editingRoutine = null"
  />

  <Dialog
    v-if="removing && row"
    open
    size="md"
    data-dsqa-part="dialog"
    :title="$t('automations.bot.removeTitle', { bot: row.bot.name })"
    describedby="bot-remove-body"
    initial-focus='[data-test="bot-remove-cancel"]'
    @close="removing = false"
  >
    <p id="bot-remove-body" class="text-[12.5px] leading-[18px] text-text-2">
      {{ $t('automations.bot.removeBody') }}
    </p>
    <template #footer>
      <Button variant="ghost" size="sm" data-test="bot-remove-cancel" @click="removing = false">
        {{ $t('automations.bot.cancel') }}
      </Button>
      <Button
        variant="danger"
        size="sm"
        data-test="bot-remove-confirm"
        :disabled="busy"
        @click="onRemove"
      >
        {{ $t('automations.bot.remove') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.bot-form-avatar {
  display: flex;
  width: 30px;
  height: 30px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
  font-size: 13px;
  font-weight: 700;
}
.bot-routines li {
  display: flex;
  height: 34px;
  align-items: center;
  gap: 8px;
}
.bot-routines li + li {
  border-top: 1px solid var(--color-border);
}
</style>
