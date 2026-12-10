<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { X, ChevronRight } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useUiStore } from '../stores/ui'
import { useSessionsStore } from '../stores/sessions'
import { useClaudeBootStore } from '../stores/claudeBoot'
import { useClientsStore } from '../stores/clients'
import { useFocusTrap } from '../composables/useFocusTrap'
import ClaudeBootForm from './ClaudeBootForm.vue'
import ClientPicker from './ClientPicker.vue'
import SegmentedControl from './ui/SegmentedControl.vue'
import type { ClaudeBootConfig } from '../../../preload'
import type { Posture, ProviderId } from '../../../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'
import {
  clientLaunchFields,
  preselectClient,
  readLastClients,
  rememberClient
} from '../lib/client-choice'

/**
 * New session launch dialog (design.md §6 — New session). Clicking "+ New
 * session" opens this instead of spawning immediately: a small confirm modal
 * (Cancel / Start) with an **Advanced** disclosure that reveals the full
 * `ClaudeBootForm` (scope `session`). Whatever the user sets here is a one-shot
 * launch override layered on top of the global + per-folder Claude Boot config
 * (session wins) — passed to `createNewSession` and forwarded to the spawn, not
 * persisted. Start is default-focused so Enter launches.
 *
 * T545 D4: with two or more enabled clients, a "Run with" row picks the client; another client's
 * Advanced section offers only the launch options its manifest names (D-10).
 */

/** The effort levels offered to a client that takes one (Claude's form lists the same five). */
const CLIENT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

const ui = useUiStore()
const sessions = useSessionsStore()
const boot = useClaudeBootStore()
const clients = useClientsStore()
const { t } = useI18n()

const isOpen = computed(() => ui.dialog === 'newSession')
const folderPath = computed(() => ui.newSessionPath ?? '')
const folderName = computed(() => {
  const p = folderPath.value.replace(/[/\\]+$/, '')
  return p.split(/[/\\]/).pop() || p
})

const config = ref<ClaudeBootConfig>({})
// Resolved global ⊕ folder config this session inherits — shown as the
// effective pre-fill in the form (not stored on the session). Read main-side
// (single source of truth — T57 #2) and kept reactive (T57 #4).
const inherited = ref<ClaudeBootConfig>({})
const advancedOpen = ref(false)

// ── Client choice (T545 D4) ────────────────────────────────────────────────────────────────────
const provider = ref<ProviderId>(DEFAULT_SESSION_PROVIDER)
const showPicker = computed(() => clients.enabledClients.length >= 2)
const isDefaultClient = computed(() => provider.value === DEFAULT_SESSION_PROVIDER)
const clientName = computed(() => clients.infoFor(provider.value)?.displayName ?? provider.value)
const launchFields = computed(() => clientLaunchFields(clients.gatesFor(provider.value)))
const pickerRef = ref<InstanceType<typeof ClientPicker> | null>(null)

/** Another client's one-shot launch options: only what its manifest names. */
const clientModel = ref('')
const clientEffort = ref<string | number | boolean | undefined>(undefined)
const clientPosture = ref<string | number | boolean | undefined>(undefined)
const effortOptions = CLIENT_EFFORTS.map((e) => ({ value: e, label: e }))
const postureOptions = computed(() =>
  launchFields.value.postures.map((p) => ({ value: p, label: t(`clients.posture.${p}`) }))
)
const modelSuggestions = computed(() =>
  Array.isArray(launchFields.value.model) ? launchFields.value.model : []
)

function resetClientLaunch(): void {
  clientModel.value = ''
  clientEffort.value = undefined
  clientPosture.value = undefined
}
watch(provider, resetClientLaunch)

/** The override another client launches with: model, effort and posture, nothing else. */
function clientOverride(): ClaudeBootConfig {
  const model = clientModel.value.trim()
  const effort = typeof clientEffort.value === 'string' ? clientEffort.value : undefined
  const posture = launchFields.value.postures.find((p) => p === clientPosture.value) as
    Posture | undefined
  return {
    ...(model ? { model } : {}),
    ...(launchFields.value.effort && effort ? { effort } : {}),
    ...(posture ? { permissionMode: posture } : {})
  }
}

