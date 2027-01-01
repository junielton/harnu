<script setup lang="ts">
import { computed, onMounted, reactive } from 'vue'
import { useI18n } from 'vue-i18n'
import { TriangleAlert, Server } from '@lucide/vue'
import LaunchChoiceLine from './LaunchChoiceLine.vue'
import SegmentedControl from './ui/SegmentedControl.vue'
import { useClaudeBootStore } from '../stores/claudeBoot'
import { useClientsStore } from '../stores/clients'
import { useUiStore } from '../stores/ui'
import type { ProviderId } from '../../../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'
import {
  catalogRows,
  choiceLine,
  visibleLaunchSections,
  type ChoiceLine,
  type LaunchRow,
  type LaunchSection
} from '../../../shared/client-settings'

/**
 * A client's launch-options form (design.md §6 — Claude Boot; T545 D5, spec §5.13). Generic: it
 * renders the launch catalog the client declares (`ClientInfo.settings.launch`), minus every field
 * the client's manifest says it cannot honour. A field the client does not declare is hidden, never
 * shown disabled. Claude's catalog is the form this component was before D5, unchanged.
 *
 * Controlled component: it renders `modelValue` and emits a fresh, pruned config on every change.
 * Used in every scope — the global Settings → Startup tab, the per-folder dialog and the New session
 * dialog — with `scope` only changing copy (folder fields read as "inherit global", global fields as
 * "<client> default"). No persistence here: the parent owns the IPC write, and the argv is built in
 * the main process. The reserved-flags list is read from the catalog only for the live extra-args
 * warning; main strips them authoritatively.
 */

type Values = Record<string, unknown>

const props = defineProps<{
  provider: ProviderId
  modelValue: Values
  scope: 'global' | 'folder' | 'session'
  /**
   * Resolved config from the levels ABOVE this one (global for a folder; global
   * ⊕ folder for a session; nothing for global). Shown as the effective value on
   * un-overridden fields so the user SEES what they inherit — without it being
   * stored at this level. Live inheritance: storage stays the per-level delta.
   */
  inherited?: Values
}>()
const emit = defineEmits<{ (e: 'update:modelValue', value: Values): void }>()

const { t } = useI18n()
const boot = useClaudeBootStore()
const clients = useClientsStore()
const ui = useUiStore()

// The provider picker + badge read the global endpoint registry. Idempotent —
// `init()` guards on `started`, so this is a no-op when a parent already loaded.
onMounted(() => void boot.init())

const isDefaultClient = computed(() => props.provider === DEFAULT_SESSION_PROVIDER)
const clientName = computed(() => clients.infoFor(props.provider)?.displayName ?? props.provider)
/** The list answered without this client, or did not answer: say so instead of an empty form. */
const unavailable = computed(
  () => !clients.infoFor(props.provider)?.settings && (clients.loaded || clients.failed)
)
const catalog = computed(() => clients.infoFor(props.provider)?.settings?.launch ?? null)
const SECTIONS = computed<LaunchSection[]>(() => {
  const settings = clients.infoFor(props.provider)?.settings
  return settings ? visibleLaunchSections(settings, clients.gatesFor(props.provider)) : []
})
const ACCUMULATE = computed(
  () => new Set(SECTIONS.value.flatMap((s) => s.rows.filter((r) => r.accumulate).map((r) => r.key)))
)
const DENYLISTED = computed(() => new Set(catalog.value?.reservedFlags ?? []))

// ── value plumbing ──────────────────────────────────────────────────────────
function update(patch: Partial<Values>): void {
  const next: Values = { ...props.modelValue, ...patch }
  for (const k of Object.keys(next) as string[]) {
    const v = next[k]
    if (v === undefined || v === null) delete next[k]
    else if (typeof v === 'string' && v === '') delete next[k]
    else if (Array.isArray(v) && v.length === 0) delete next[k]
  }
  emit('update:modelValue', next)
}

function strVal(key: string): string {
  const v = props.modelValue[key]
  return typeof v === 'string' ? v : ''
}
function boolVal(key: string): boolean | undefined {
  const v = props.modelValue[key]
  return typeof v === 'boolean' ? v : undefined
}

