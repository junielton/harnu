<script setup lang="ts">
/**
 * The Artifacts index's preview (design.md §6 "Artifacts preview"): what a row shows, before it is opened. One
 * component beside the list and docked inside it. It follows the highlighted row after a moment, takes no focus,
 * marks nothing as seen, and asks main for a preview only while it is on screen.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Check } from '@lucide/vue'
import { useArtifactsStore } from '../stores/artifacts'
import { previewHead, type IndexRow } from '../lib/artifacts-view'
import { KIND_ICONS } from './ArtifactRow.vue'
import MarkdownRenderer from './MarkdownRenderer.vue'

const props = defineProps<{
  folder: string
  /** The highlighted row, or `null` with no row on the list. */
  row: IndexRow | null
  /** The caption's second line for a row: whose it is and how old. */
  meta: (row: IndexRow) => string
  docked: boolean
}>()

/** How long a highlight has to settle before the preview follows it. */
const FOLLOW_MS = 120

const artifacts = useArtifactsStore()

const shown = ref<IndexRow | null>(props.row)
let timer: ReturnType<typeof setTimeout> | undefined
watch(
  () => props.row,
  (row) => {
    clearTimeout(timer)
    // The same row, said again with a new age or state, shows at once.
    if (row && row.key === shown.value?.key) shown.value = row
    else timer = setTimeout(() => (shown.value = row), FOLLOW_MS)
  }
)
onBeforeUnmount(() => clearTimeout(timer))

type Preview = Awaited<ReturnType<typeof artifacts.loadPreview>>
const data = ref<Preview | null>(null)
let asked = 0
watch(
  [
    () => shown.value?.artifactId ?? null,
    () => (shown.value?.artifactId ? artifacts.changes[shown.value.artifactId] : 0)
  ],
  async ([id], [before]) => {
    const ticket = ++asked
    // Another artifact: never the last one's art under its name.
    if (id !== before) data.value = null
    if (!id) return void (data.value = { kind: 'none' })
    const got = await artifacts.loadPreview(props.folder, id).catch(() => null)
    if (ticket === asked) data.value = got ?? { kind: 'none' }
  },
  { immediate: true }
)

const head = computed(() => (data.value?.kind === 'doc' ? previewHead(data.value.text) : ''))
/** A picture that cannot be decoded is nothing to show. */
const failed = ref(false)
watch(data, () => (failed.value = false))

const state = computed(() => {
  if (!shown.value) return 'empty'
  return failed.value ? 'none' : (data.value?.kind ?? 'loading')
})
/** A picture that was not made reads differently from a file that is gone. */
const noPicture = computed(
  () => !shown.value?.site && (shown.value?.kind === 'page' || shown.value?.kind === 'canvas')
)
</script>

