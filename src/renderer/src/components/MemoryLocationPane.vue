<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { FolderOpen, Loader2, TriangleAlert } from '@lucide/vue'
import SegmentedControl from './ui/SegmentedControl.vue'
import SettingHint from './ui/SettingHint.vue'
import ToggleSwitch from './ui/ToggleSwitch.vue'
import type { CaptureDefaultResult, MemoryLocationConfig } from '../../../preload'
import Button from './ui/Button.vue'
import { useMemoryStore } from '../stores/memory'

/**
 * Settings → Memory (T89): the GLOBAL default for where Harnu stores project
 * memory — `in-project` (default) or a `central` root outside the repo (Drive /
 * Obsidian vault / external disk). Per-project overrides live in the folder menu;
 * this pane sets the app-wide default and offers the assisted batch migration
 * ("move existing memories to the new default"), and the switch that says whether a
 * folder with no switch of its own is captured. design.md §6 "Memory (Settings)".
 */

const { t } = useI18n()

const mode = ref<'in-project' | 'central'>('in-project')
const root = ref('')
/** The config as last persisted — the migration `from` after a save. */
const saved = ref<MemoryLocationConfig>({ mode: 'in-project' })
const loading = ref(true)
const saving = ref(false)
const error = ref<string | null>(null)

/** After a successful save that changed the location, offer the batch move. */
const migrateFrom = ref<MemoryLocationConfig | null>(null)
const migrating = ref(false)
const migrateSummary = ref<string | null>(null)

function toConfig(): MemoryLocationConfig {
  return mode.value === 'central'
    ? { mode: 'central', root: root.value.trim() }
    : { mode: 'in-project' }
}

function sameConfig(a: MemoryLocationConfig, b: MemoryLocationConfig): boolean {
  if (a.mode !== b.mode) return false
  return a.mode === 'central' && b.mode === 'central' ? a.root === b.root : true
}

const dirty = computed(() => !sameConfig(toConfig(), saved.value))
const canSave = computed(
  () =>
    !saving.value && dirty.value && (mode.value === 'in-project' || root.value.trim().length > 0)
)

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const cfg = await window.api.memoryLocationGetGlobal()
    saved.value = cfg
    mode.value = cfg.mode
    root.value = cfg.mode === 'central' ? cfg.root : ''
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function choose(): Promise<void> {
  const { path } = await window.api.dialogOpenDirectory()
  if (path) root.value = path
}