// List fields keep a local text buffer so blank lines while typing don't get
// eaten; the committed model value is the cleaned array.
const listText = reactive<Record<string, string>>({})
function listVal(key: string): string {
  if (key in listText) return listText[key as string]
  const v = props.modelValue[key]
  return Array.isArray(v) ? v.join('\n') : ''
}
function onListInput(key: string, text: string): void {
  listText[key as string] = text
  const cleaned = text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  update({ [key]: cleaned.length ? cleaned : undefined })
}

// Tri-state helpers for booleans. Only the global scope has nothing to inherit
// from — folder and session both layer on top of it, so their neutral = inherit.
const triNeutralLabel = computed(() =>
  props.scope === 'global' ? t('claudeBoot.tri.default') : t('claudeBoot.tri.inherit')
)
const introText = computed(() => {
  if (props.scope === 'folder') return t('claudeBoot.folderIntro')
  if (props.scope === 'session') return t('claudeBoot.sessionIntro')
  return isDefaultClient.value
    ? t('claudeBoot.globalIntro')
    : t('clientLaunch.globalIntro', { client: clientName.value })
})
const fieldPlaceholder = computed(() => {
  if (props.scope !== 'global') return t('claudeBoot.inheritPlaceholder')
  return isDefaultClient.value
    ? t('claudeBoot.unsetPlaceholder')
    : t('clientLaunch.unsetPlaceholder', { client: clientName.value })
})

const linesOf = (rows: LaunchRow[]): ChoiceLine[] =>
  rows.flatMap((r) => choiceLine(r, props.modelValue, props.inherited) ?? [])
/** The lines of rows that are not shown, such as a posture before the client was probed. */
const hiddenLines = computed(() => {
  const shown = new Set(SECTIONS.value.flatMap((s) => s.rows).map((r) => r.key))
  return catalog.value ? linesOf(catalogRows(catalog.value).filter((r) => !shown.has(r.key))) : []
})

// Inherited (effective-from-above) values, surfaced on un-overridden fields.
const inh = computed<Values>(() => props.inherited ?? {})
function inheritedStr(key: string): string {
  const v = inh.value[key]
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.join(', ')
  return ''
}
function inheritedBool(key: string): boolean | undefined {
  const v = inh.value[key]
  return typeof v === 'boolean' ? v : undefined
}
/** Placeholder for a text/list field: the inherited value (if any) wins. */
function placeholderFor(key: string): string {
  const i = inheritedStr(key)
  if (!strVal(key) && i) return t('claudeBoot.inheritedHint', { value: i })
  return fieldPlaceholder.value
}

// Additive-field note (T57 #1): when an accumulate field has an inherited value,
// show a persistent note that this scope's value is ADDED to it (not replaced) —
// so the semantics stay visible even after the user starts typing (the placeholder
// disappears). Text fields concat, list fields union.
function accumulateNote(key: string): string {
  if (!inheritedStr(key)) return ''
  if (!ACCUMULATE.value.has(key)) return ''
  const row = rowFor(key)
  if (row?.type === 'list') return t('claudeBoot.unionNote')
  return t('claudeBoot.appendNote')
}
// Per-field SegmentedControl options, memoized so labels aren't re-translated and
// fresh arrays aren't allocated on every render. Recomputes only when the boot
// config changes — which is also when the inherited-value tooltip needs to update.
// `title` carries the old per-pill "Inherited: <value>" hover hint.
type SegOpt = {
  value: boolean | string
  label: string
  mono?: boolean
  danger?: boolean
  markInherited?: boolean
  title?: string
}
const fieldSegOptions = computed<Record<string, SegOpt[]>>(() => {
  const map: Record<string, SegOpt[]> = {}
  for (const sec of SECTIONS.value) {
    for (const f of sec.rows) {
      if (f.type === 'bool') {
        const overridden = boolVal(f.key) !== undefined
        const inh = inheritedBool(f.key)
        const titleFor = (val: boolean): string | undefined =>
          !overridden && inh === val
            ? t('claudeBoot.inheritedHint', {
                value: val ? t('claudeBoot.tri.on') : t('claudeBoot.tri.off')
              })
            : undefined
        const opts: SegOpt[] = [
          { value: true, label: t('claudeBoot.tri.on'), danger: f.danger, title: titleFor(true) }
        ]
        if (f.negatable || props.scope !== 'global') {
          opts.push({ value: false, label: t('claudeBoot.tri.off'), title: titleFor(false) })
        }
        map[f.key] = opts
      } else if (f.type === 'select') {
        const set = strVal(f.key)
        const inh = inheritedStr(f.key)
        map[f.key] = (f.options ?? []).map((opt) => ({
          value: opt.value,
          label: opt.labelKey ? t(opt.labelKey) : opt.value,
          ...(opt.labelKey ? {} : { mono: true }),
          ...(opt.danger ? { danger: true } : {}),
          ...(opt.riskKey ? { markInherited: true } : {}),
          title:
            !set && inh === opt.value
              ? t('claudeBoot.inheritedHint', { value: opt.labelKey ? t(opt.labelKey) : opt.value })
              : undefined
        }))
      }
    }
  }
  return map
})