<template>
  <div
    role="region"
    :aria-label="$t('artifactsIndex.preview.region')"
    class="app-no-drag flex flex-col overflow-hidden border border-border-2 bg-surface-2"
    :class="docked ? 'mt-1 flex-none rounded' : 'anim-fade-in fixed z-40 rounded-lg shadow-pop'"
    :data-docked="docked"
    data-testid="artifact-preview"
    @mousedown.prevent
  >
    <div
      v-if="shown"
      class="flex-none border-b border-border-2 px-2.5 py-1 text-[11px]/4 text-text-2"
      :class="docked ? 'flex items-center gap-2' : ''"
    >
      <div
        class="truncate text-xs/4 font-semibold text-text"
        :class="docked ? 'min-w-0 shrink' : ''"
        data-preview-name
      >
        {{ shown.name }}
      </div>
      <div class="truncate" :class="docked ? 'min-w-0 flex-1' : ''" data-preview-meta>
        {{ meta(shown) }}
      </div>
    </div>

    <!-- Nothing here takes the focus or a press: the art is looked at, the row is what opens. -->
    <div
      class="relative min-h-0 flex-1 overflow-hidden bg-bg text-[11px]/4 text-text-2"
      :data-preview-art="state"
      inert
    >
      <MarkdownRenderer
        v-if="data?.kind === 'doc' && data.markdown && shown"
        :source="head"
        :link-base="data.base"
        glance
        class="preview-doc px-3 py-2"
      />
      <pre
        v-else-if="data?.kind === 'doc' && shown"
        class="m-0 px-3 py-2 font-mono text-[10.5px]/[15px] whitespace-pre-wrap break-words"
        >{{ head }}</pre>

      <img
        v-else-if="data?.kind === 'image' && shown && !failed"
        :src="data.url"
        alt=""
        class="h-full w-full object-contain"
        @error="failed = true"
      />

      <template v-else-if="(data?.kind === 'canvas' || data?.kind === 'page') && shown && !failed">
        <img
          :src="data.url"
          alt=""
          class="h-full w-full object-contain object-top"
          @error="failed = true"
        />
        <span
          v-if="data.kind === 'page'"
          class="absolute bottom-2 left-2 rounded-xs border border-border-2 bg-surface-2 px-1.5 text-[10.5px]/4 text-text"
          >{{ $t('artifactsIndex.preview.still') }}</span
        >
      </template>

      <div v-else-if="data?.kind === 'walk' && shown" class="flex flex-col gap-1 px-3 py-2">
        <div>
          {{ $t('artifactsIndex.preview.walkDone', { done: data.done, total: data.total }) }}
        </div>
        <div class="h-1 overflow-hidden rounded-full bg-border-2">
          <div
            class="h-full bg-accent"
            :style="{ width: `${data.total ? (100 * data.done) / data.total : 0}%` }"
          />
        </div>
        <div v-for="(check, i) in data.checks" :key="i" class="flex items-center gap-1.5">
          <span class="grid h-4 w-4 shrink-0 place-items-center">
            <Check v-if="check.done" :size="12" :stroke-width="1.8" aria-hidden="true" />
            <span v-else aria-hidden="true">·</span>
          </span>
          <span class="min-w-0 truncate">{{ check.title }}</span>
        </div>
      </div>

      <div
        v-else-if="state !== 'loading'"
        class="flex h-full flex-col items-center justify-center gap-1 px-4 text-center"
      >
        <template v-if="shown">
          <component
            :is="KIND_ICONS[shown.kind]"
            :size="12"
            :stroke-width="1.7"
            aria-hidden="true"
          />
          <span class="font-semibold text-text">{{ $t('artifactsIndex.preview.none') }}</span>
          <span>{{
            $t(noPicture ? 'artifactsIndex.preview.noPicture' : 'artifactsIndex.preview.noFile')
          }}</span>
        </template>
        <template v-else>{{ $t('artifactsIndex.preview.nothing') }}</template>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* The app's markdown, small enough to read as a page at a glance. */
.preview-doc {
  font-size: 11px;
  line-height: 16px;
}
.preview-doc.md-prose :deep(h1),
.preview-doc.md-prose :deep(h2),
.preview-doc.md-prose :deep(h3),
.preview-doc.md-prose :deep(h4),
.preview-doc.md-prose :deep(h5),
.preview-doc.md-prose :deep(h6) {
  margin: 0 0 4px;
  padding: 0;
  border: 0;
  font-size: 13px;
  line-height: 18px;
}
.preview-doc.md-prose :deep(p),
.preview-doc.md-prose :deep(ul),
.preview-doc.md-prose :deep(ol),
.preview-doc.md-prose :deep(pre),
.preview-doc.md-prose :deep(table),
.preview-doc.md-prose :deep(blockquote) {
  margin: 0 0 6px;
  font-size: 11px;
  line-height: 16px;
}
.preview-doc.md-prose :deep(ul),
.preview-doc.md-prose :deep(ol) {
  padding-left: 16px;
}
.preview-doc.md-prose :deep(code) {
  font-size: 10.5px;
}
.preview-doc.md-prose :deep(img) {
  max-width: 100%;
}
</style>
