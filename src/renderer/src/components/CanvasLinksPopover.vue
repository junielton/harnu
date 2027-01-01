<script setup lang="ts">
// The links of one canvas box (canvas links S-3, design.md §6 "Diagram pane → The links
// popover"), in the frame of the panel's popovers: the links it has, and one field that adds a
// card, a pull request, a page or a file. Presentational: the pane reads and writes the box.
import { computed, nextTick, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import CanvasPanelPopover from './CanvasPanelPopover.vue'
import CanvasLinkRow from './CanvasLinkRow.vue'
import { LINK_ICONS } from './canvas/canvas-link-icons'
import { typedLink, type LinkRef } from '../lib/canvas-link'
import type { ShownState } from './canvas/canvas-link-state'
import type { BoxLink } from '../../../shared/canvas-box-extras'
import type { LinkSearch } from '../../../main/canvas-links'

const props = defineProps<{
  /** The box's links that are shown, each with its place in its whole list. */
  rows: { at: number; link: BoxLink }[]
  /** No link can be added any more. */
  full: boolean
  /** The project's `owner/name`, `null` for none and until it is known. */
  repo: string | null
  /** What takes the focus back: the Links button, or the board when "+n" opened the list. */
  anchor: HTMLElement
  /** Opened from "+n": the box on screen. */
  under?: () => { left: number; bottom: number } | null
  /** The cards and files that `text` finds; `null` when a later search replaced this one. */
  find: (text: string) => Promise<LinkSearch | null>
  /** How a link's work is going; `null` for a link that has no state. */
  stateOf?: (link: BoxLink) => ShownState | null
}>()

const emit = defineEmits<{
  add: [link: LinkRef]
  remove: [at: number]
  open: [link: LinkRef]
  close: [giveBack: boolean]
}>()

const { t } = useI18n()

/** One thing the field offers to add: its words, and a card's title after its id. */
interface Offer {
  link: LinkRef
  words: string
  more?: string
  group?: 'cards' | 'files'
}

const text = ref('')
const offers = ref<Offer[]>([])
/** The text has been answered, so that "Nothing found." is not said while it is searched. */
const answered = ref(false)
const marked = ref(0)
const listId = useId()
const optionId = (i: number): string => `${listId}-${i}`

const typed = computed(() => (props.full ? null : typedLink(text.value, props.repo)))

function offer(next: Offer[]): void {
  offers.value = next
  marked.value = 0
  answered.value = true
}

let asked = 0
/** The search `Enter` was pressed during: its first offer is added when it answers. 0 for none. */
let awaited = 0

watch([text, typed], async () => {
  const mine = ++asked
  answered.value = false
  const what = typed.value
  if (what === null) {
    offers.value = []
    answered.value = !props.full && text.value.trim() !== ''
    return
  }
  if (what !== 'search') {
    const words = what.kind === 'pr' ? `#${what.ref}` : what.ref
    return offer([{ link: what, words }])
  }
  const found = await props.find(text.value)
  if (found === null || mine !== asked) return
  offer([
    ...found.cards.map((card) => ({
      link: { kind: 'card' as const, ref: card.id },
      words: card.id,
      more: card.title,
      group: 'cards' as const
    })),
    ...found.files.map((file) => ({
      link: { kind: 'file' as const, ref: file.path },
      words: file.path,
      group: 'files' as const
    }))
  ])
  if (awaited === mine) add(offers.value[0])
})

function add(chosen: Offer | undefined): void {
  awaited = 0
  if (!chosen) return
  emit('add', chosen.link)
  text.value = ''
}

function onKeydown(event: KeyboardEvent): void {
  // Any further key forgets a wait. `Esc` is caught by the frame, which closes: see `close`.
  awaited = 0
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (step !== 0) {
    event.preventDefault()
    const n = offers.value.length
    if (n === 0) return
    marked.value = (marked.value + step + n) % n
    void nextTick(() =>
      document.getElementById(optionId(marked.value))?.scrollIntoView({ block: 'nearest' })
    )
  } else if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault()
    // The offers shown may still be of the text before.
    if (typed.value === 'search' && !answered.value) awaited = asked
    else add(offers.value[marked.value])
  }
}