async function save(): Promise<void> {
  if (!canSave.value) return
  saving.value = true
  error.value = null
  migrateSummary.value = null
  const prev = saved.value
  try {
    const res = await window.api.memoryLocationSetGlobal(toConfig())
    if (!res.ok) {
      error.value =
        res.code === 'invalid-root'
          ? t('memoryLocation.invalidRoot')
          : t('memoryLocation.saveFailed')
      return
    }
    saved.value = res.config
    mode.value = res.config.mode
    root.value = res.config.mode === 'central' ? res.config.root : ''
    // Offer to move existing memories only when the location actually changed.
    migrateFrom.value = sameConfig(prev, res.config) ? null : prev
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}

async function migrateAll(): Promise<void> {
  if (!migrateFrom.value || migrating.value) return
  migrating.value = true
  try {
    const res = await window.api.memoryLocationMigrateKnown(migrateFrom.value, saved.value)
    const moved = res.reports.filter((r) => r.code === 'moved').length
    const skipped = res.reports.length - moved
    migrateSummary.value = t('memoryLocation.migrateDone', { moved, skipped })
    migrateFrom.value = null
  } catch (e) {
    migrateSummary.value = e instanceof Error ? e.message : String(e)
  } finally {
    migrating.value = false
  }
}

// ---- Capture sessions by default --------------------------------------------------

const memory = useMemoryStore()
const captureSection = ref<HTMLElement | null>(null)
const captureLoaded = ref(false)
const captureOn = ref(true)
/** A change is in the making: the switch cannot be pressed again. */
const capturing = ref(false)
/** Turning it on is over at once; only turning it off erases. */
const erasing = computed(() => capturing.value && !captureOn.value)
const captureProblem = ref<Extract<CaptureDefaultResult, { ok: false }> | null>(null)
const unreadableFile = computed(() =>
  captureProblem.value?.code === 'switch-unreadable' ? captureProblem.value.file : null
)

/** An IPC call that did not get through is a change that was not saved. */
const asked = (call: Promise<CaptureDefaultResult>): Promise<CaptureDefaultResult> =>
  call.catch(() => ({ ok: false as const, code: 'save-failed' as const }))

function show(res: CaptureDefaultResult): void {
  if (res.ok) captureOn.value = res.enabled
  // Off after a failed erase, and nothing is captured while the file cannot be read.
  else if (res.code !== 'save-failed') captureOn.value = false
  if (!res.ok) captureProblem.value = res
  // An erase from before this pane was opened, or from a build, left text behind.
  else {
    captureProblem.value =
      !res.enabled && res.eraseFailed ? { ok: false, code: 'erase-failed' } : null
  }
}

async function loadCapture(): Promise<void> {
  const res = await asked(window.api.memoryCaptureDefaultGet())
  show(res)
  captureLoaded.value = true
  if (!res.ok || !res.erasing) return
  // Opened over an erase begun earlier: follow it to its end.
  capturing.value = true
  show(await asked(window.api.memoryCaptureDefaultGet(true)))
  capturing.value = false
}
onMounted(loadCapture)

async function setCapture(enabled: boolean): Promise<void> {
  if (capturing.value) return
  const hadFocus = captureSection.value?.contains(document.activeElement)
  capturing.value = true
  captureProblem.value = null
  captureOn.value = enabled
  const res = await asked(window.api.memoryCaptureDefaultSet(enabled))
  show(res)
  if (!res.ok && res.code === 'save-failed') {
    const now = await asked(window.api.memoryCaptureDefaultGet())
    captureOn.value = now.ok ? now.enabled : !enabled
  }
  capturing.value = false
  // The folders with no switch of their own followed the default.
  await memory.reloadSessionDigests()
  await nextTick()
  // A disabled or hidden control drops the keyboard's place; give it back.
  if (hadFocus && document.activeElement === document.body) {
    captureSection.value?.querySelector<HTMLElement>('[role="switch"]')?.focus()
  }
}

const modeOptions = computed(() => [
  { value: 'in-project', label: t('memoryLocation.modeInProject') },
  { value: 'central', label: t('memoryLocation.modeCentral') }
])
</script>

<template>
  <div>
    <p class="text-text-3" style="font-size: 11px; line-height: 1.5; margin-bottom: 16px">
      {{ t('memoryLocation.intro') }}
    </p>

    <p v-if="loading" class="text-text-3" style="font-size: 12px">
      {{ t('memoryLocation.loading') }}
    </p>

    <template v-else>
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
        {{ t('memoryLocation.globalEyebrow') }}
      </div>

      <div class="flex items-center justify-between" style="gap: 12px">
        <span class="text-text-2" style="font-size: 12px">{{ t('memoryLocation.modeLabel') }}</span>
        <SegmentedControl
          v-model="mode"
          :options="modeOptions"
          size="sm"
          :aria-label="t('memoryLocation.modeLabel')"
        />
      </div>
      <SettingHint>
        {{
          mode === 'central' ? t('memoryLocation.centralHint') : t('memoryLocation.inProjectHint')
        }}
      </SettingHint>

      <div v-if="mode === 'central'" style="margin-top: 12px">
        <label
          class="text-text-3"
          style="display: block; font-size: 11px; font-weight: 500; margin-bottom: 6px"
        >
          {{ t('memoryLocation.rootLabel') }}
        </label>
        <div class="flex items-center" style="gap: 8px">
          <input
            v-model="root"
            type="text"
            spellcheck="false"
            autocomplete="off"
            class="w-full border border-border bg-bg font-mono text-text transition focus:border-accent-line focus:outline-none"
            style="padding: 6px 9px; font-size: 12px; border-radius: 5px"
            :placeholder="t('memoryLocation.rootPlaceholder')"
          />
          <button
            type="button"
            class="flex shrink-0 items-center border border-border bg-surface text-text transition hover:bg-surface-2"
            style="padding: 7px 12px; font-size: 12.5px; border-radius: 5px; gap: 6px"
            @click="choose()"
          >
            <FolderOpen :size="13" :stroke-width="1.7" />
            {{ t('memoryLocation.choose') }}
          </button>
        </div>
      </div>

      <div
        v-if="error"
        class="flex items-start border border-red text-warning"
        style="
          gap: 8px;
          padding: 9px 11px;
          margin-top: 12px;
          border-radius: 6px;
          background: var(--color-red-soft);
          font-size: 12px;
        "
      >
        <TriangleAlert :size="14" :stroke-width="1.7" style="margin-top: 1px; flex-shrink: 0" />
        <span>{{ error }}</span>
      </div>

      <div style="margin-top: 14px">
        <Button variant="primary" size="sm" :disabled="!canSave" @click="save()">
          {{ saving ? t('memoryLocation.saving') : t('memoryLocation.save') }}
        </Button>
      </div>

      <!-- Assisted migration after a location change (never silently orphan) -->
      <div
        v-if="migrateFrom"
        class="border border-border bg-bg"
        style="margin-top: 16px; border-radius: 7px; padding: 12px"
      >
        <div class="text-text-2" style="font-size: 12px; font-weight: 500; margin-bottom: 4px">
          {{ t('memoryLocation.migrateAllTitle') }}
        </div>
        <p class="text-text-3" style="font-size: 11px; line-height: 1.5; margin-bottom: 10px">
          {{ t('memoryLocation.migrateAllBody') }}
        </p>
        <button
          type="button"
          class="border border-border bg-surface text-text transition hover:bg-surface-2 disabled:opacity-40"
          style="padding: 7px 14px; font-size: 12.5px; border-radius: 5px"
          :disabled="migrating"
          @click="migrateAll()"
        >
          {{ migrating ? t('memoryLocation.migrating') : t('memoryLocation.migrateAll') }}
        </button>
      </div>

      <p
        v-if="migrateSummary"
        class="text-text-3"
        style="font-size: 11.5px; margin-top: 12px; line-height: 1.5"
      >
        {{ migrateSummary }}
      </p>

      <section v-if="captureLoaded" ref="captureSection" style="margin-top: 22px">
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
          {{ t('memoryLocation.capture.eyebrow') }}
        </div>
        <div class="flex items-center justify-between" style="gap: 12px">
          <span class="text-text-2" style="font-size: 12px">{{
            t('memoryLocation.capture.label')
          }}</span>
          <ToggleSwitch
            :model-value="captureOn"
            :disabled="capturing || unreadableFile !== null"
            :aria-label="t('memoryLocation.capture.label')"
            @update:model-value="setCapture"
          />
        </div>

        <!-- Every note shares one cell, so that changing which shows moves nothing. -->
        <div data-capture-note class="grid">
          <SettingHint
            style="grid-area: 1 / 1"
            :class="{ invisible: erasing || captureProblem !== null }"
          >
            {{ t('memoryLocation.capture.hint', { item: t('folderMenu.sessionDigestsOn') }) }}
            {{ t('memoryLocation.capture.stays') }}
          </SettingHint>
          <p
            role="status"
            class="flex items-center self-start text-text-2"
            :class="{ invisible: !erasing }"
            style="grid-area: 1 / 1; gap: 6px; font-size: 11px; line-height: 1.5; margin-top: 3px"
          >
            <template v-if="erasing">
              <Loader2 :size="12" :stroke-width="1.7" class="shrink-0 animate-spin" />
              {{ t('memoryLocation.capture.working') }}
            </template>
          </p>
          <div
            role="alert"
            class="self-start"
            :class="{ invisible: captureProblem === null }"
            style="grid-area: 1 / 1; font-size: 11px; line-height: 1.5; margin-top: 3px"
          >
            <p class="text-warning" style="overflow-wrap: anywhere">
              <template v-if="unreadableFile !== null">
                {{ t('memoryPane.injection.digestsUnreadable', { file: unreadableFile }) }}
              </template>
              <template v-else-if="captureProblem?.code === 'erase-failed'">
                {{ t('memoryLocation.capture.eraseFailed') }}
              </template>
              <template v-else-if="captureProblem">
                {{ t('memoryLocation.capture.failed') }}
              </template>
            </p>
            <Button
              v-if="captureProblem?.code === 'erase-failed'"
              size="sm"
              style="margin-top: 4px"
              @click="setCapture(false)"
            >
              {{ t('memoryLocation.capture.eraseAgain') }}
            </Button>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>