async function preselect(path: string): Promise<void> {
  if (!showPicker.value) {
    provider.value = DEFAULT_SESSION_PROVIDER
    return
  }
  const pickable = clients.enabledClients
    .filter((c) => c.installed !== false)
    .map((c) => c.provider)
  const folderDefault = (await boot.getFolder(path)).client
  provider.value = preselectClient(path, pickable, readLastClients(), folderDefault)
}

// A probe can answer after the dialog opened: move off a client it found not installed.
watch(
  () => clients.infoFor(provider.value)?.installed,
  (installed) => {
    if (installed === false && isOpen.value) void preselect(folderPath.value)
  }
)

async function refreshInherited(): Promise<void> {
  inherited.value = await boot.getResolved(folderPath.value)
}

async function start(): Promise<void> {
  const path = folderPath.value
  const chosen = provider.value
  const picked = showPicker.value
  const override = isDefaultClient.value ? config.value : clientOverride()
  ui.closeDialog()
  // Closing hands focus back to where it was when the dialog opened — often the terminal of the session on screen
  // (a strip `+` menu gives it back there before opening this dialog). Focus landing inside a terminal selects its
  // session, so selecting the new one first would be undone right away. Launch once the focus is back.
  await nextTick()
  if (!path) return
  if (picked) rememberClient(path, chosen)
  if (chosen === DEFAULT_SESSION_PROVIDER) sessions.createNewSession(path, override)
  else sessions.createNewSession(path, override, undefined, { provider: chosen })
}

/** The client menu shows whether each client is installed; main runs the version check. */
function probeUnknownClients(): void {
  for (const c of clients.infos) if (c.installed === null) void clients.probe(c.provider)
}

function cancel(): void {
  ui.closeDialog()
}

const dialogRef = ref<HTMLElement | null>(null)
const startButtonRef = ref<HTMLElement | null>(null)
useFocusTrap({ active: isOpen, containerRef: dialogRef, initialFocusRef: startButtonRef })

function onBackdropMousedown(e: MouseEvent): void {
  if (e.target === e.currentTarget) cancel()
}
function onKeydown(e: KeyboardEvent): void {
  if (!isOpen.value) return
  if (e.key === 'Escape') {
    e.stopPropagation()
    // An open client menu closes first; the dialog stays.
    if (pickerRef.value?.closeMenu()) return
    cancel()
  }
}

watch(isOpen, async (open) => {
  if (open) {
    // Reset to a clean launch every time the dialog opens.
    config.value = {}
    advancedOpen.value = false
    resetClientLaunch()
    await Promise.all([refreshInherited(), preselect(folderPath.value)])
    window.addEventListener('keydown', onKeydown, true)
  } else {
    window.removeEventListener('keydown', onKeydown, true)
  }
})