function close(giveBack: boolean): void {
  awaited = 0
  emit('close', giveBack)
}

const root = ref<HTMLElement | null>(null)
const field = ref<HTMLInputElement | null>(null)

/** The row that took a removed one's place gets the focus, or the field when there is none. */
async function remove(at: number, row: number): Promise<void> {
  emit('remove', at)
  await nextTick()
  const next = root.value?.querySelectorAll<HTMLElement>('[data-testid="canvas-link-remove"]')[row]
  if (next) next.focus()
  else field.value?.focus()
}
</script>

<template>
  <CanvasPanelPopover
    :anchor="anchor"
    :under="under"
    tab="cycle"
    @close="close"
    @placed="field?.focus()"
  >
    <div
      ref="root"
      data-testid="canvas-links-popover"
      role="dialog"
      :aria-label="t('diagramPane.links.list')"
      class="flex min-h-0 w-[222px] flex-col gap-1 overflow-y-auto"
    >
      <CanvasLinkRow
        v-for="(row, i) in rows"
        :key="row.at"
        :link="row.link"
        :state="stateOf?.(row.link) ?? null"
        @open="emit('open', row.link)"
        @remove="remove(row.at, i)"
      />
      <input
        ref="field"
        v-model="text"
        data-testid="canvas-links-field"
        type="text"
        role="combobox"
        autocomplete="off"
        spellcheck="false"
        aria-autocomplete="list"
        :aria-expanded="offers.length > 0"
        :aria-controls="listId"
        :aria-activedescendant="offers.length > 0 ? optionId(marked) : undefined"
        :placeholder="t('diagramPane.links.field')"
        :aria-label="t('diagramPane.links.field')"
        class="no-default-ring h-6 w-full shrink-0 rounded-sm border border-border bg-bg px-1 text-caption text-text outline-none placeholder:text-text-4 focus:border-accent-line"
        @keydown="onKeydown"
      />
      <p v-if="full" class="text-caption text-text-3">{{ t('diagramPane.links.full') }}</p>
      <p v-else-if="answered && offers.length === 0" class="text-caption text-text-3">
        {{ t('diagramPane.links.nothing') }}
      </p>
      <div
        v-show="offers.length > 0"
        :id="listId"
        role="listbox"
        :aria-label="t('diagramPane.links.results')"
        class="flex flex-col"
      >
        <template v-for="(item, i) in offers" :key="`${item.link.kind}:${item.link.ref}`">
          <span
            v-if="item.group && item.group !== offers[i - 1]?.group"
            role="presentation"
            class="eyebrow px-1 text-text-4"
          >
            {{ t(`diagramPane.links.${item.group}`) }}
          </span>
          <button
            :id="optionId(i)"
            data-testid="canvas-link-result"
            type="button"
            role="option"
            tabindex="-1"
            :aria-selected="marked === i"
            :class="[
              'flex h-6 w-full shrink-0 items-center gap-1 rounded-sm px-1 text-left text-caption',
              marked === i ? 'bg-surface-2 text-text' : 'text-text-2'
            ]"
            :title="item.more ? `${item.words} ${item.more}` : item.words"
            @pointermove="marked = i"
            @mousedown.prevent
            @click="add(item)"
          >
            <component :is="LINK_ICONS[item.link.kind]" :size="14" class="shrink-0 text-text-3" />
            <span :class="item.more ? 'shrink-0' : 'truncate'">{{ item.words }}</span>
            <span v-if="item.more" class="truncate text-text-3">{{ item.more }}</span>
          </button>
        </template>
      </div>
    </div>
  </CanvasPanelPopover>
</template>
