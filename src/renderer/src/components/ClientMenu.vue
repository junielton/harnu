<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Copy } from '@lucide/vue'
import type { ClientInfo } from '../../../shared/agent-adapter'
import { unmanagedClientList } from '../lib/unmanaged-clients'
import { unsupportedText } from '../lib/client-choice'
import UnmanagedBadge from './UnmanagedBadge.vue'
import { useUiStore } from '../stores/ui'

/**
 * The client menu (T545 D4, design.md §6 "Client menu"), opened by the client picker's "+". Three
 * groups: the clients the operator can run, the supported ones with no CLI on this machine (with
 * their install command to copy; Harnu never runs it), and the CLIs the terminal-only tier knows
 * (only while "Show other agent CLIs as Unmanaged" is on). It runs no process itself; the dialog
 * that opens it asks main to check the clients not known to be installed (a version check only).
 */

const props = defineProps<{
  clients: ClientInfo[]
  /** The element that opened the menu: a press on it is the toggle's, not an outside click. */
  anchor?: HTMLElement | null
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()

const rootRef = ref<HTMLElement | null>(null)

// A client that is off but installed shows here too, with Turn on. One not checked yet is never
// called installed: it waits in its own short list until the probe the menu started answers.
const runsHere = computed(() => props.clients.filter((c) => !c.unsupportedHere))
const installed = computed(() => runsHere.value.filter((c) => c.installed === true))
const checking = computed(() => runsHere.value.filter((c) => c.installed === null))
const notInstalled = computed(() => runsHere.value.filter((c) => c.installed === false))
const unsupported = computed(() => props.clients.filter((c) => c.unsupportedHere))
const unmanaged = computed(() => unmanagedClientList(props.clients, t))

/** An installed client that is off is turned on in Settings → Clients (it applies after a restart). */
function turnOn(): void {
  emit('close')
  useUiStore().openSettings('clients')
}

async function copyInstall(command: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(command)
  } catch (err) {
    console.warn('[clients] copy failed', err)
  }
}

function onMousedown(e: MouseEvent): void {
  const target = e.target as Node | null
  if (!target) return
  if (rootRef.value?.contains(target) || props.anchor?.contains(target)) return
  emit('close')
}

/** Gap between the "+" and the menu, and the margin the menu keeps from the window's edges. */
const GAP = 4
const EDGE = 8
const place = ref({ top: '0px', left: '0px' })

/**
 * Place the menu 4px under the "+", its left edge on the button's; above it when it does not fit
 * below; always 8px inside the window. It is teleported to `body` and `fixed`, so a dialog's
 * scrolling body never clips it (design.md §6 "Client menu").
 */
function position(): void {
  const anchor = props.anchor
  const menu = rootRef.value
  if (!anchor || !menu) return
  const a = anchor.getBoundingClientRect()
  const m = menu.getBoundingClientRect()
  const below = a.bottom + GAP
  const fitsBelow = below + m.height <= window.innerHeight - EDGE
  const top = fitsBelow ? below : Math.max(EDGE, a.top - GAP - m.height)
  const left = Math.max(EDGE, Math.min(a.left, window.innerWidth - EDGE - m.width))
  place.value = { top: `${top}px`, left: `${left}px` }
}

onMounted(async () => {
  window.addEventListener('mousedown', onMousedown, true)
  window.addEventListener('resize', position)
  window.addEventListener('scroll', position, true)
  await nextTick()
  position()
})
onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onMousedown, true)
  window.removeEventListener('resize', position)
  window.removeEventListener('scroll', position, true)
})
</script>

