<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Copy } from '@lucide/vue'
import type { ClientInfo } from '../../../shared/agent-adapter'
import { useClientsStore } from '../stores/clients'
import { unmanagedClientList } from '../lib/unmanaged-clients'
import { untestedMax } from '../lib/session-limits'
import { unsupportedText } from '../lib/client-choice'
import ClientMatrix from './ClientMatrix.vue'
import UnmanagedBadge from './UnmanagedBadge.vue'
import SettingHint from './ui/SettingHint.vue'
import ToggleSwitch from './ui/ToggleSwitch.vue'

/**
 * Settings → Clients (T545 D4, design.md §6 Settings dialog → Clients): the agent CLIs Harnu can run
 * sessions with, the switch that turns an experimental one on (saved for the next start, D-6), the
 * CLIs the terminal-only tier recognizes, and the capability matrix.
 */
const { t } = useI18n()
const clients = useClientsStore()

onMounted(async () => {
  if (!clients.loaded) await clients.load()
  // A client never checked (`installed: null`), or last seen not installed, gets its version check
  // now (main runs it), so its row shows a version, and an install made since shows without a restart.
  for (const c of clients.infos) {
    if (c.installed !== true && !c.unsupportedHere) void clients.probe(c.provider)
  }
})

/** The last switch flip could not be saved (a settings.json Harnu refuses to rewrite). */
const saveFailed = ref(false)
async function setEnabled(provider: string, on: boolean): Promise<void> {
  saveFailed.value = !(await clients.setEnabled(provider, on))
}

const unmanaged = computed(() => unmanagedClientList(clients.infos, t))

/** The row's detail line; `untested` when it names the version Harnu was tested up to (T545 E6). */
function detail(c: ClientInfo): { text: string; untested: boolean } {
  if (c.installed === false) return { text: t('clients.notInstalled'), untested: false }
  if (!c.cliVersion) return { text: '', untested: false }
  const max = untestedMax(c)
  return max === null
    ? { text: t('clients.pane.version', { version: c.cliVersion }), untested: false }
    : { text: t('clients.pane.versionUntested', { version: c.cliVersion, max }), untested: true }
}

const rows = computed(() =>
  clients.infos.map((c) => ({ c, detail: detail(c), unsupported: unsupportedText(c, t) }))
)
const comparable = computed(() => clients.infos.filter((c) => !c.unsupportedHere))

async function copyInstall(command: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(command)
  } catch (err) {
    console.warn('[clients] copy failed', err)
  }
}

const eyebrowStyle =
  'font-size: 11px; font-weight: 500; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 8px'
</script>

<template>
  <div>
    <section style="margin-bottom: 18px">
      <div class="text-text-3" :style="eyebrowStyle">{{ t('clients.pane.title') }}</div>
      <SettingHint style="margin-bottom: 10px">{{ t('clients.pane.hint') }}</SettingHint>
      <div class="flex flex-col" style="gap: 4px">
        <div
          v-for="{ c, detail: line, unsupported } in rows"
          :key="c.provider"
          :data-client-row="c.provider"
          class="flex flex-wrap items-start justify-between border border-border bg-surface"
          style="gap: 12px; padding: 8px 10px; border-radius: 6px"
        >
          <div style="flex: 1; min-width: 0">
            <div class="flex items-center" style="gap: 6px">
              <span class="truncate text-text" style="font-size: 12.5px; font-weight: 500">{{
                c.displayName
              }}</span>
              <span
                v-if="c.experimental"
                class="inline-flex h-4 shrink-0 items-center rounded-full border border-border bg-surface px-1.5 text-[10px] font-medium text-text-3"
                >{{ t('clients.experimental') }}</span
              >
            </div>
            <SettingHint
              v-if="line.text"
              :class="{ 'text-warning': line.untested }"
              :data-test="line.untested ? 'version-untested' : undefined"
              >{{ line.text }}</SettingHint
            >
            <SettingHint v-if="unsupported" class="text-warning" data-test="unsupported-here">{{
              unsupported
            }}</SettingHint>
            <SettingHint v-if="c.unverifiedHere" class="text-warning" data-test="unverified-here">{{
              t('clients.pane.unverifiedHere')
            }}</SettingHint>
            <div
              v-if="c.installed === false && c.installCommand"
              class="flex min-w-0 items-center"
              style="gap: 4px; margin-top: 4px"
            >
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
          <ToggleSwitch
            v-if="c.experimental"
            :model-value="c.enabledAfterRestart"
            :disabled="unsupported !== null"
            :aria-label="t('clients.pane.use', { client: c.displayName })"
            @update:model-value="(on: boolean) => void setEnabled(c.provider, on)"
          />
          <!-- T545 E7: the file Harnu writes outside its own data, under the switch. -->
          <SettingHint
            v-if="c.enabled && c.hookFile"
            data-test="hook-file"
            :class="{ 'text-warning': c.hookFile.problem || c.hookFile.state !== 'installed' }"
            style="width: 100%; margin-top: -8px; overflow-wrap: anywhere"
          >
            {{
              c.hookFile.problem
                ? t(`clients.pane.hookProblem.${c.hookFile.problem}`)
                : t(`clients.pane.hookFile.${c.hookFile.state}`, { path: c.hookFile.path })
            }}
          </SettingHint>
          <!-- T545 F6: Harnu never trusts its own hook; the operator does, in the client. -->
          <SettingHint
            v-if="c.enabled && c.hookNeedsTrust"
            data-test="hook-trust"
            style="width: 100%; margin-top: -8px; overflow-wrap: anywhere"
          >
            {{ t('clients.pane.trustHook', { client: c.displayName }) }}
          </SettingHint>
        </div>
      </div>
      <SettingHint
        v-if="saveFailed"
        data-test="save-failed"
        class="text-warning"
        style="margin-top: 8px"
        >{{ t('clients.pane.saveFailed') }}</SettingHint
      >
      <SettingHint v-if="clients.pendingRestart" data-test="restart-hint" style="margin-top: 8px">
        {{ t('clients.restartToApply') }}
      </SettingHint>
    </section>

    <section v-if="unmanaged.length" data-test="unmanaged-clients" style="margin-bottom: 18px">
      <div class="text-text-3" :style="eyebrowStyle">{{ t('clients.pane.unmanaged') }}</div>
      <SettingHint style="margin-bottom: 10px">{{ t('clients.pane.unmanagedHint') }}</SettingHint>
      <div class="flex flex-col" style="gap: 4px">
        <div
          v-for="u in unmanaged"
          :key="u.id"
          class="flex items-center border border-border bg-surface text-text-2"
          style="gap: 6px; padding: 8px 10px; border-radius: 6px; font-size: 12.5px"
        >
          <span class="truncate">{{ u.name }}</span>
          <UnmanagedBadge />
        </div>
      </div>
    </section>

    <section>
      <div class="text-text-3" :style="eyebrowStyle">{{ t('clients.matrix.title') }}</div>
      <ClientMatrix :clients="comparable" />
    </section>
  </div>
</template>