// Live inheritance (T57 #4): re-resolve global ⊕ folder when the global config
// changes in-app while the dialog is open, so the inherited pre-fill stays fresh.
watch(
  () => boot.global,
  () => {
    if (isOpen.value) void refreshInherited()
  },
  { deep: true }
)

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="isOpen"
      class="anim-overlay-fade app-no-drag fixed inset-0 flex items-center justify-center"
      style="background: rgba(0, 0, 0, 0.55); z-index: 60"
      role="presentation"
      @mousedown="onBackdropMousedown"
    >
      <div
        ref="dialogRef"
        class="anim-fade-in-scale flex flex-col border border-border-2 bg-surface text-text"
        style="
          width: min(540px, 90vw);
          max-height: 84vh;
          border-radius: 9px;
          box-shadow: var(--shadow-pop);
        "
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-session-dialog-title"
        @mousedown.stop
      >
        <!-- Header -->
        <header
          class="flex shrink-0 items-start justify-between border-b border-border"
          style="padding: 14px 18px 10px"
        >
          <div style="min-width: 0">
            <h2
              id="new-session-dialog-title"
              class="text-text"
              style="font-size: 13.5px; line-height: 20px; font-weight: 600"
            >
              {{ t('newSession.title') }}
            </h2>
            <div
              class="truncate font-mono text-text-4"
              style="font-size: 11px; margin-top: 2px"
              :title="folderPath"
            >
              {{ folderName }}
            </div>
          </div>
          <button
            class="flex shrink-0 items-center justify-center rounded text-text-3 transition hover:bg-surface-2 hover:text-text"
            style="width: 24px; height: 24px; margin-left: 12px"
            type="button"
            :aria-label="t('newSession.cancel')"
            @click="cancel()"
          >
            <X :size="14" :stroke-width="1.5" />
          </button>
        </header>

        <!-- Body -->
        <div class="scrollable flex-1 overflow-y-auto" style="padding: 14px 18px">
          <ClientPicker
            v-if="showPicker"
            ref="pickerRef"
            v-model="provider"
            :enabled="clients.enabledClients"
            :all="clients.infos"
            @menu-open="probeUnknownClients()"
          />
          <p class="text-text-3" style="font-size: 12px; line-height: 1.5; margin-bottom: 14px">
            {{
              showPicker
                ? t('newSession.introClient', { client: clientName, folder: folderName })
                : t('newSession.intro', { folder: folderName })
            }}
          </p>

          <!-- Advanced disclosure -->
          <button
            type="button"
            data-test="new-session-advanced"
            class="flex w-full items-center text-left text-text-2 transition hover:text-text"
            style="gap: 7px; font-size: 12px; font-weight: 500"
            :aria-expanded="advancedOpen"
            @click="advancedOpen = !advancedOpen"
          >
            <ChevronRight
              :size="13"
              :stroke-width="1.8"
              class="shrink-0 transition-transform"
              :style="{
                transform: advancedOpen ? 'rotate(90deg)' : 'rotate(0deg)',
                transitionDuration: 'var(--dur)',
                transitionTimingFunction: 'var(--ease)'
              }"
            />
            <span>{{ t('newSession.advanced') }}</span>
          </button>

          <div
            v-if="advancedOpen && isDefaultClient"
            data-test="claude-boot-form"
            style="margin-top: 14px"
          >
            <ClaudeBootForm v-model="config" :inherited="inherited" scope="session" />
          </div>
          <div
            v-else-if="advancedOpen"
            data-test="client-launch"
            class="flex flex-col"
            style="margin-top: 14px; gap: 12px"
          >
            <div class="flex flex-col" style="gap: 5px">
              <label for="client-launch-model" class="text-text-2" style="font-size: 12px">{{
                t('clients.launch.model')
              }}</label>
              <input
                id="client-launch-model"
                v-model="clientModel"
                data-test="client-model"
                type="text"
                spellcheck="false"
                :list="modelSuggestions.length ? 'client-launch-models' : undefined"
                class="w-full border border-border bg-bg font-mono text-text transition focus:border-accent-line focus:outline-none"
                style="padding: 6px 9px; font-size: 12px; border-radius: 5px"
                :placeholder="t('clients.launch.modelPlaceholder')"
              />
              <datalist v-if="modelSuggestions.length" id="client-launch-models">
                <option v-for="m in modelSuggestions" :key="m" :value="m" />
              </datalist>
            </div>
            <div v-if="launchFields.effort" class="flex flex-col" style="gap: 5px">
              <span class="text-text-2" style="font-size: 12px">{{
                t('clients.launch.effort')
              }}</span>
              <SegmentedControl
                v-model="clientEffort"
                data-test="client-effort"
                :options="effortOptions"
                size="sm"
                allow-default
                :default-label="t('clients.launch.default')"
                :aria-label="t('clients.launch.effort')"
              />
            </div>
            <div v-if="postureOptions.length" class="flex flex-col" style="gap: 5px">
              <span class="text-text-2" style="font-size: 12px">{{
                t('clients.launch.posture')
              }}</span>
              <SegmentedControl
                v-model="clientPosture"
                data-test="client-posture"
                :options="postureOptions"
                size="sm"
                allow-default
                :default-label="t('clients.launch.default')"
                :aria-label="t('clients.launch.posture')"
              />
            </div>
          </div>
        </div>

        <!-- Footer -->
        <footer
          class="flex shrink-0 items-center justify-end border-t border-border"
          style="padding: 12px 18px; gap: 8px"
        >
          <button
            type="button"
            class="border border-border bg-transparent text-text-2 transition hover:text-text"
            style="padding: 7px 14px; font-size: 12.5px; border-radius: 5px; height: 28px"
            @click="cancel()"
          >
            {{ t('newSession.cancel') }}
          </button>
          <button
            ref="startButtonRef"
            type="button"
            class="bg-accent text-accent-ink transition"
            style="
              padding: 7px 16px;
              font-size: 12.5px;
              font-weight: 500;
              border-radius: 5px;
              height: 28px;
              border: none;
            "
            @click="start()"
          >
            {{ t('newSession.start') }}
          </button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