<template>
  <Teleport to="body">
    <div
      ref="rootRef"
      data-test="client-menu"
      class="anim-fade-in-scale scrollable fixed overflow-y-auto border border-border-2 bg-surface"
      :style="{ top: place.top, left: place.left }"
      style="
        min-width: 240px;
        max-width: 360px;
        max-height: calc(100vh - 16px);
        padding: 4px;
        border-radius: 6px;
        box-shadow: var(--shadow-pop);
        z-index: var(--z-palette);
        transform-origin: top left;
      "
      role="dialog"
      :aria-label="t('clients.menu.label')"
    >
      <section v-if="checking.length" data-group="checking">
        <div
          v-for="c in checking"
          :key="c.provider"
          class="flex items-center text-[12px] text-text-2"
          style="gap: 6px; padding: 6px 8px"
        >
          <span class="truncate">{{ c.displayName }}</span>
          <span
            v-if="c.experimental"
            class="inline-flex h-4 shrink-0 items-center rounded-full border border-border bg-surface px-1.5 text-[10px] font-medium text-text-3"
            >{{ t('clients.experimental') }}</span
          >
          <span class="ml-auto shrink-0 text-[10.5px] text-text-4">{{
            t('clients.menu.checking')
          }}</span>
        </div>
      </section>
      <section v-if="installed.length" data-group="installed">
        <div
          class="text-[10.5px] font-medium tracking-[0.06em] text-text-4 uppercase"
          style="padding: 6px 8px 2px"
        >
          {{ t('clients.menu.installed') }}
        </div>
        <div
          v-for="c in installed"
          :key="c.provider"
          class="flex items-center text-[12px] text-text-2"
          style="gap: 6px; padding: 6px 8px"
        >
          <span class="truncate">{{ c.displayName }}</span>
          <span
            v-if="c.experimental"
            class="inline-flex h-4 shrink-0 items-center rounded-full border border-border bg-surface px-1.5 text-[10px] font-medium text-text-3"
            >{{ t('clients.experimental') }}</span
          >
          <span class="ml-auto flex shrink-0 items-center" style="gap: 8px">
            <span v-if="c.cliVersion" class="font-mono text-[10.5px] text-text-4 tabular-nums">{{
              c.cliVersion
            }}</span>
            <button
              v-if="!c.enabled"
              type="button"
              data-test="client-turn-on"
              class="rounded text-[11.5px] text-accent transition hover:bg-surface-2"
              style="padding: 1px 4px"
              @click="turnOn"
            >
              {{ t('clients.menu.turnOn') }}
            </button>
          </span>
        </div>
      </section>

      <template v-if="notInstalled.length">
        <div
          v-if="installed.length || checking.length"
          aria-hidden="true"
          style="height: 1px; background: var(--color-border); margin: 4px 2px"
        />
        <section data-group="not-installed">
          <div
            class="text-[10.5px] font-medium tracking-[0.06em] text-text-4 uppercase"
            style="padding: 6px 8px 2px"
          >
            {{ t('clients.menu.notInstalled') }}
          </div>
          <div
            v-for="c in notInstalled"
            :key="c.provider"
            class="flex flex-col text-[12px] text-text-2"
            style="gap: 4px; padding: 6px 8px"
          >
            <div class="flex items-center" style="gap: 6px">
              <span class="truncate">{{ c.displayName }}</span>
              <span
                v-if="c.experimental"
                class="inline-flex h-4 shrink-0 items-center rounded-full border border-border bg-surface px-1.5 text-[10px] font-medium text-text-3"
                >{{ t('clients.experimental') }}</span
              >
            </div>
            <div v-if="c.installCommand" class="flex min-w-0 items-center" style="gap: 4px">
              <code
                class="min-w-0 truncate border border-border bg-bg font-mono text-[11px] text-text-2"
                style="border-radius: 5px; padding: 2px 6px"
                :title="c.installCommand"
                >{{ c.installCommand }}</code
              >
              <button
                type="button"
                data-test="copy-install"
                class="flex shrink-0 items-center justify-center rounded text-text-3 transition hover:bg-surface-2 hover:text-text-2"
                style="width: 20px; height: 20px"
                :title="t('clients.menu.copyInstall')"
                :aria-label="t('clients.menu.copyInstall')"
                @click="copyInstall(c.installCommand)"
              >
                <Copy :size="12" :stroke-width="1.6" />
              </button>
            </div>
          </div>
        </section>
      </template>

      <div
        v-if="unsupported.length && runsHere.length"
        aria-hidden="true"
        style="height: 1px; background: var(--color-border); margin: 4px 2px"
      />
      <section v-if="unsupported.length" data-group="unsupported">
        <div
          v-for="c in unsupported"
          :key="c.provider"
          class="flex flex-col text-[12px] text-text-2"
          style="gap: 2px; padding: 6px 8px"
        >
          <div class="flex items-center" style="gap: 6px">
            <span class="truncate">{{ c.displayName }}</span>
            <span
              v-if="c.experimental"
              class="inline-flex h-4 shrink-0 items-center rounded-full border border-border bg-surface px-1.5 text-[10px] font-medium text-text-3"
              >{{ t('clients.experimental') }}</span
            >
          </div>
          <span class="text-[10.5px] text-text-4">{{ unsupportedText(c, t) }}</span>
        </div>
      </section>

      <template v-if="unmanaged.length">
        <div
          aria-hidden="true"
          style="height: 1px; background: var(--color-border); margin: 4px 2px"
        />
        <section data-group="unmanaged">
          <div
            class="text-[10.5px] font-medium tracking-[0.06em] text-text-4 uppercase"
            style="padding: 6px 8px 2px"
          >
            {{ t('clients.menu.unmanaged') }}
          </div>
          <div
            v-for="u in unmanaged"
            :key="u.id"
            class="flex items-center text-[12px] text-text-2"
            style="gap: 6px; padding: 6px 8px"
          >
            <span class="truncate">{{ u.name }}</span>
            <UnmanagedBadge />
          </div>
        </section>
      </template>
    </div>
  </Teleport>
</template>