function setBool(key: string, v: boolean | undefined): void {
  update({ [key]: v })
}

// Select (effort / permissionMode) — neutral + the concrete values.
function setSelect(key: string, v: string | undefined): void {
  update({ [key]: v })
}

// extraArgs live warning: which denylisted flags would be stripped.
const droppedExtra = computed<string[]>(() => {
  const extra = SECTIONS.value.flatMap((sec) => sec.rows).find((r) => r.type === 'extra')
  const raw = extra ? strVal(extra.key) : ''
  if (!raw.trim()) return []
  const out: string[] = []
  for (const tok of raw.split(/\s+/)) {
    const flag = tok.split('=')[0]
    if (DENYLISTED.value.has(flag)) out.push(flag)
  }
  return [...new Set(out)]
})

// ── provider (custom endpoint) ──────────────────────────────────────────────
// The endpoints list is global; this picker only references one by id. The
// neutral pill is "Anthropic default" (absence of a provider). An effective
// non-default provider (override here OR inherited) flips the Model control to
// free-text — the opus/sonnet/haiku/fable aliases don't map to a local id (D5).
const endpoints = computed(() => boot.endpoints)
const effectiveProvider = computed(() => strVal('provider') || inheritedStr('provider'))
const usingCustomProvider = computed(() => effectiveProvider.value !== '')

// Provider options for the shared <SegmentedControl> — each endpoint pill carries
// the Server icon + its base URL as the hover title.
const providerSegOptions = computed(() =>
  endpoints.value.map((ep) => ({ value: ep.id, label: ep.name, icon: Server, title: ep.baseUrl }))
)

function setProvider(id: string | undefined): void {
  update({ provider: id })
}
function manageEndpoints(): void {
  // Jump to the global Endpoints registry editor (Settings → Endpoints).
  ui.openSettings('endpoints')
}

function rowFor(key: string): LaunchRow | undefined {
  for (const sec of SECTIONS.value) for (const r of sec.rows) if (r.key === key) return r
  return undefined
}
function label(f: LaunchRow): string {
  return t(f.labelKey)
}
function hint(f: LaunchRow): string {
  return f.hintKey ? t(f.hintKey) : ''
}
const eyebrowText = (k: string): string =>
  t(`${catalog.value?.eyebrowPrefix ?? 'claudeBoot.sections'}.${k}`)
</script>

<template>
  <div>
    <!-- "applies to new sessions" note -->
    <p
      :class="unavailable ? 'text-warning' : 'text-text-3'"
      style="font-size: 11px; line-height: 1.5; margin-bottom: 14px"
    >
      {{ unavailable ? t('clientLaunch.unavailable') : introText }}
    </p>

    <LaunchChoiceLine
      v-for="line in hiddenLines"
      :key="line.key"
      :line="line"
      :client="clientName"
      style="margin-bottom: 14px"
    />

    <!-- Provider (custom Anthropic-compatible endpoint) -->
    <section v-if="catalog?.endpoints" style="margin-bottom: 18px">
      <div
        class="text-text-3"
        style="
          font-size: 11px;
          font-weight: 500;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          margin-bottom: 10px;
        "
      >
        {{ eyebrowText('provider') }}
      </div>
      <div class="text-text-2" style="font-size: 12px">{{ t('claudeBoot.provider.label') }}</div>
      <div class="text-text-3" style="font-size: 11px; line-height: 1.5; margin: 3px 0 7px">
        {{ t('claudeBoot.provider.hint') }}
      </div>
      <SegmentedControl
        :options="providerSegOptions"
        :model-value="strVal('provider') || undefined"
        :inherited-value="inheritedStr('provider') || undefined"
        allow-default
        :default-label="t('claudeBoot.provider.anthropic')"
        size="sm"
        :aria-label="t('claudeBoot.provider.label')"
        @update:model-value="setProvider($event as string | undefined)"
      >
        <template #trailing>
          <button
            type="button"
            class="border border-border text-text-3 transition hover:bg-surface-2 hover:text-text-2"
            style="padding: 0 9px; font-size: 11.5px; border-radius: 5px; height: 26px"
            @click="manageEndpoints()"
          >
            {{ t('claudeBoot.provider.manage') }}
          </button>
        </template>
      </SegmentedControl>
      <p
        v-if="usingCustomProvider"
        class="text-warning"
        style="font-size: 11px; line-height: 1.5; margin-top: 8px"
      >
        {{ t('claudeBoot.provider.localNote') }}
      </p>
    </section>

    <section
      v-for="sec in SECTIONS"
      :key="sec.eyebrow"
      :style="{ marginBottom: '18px' }"
      :class="sec.eyebrow === 'danger' ? 'rounded' : ''"
    >
      <div
        :class="sec.eyebrow === 'danger' ? 'text-red' : 'text-text-3'"
        style="
          font-size: 11px;
          font-weight: 500;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          margin-bottom: 10px;
        "
      >
        {{ eyebrowText(sec.eyebrow) }}
      </div>

      <div v-for="f in sec.rows" :key="f.key" style="margin-bottom: 14px">
        <!-- boolean (tri-state) — label/hint left, segmented right -->
        <div v-if="f.type === 'bool'" class="flex items-start justify-between" style="gap: 12px">
          <div style="flex: 1; min-width: 0">
            <div :class="f.danger ? 'text-red' : 'text-text-2'" style="font-size: 12px">
              {{ label(f) }}
            </div>
            <div
              :class="f.danger ? 'text-warning' : 'text-text-3'"
              style="font-size: 11px; line-height: 1.5; margin-top: 3px"
            >
              {{ hint(f) }}
            </div>
          </div>
          <SegmentedControl
            class="shrink-0"
            :options="fieldSegOptions[f.key]"
            :model-value="boolVal(f.key)"
            :inherited-value="inheritedBool(f.key)"
            allow-default
            :default-label="triNeutralLabel"
            size="sm"
            :aria-label="label(f)"
            @update:model-value="setBool(f.key, $event as boolean | undefined)"
          />
        </div>

        <!-- model under a custom provider → free-text id (the aliases don't map) -->
        <template v-if="f.normalized === 'model' && usingCustomProvider">
          <label class="text-text-2" style="font-size: 12px">{{ label(f) }}</label>
          <div class="text-text-3" style="font-size: 11px; line-height: 1.5; margin: 3px 0 6px">
            {{ t('claudeBoot.provider.modelHint') }}
          </div>
          <input
            :value="strVal(f.key)"
            type="text"
            spellcheck="false"
            class="w-full border border-border bg-bg font-mono text-text transition focus:border-accent-line focus:outline-none"
            style="padding: 6px 9px; font-size: 12px; border-radius: 5px"
            :placeholder="t('claudeBoot.provider.modelPlaceholder')"
            @input="update({ [f.key]: ($event.target as HTMLInputElement).value })"
          />
        </template>

        <!-- select (effort / permissionMode) — stacked, wrapped option pills -->
        <template v-else-if="f.type === 'select'">
          <div class="text-text-2" style="font-size: 12px">{{ label(f) }}</div>
          <div class="text-text-3" style="font-size: 11px; line-height: 1.5; margin: 3px 0 7px">
            {{ hint(f) }}
          </div>
          <SegmentedControl
            :options="fieldSegOptions[f.key]"
            :model-value="strVal(f.key) || undefined"
            :inherited-value="inheritedStr(f.key) || undefined"
            allow-default
            :default-label="triNeutralLabel"
            size="sm"
            :aria-label="label(f)"
            @update:model-value="setSelect(f.key, $event as string | undefined)"
          />
          <LaunchChoiceLine
            v-for="line in linesOf([f])"
            :key="line.key"
            :line="line"
            :client="clientName"
            style="margin-top: 6px"
          />
        </template>

        <!-- text (single line, optional suggestions) -->
        <template v-else-if="f.type === 'text'">
          <label class="text-text-2" style="font-size: 12px">{{ label(f) }}</label>
          <div class="text-text-3" style="font-size: 11px; line-height: 1.5; margin: 3px 0 6px">
            {{ hint(f) }}
          </div>
          <input
            :value="strVal(f.key)"
            :list="f.suggestions ? `cb-sugg-${f.key}` : undefined"
            type="text"
            spellcheck="false"
            class="w-full border border-border bg-bg font-mono text-text transition focus:border-accent-line focus:outline-none"
            style="padding: 6px 9px; font-size: 12px; border-radius: 5px"
            :placeholder="placeholderFor(f.key)"
            @input="update({ [f.key]: ($event.target as HTMLInputElement).value })"
          />
          <datalist v-if="f.suggestions" :id="`cb-sugg-${f.key}`">
            <option v-for="s in f.suggestions" :key="s" :value="s" />
          </datalist>
        </template>

        <!-- textarea (multiline) -->
        <template v-else-if="f.type === 'textarea'">
          <label class="text-text-2" style="font-size: 12px">{{ label(f) }}</label>
          <div class="text-text-3" style="font-size: 11px; line-height: 1.5; margin: 3px 0 6px">
            {{ hint(f) }}
          </div>
          <textarea
            :value="strVal(f.key)"
            rows="3"
            spellcheck="false"
            class="scrollable w-full resize-y border border-border bg-bg text-text transition focus:border-accent-line focus:outline-none"
            style="padding: 6px 9px; font-size: 12px; border-radius: 5px; line-height: 1.5"
            :placeholder="placeholderFor(f.key)"
            @input="update({ [f.key]: ($event.target as HTMLTextAreaElement).value })"
          />
          <div
            v-if="accumulateNote(f.key)"
            class="text-text-3"
            style="font-size: 11px; line-height: 1.5; margin-top: 5px"
          >
            {{ accumulateNote(f.key) }}
          </div>
        </template>

        <!-- list (one entry per line) -->
        <template v-else-if="f.type === 'list'">
          <label class="text-text-2" style="font-size: 12px">{{ label(f) }}</label>
          <div class="text-text-3" style="font-size: 11px; line-height: 1.5; margin: 3px 0 6px">
            {{ hint(f) }}
          </div>
          <textarea
            :value="listVal(f.key)"
            rows="2"
            spellcheck="false"
            class="scrollable w-full resize-y border border-border bg-bg font-mono text-text transition focus:border-accent-line focus:outline-none"
            style="padding: 6px 9px; font-size: 12px; border-radius: 5px; line-height: 1.6"
            :placeholder="
              inheritedStr(f.key)
                ? t('claudeBoot.inheritedHint', { value: inheritedStr(f.key) })
                : t('claudeBoot.listPlaceholder')
            "
            @input="onListInput(f.key, ($event.target as HTMLTextAreaElement).value)"
          />
          <div
            v-if="accumulateNote(f.key)"
            class="text-text-3"
            style="font-size: 11px; line-height: 1.5; margin-top: 5px"
          >
            {{ accumulateNote(f.key) }}
          </div>
        </template>

        <!-- extraArgs escape hatch -->
        <template v-else-if="f.type === 'extra'">
          <label class="text-text-2" style="font-size: 12px">{{ label(f) }}</label>
          <div class="text-text-3" style="font-size: 11px; line-height: 1.5; margin: 3px 0 6px">
            {{ hint(f) }}
          </div>
          <input
            :value="strVal(f.key)"
            type="text"
            spellcheck="false"
            class="w-full border border-border bg-bg font-mono text-text transition focus:border-accent-line focus:outline-none"
            style="padding: 6px 9px; font-size: 12px; border-radius: 5px"
            :placeholder="t('claudeBoot.extraArgsPlaceholder')"
            @input="update({ [f.key]: ($event.target as HTMLInputElement).value })"
          />
          <div
            v-if="droppedExtra.length"
            class="flex items-start text-warning"
            style="gap: 6px; font-size: 11px; line-height: 1.5; margin-top: 6px"
          >
            <TriangleAlert
              :size="13"
              :stroke-width="1.7"
              class="shrink-0"
              style="margin-top: 1px"
            />
            <span>{{ t('claudeBoot.extraArgsDropped', { flags: droppedExtra.join(', ') }) }}</span>
          </div>
        </template>
      </div>
    </section>
  </div>
</template>
