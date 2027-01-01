<script setup lang="ts">
// Floating properties panel for the canvas pane (T536 U3, design.md §6 "Diagram
// pane → Properties panel"). Presentational only: the pane resolves which keys the
// selection shares and what value each has (canvas/canvas-style.ts `panelValues`),
// and this component reports the user's pick as a `change` patch. It never reads
// the graph and never writes the file. Placement is the parent's job. The Layers
// group (T536 U4) is the same deal: it reports a `layer` move, the pane restacks. So is
// the Actions group: its buttons come as data and it reports the one pressed.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  ChevronsRight,
  CornerDownRight,
  Minus,
  Palette,
  Route,
  Slash,
  Spline,
  Square,
  SquareRoundCorner
} from '@lucide/vue'
import {
  CANVAS_STYLE_VALUES,
  MIXED,
  type CanvasStyleKey,
  type CanvasStylePatch,
  type CanvasStyleValue,
  type StyleOptions
} from './canvas/canvas-style'
import { LAYER_MOVES, type LayerMove } from './canvas/canvas-layers'
import CanvasHeadPicker from './CanvasHeadPicker.vue'
import type { CanvasAction } from './canvas/canvas-arrow-actions'
import { CANVAS_ICON_PATHS } from './canvas/canvas-icons'
import { CanvasIconGlyph } from './canvas/canvas-icon-glyph'

const props = withDefaults(
  defineProps<{
    /** The keys to offer, in `CANVAS_STYLE_KEYS` order. */
    keys: readonly CanvasStyleKey[]
    /** The values to offer per key; a key left out offers every value of `CANVAS_STYLE_VALUES`. */
    options?: StyleOptions
    /** The value per key, or `'mixed'` where the selected nodes disagree. */
    values: Partial<Record<CanvasStyleKey, CanvasStyleValue | typeof MIXED>>
    /** Narrow pane: the panel folds into a single button. */
    collapsed: boolean
    /** While collapsed, whether the button has opened the panel. */
    open: boolean
    /** The selection holds a node: offer the Layers group. */
    layers: boolean
    /** Only arrows are selected: tones draw as line glyphs in the tone's colour, not fill swatches. */
    edgeOnly?: boolean
    /** The buttons of the Actions group, which is last. */
    actions?: readonly CanvasAction[]
    /** Only boxes are selected: offer the Content group (canvas shapes S-1). */
    content?: {
      icon: string | null | undefined
      single: boolean
      /** The one selected box, and whether its text is a newer Harnu's. */
      id?: string | null
      foreign?: boolean
      foreignLinks?: boolean
      /** A selected box's planned model is a newer Harnu's. */
      foreignRun?: boolean
    } | null
    /** The selected box's text is open. */
    textOpen?: boolean
    /** The icon popover is open. */
    iconsOpen?: boolean
    /** The links popover the button opens is open. */
    linksOpen?: boolean
    /** The model popover is open. */
    runOpen?: boolean
    /** The room the panel has in its pane; past it the panel scrolls. */
    maxHeight?: number
  }>(),
  {
    options: () => ({}),
    edgeOnly: false,
    actions: () => [],
    content: null,
    textOpen: false,
    iconsOpen: false,
    linksOpen: false,
    runOpen: false,
    maxHeight: undefined
  }
)

const emit = defineEmits<{
  change: [patch: CanvasStylePatch]
  layer: [move: LayerMove]
  action: [id: CanvasAction['id']]
  toggle: []
  /** The Icon button, which the popover opens beside and gives the focus back to. */
  icons: [button: HTMLElement]
  subtitle: []
  /** The Text button, which gets the focus back when the text is folded. */
  text: [button: HTMLElement]
  /** The Links button, which its popover opens beside and gives the focus back to. */
  links: [button: HTMLElement]
  /** The Model button, which its popover opens beside and gives the focus back to. */
  run: [button: HTMLElement]
}>()

const { t } = useI18n()

const textOff = computed(() => !props.content?.single || !!props.content.foreign)
const textTitle = computed(() => {
  if (!props.content?.single) return t('diagramPane.text.many')
  if (props.content.foreign) return t('diagramPane.text.foreign')
  return t(props.textOpen ? 'diagramPane.text.fold' : 'diagramPane.text.open')
})

const linksOff = computed(() => !props.content?.single || !!props.content.foreignLinks)
const linksTitle = computed(() => {
  if (!props.content?.single) return t('diagramPane.links.many')
  return t(props.content.foreignLinks ? 'diagramPane.links.foreign' : 'diagramPane.links.title')
})

const runOff = computed(() => !!props.content?.foreignRun)
const runButtonTitle = computed(() =>
  t(runOff.value ? 'diagramPane.run.foreign' : 'diagramPane.run.title')
)

/** The two keys of an arrow's heads share one group, "Heads". */
const HEAD_KEYS = ['startHead', 'endHead'] as const
type HeadKey = (typeof HEAD_KEYS)[number]
const headKeys = computed(() => HEAD_KEYS.filter((key) => props.keys.includes(key)))
/** The groups in panel order: the line of an arrow first, then its heads, then the rest. */
const groups = computed<(CanvasStyleKey | 'heads')[]>(() => [
  ...(props.keys.includes('line') ? (['line'] as const) : []),
  ...(headKeys.value.length > 0 ? (['heads'] as const) : []),
  ...props.keys.filter((k) => k !== 'line' && !(HEAD_KEYS as readonly string[]).includes(k))
])

// Tailwind only sees whole class names, so each tone spells its swatch out. These are
// the same fill/stroke tokens `toneColors` resolves for the node itself.
const TONE_SWATCH: Readonly<Record<string, string>> = {
  default: 'bg-surface border-border-2',
  accent: 'bg-accent-soft border-accent',
  green: 'bg-green-soft border-green',
  amber: 'bg-warning-soft border-warning',
  red: 'bg-red-soft border-red',
  blue: 'bg-blue-soft border-blue',
  purple: 'bg-purple-soft border-purple',
  muted: 'bg-bg border-border'
}

// An arrow has no fill, so its tone reads as the line colour: the same stroke tokens as
// the swatch borders above, spelled as text utilities because the glyph strokes currentColor.
// An arrow's `default` tone is the accent line (design.md "Arrow styles"), `muted` the quiet one.
const TONE_LINE: Readonly<Record<string, string>> = {
  default: 'text-accent',
  accent: 'text-accent',
  green: 'text-green',
  amber: 'text-warning',
  red: 'text-red',
  blue: 'text-blue',
  purple: 'text-purple',
  muted: 'text-text-3'
}

// Line glyphs borrow the canvas's own dasharray and widths (canvas-cells.ts).
const DASH: Readonly<Record<string, string | undefined>> = {
  solid: undefined,
  dashed: '6 4',
  dotted: '2 3'
}
const WIDTH: Readonly<Record<string, number>> = { thin: 1, regular: 1.5, bold: 2.5 }
const SIZE_TEXT: Readonly<Record<string, string>> = { s: 'S', m: 'M', l: 'L', xl: 'XL' }

const ALIGN_ICON = { left: AlignLeft, center: AlignCenter, right: AlignRight } as const

const MOTION_ICON = { none: Minus, flow: ChevronsRight } as const

const LINE_ICON = { auto: Route, straight: Slash, curve: Spline, elbow: CornerDownRight } as const

const LAYER_ICON = {
  back: ArrowDownToLine,
  backward: ArrowDown,
  forward: ArrowUp,
  front: ArrowUpToLine
} as const

const showGroups = (): boolean =>
  (!props.collapsed || props.open) &&
  (props.keys.length > 0 || props.layers || props.actions.length > 0)

function valuesFor(key: CanvasStyleKey): readonly CanvasStyleValue[] {
  return props.options[key] ?? CANVAS_STYLE_VALUES[key]
}

function label(key: CanvasStyleKey, value: CanvasStyleValue): string {
  return t(`diagramPane.style.value.${key}.${value}`)
}

function isChecked(key: CanvasStyleKey, value: CanvasStyleValue): boolean {
  return props.values[key] === value
}

function pick(key: CanvasStyleKey, value: CanvasStyleValue): void {
  // "Automatic" is an action as well: it clears what no style key says, so it always acts.
  if (isChecked(key, value) && !(key === 'line' && value === 'auto')) return
  emit('change', { [key]: value })
}

const BTN = 'grid h-6 min-w-6 place-items-center rounded-sm px-1 transition-colors'
const ACTIVE = 'bg-accent-soft text-accent'
const IDLE = 'text-text-3 hover:bg-surface-2 hover:text-text'
const WIDE =
  'flex h-6 items-center justify-center gap-1 rounded-sm border border-border text-caption transition-colors'
const WIDE_IDLE = 'text-text-2 hover:bg-surface-2 hover:text-text'
</script>

<template>
  <div
    data-testid="canvas-properties"
    data-canvas-chrome
    class="inline-flex flex-col items-start gap-1"
    :style="maxHeight === undefined ? undefined : { maxHeight: `${maxHeight}px` }"
    @pointerdown.stop
    @mousedown.stop
  >
    <button
      v-if="collapsed"
      data-testid="canvas-properties-toggle"
      type="button"
      :class="[
        'grid h-7 w-7 shrink-0 place-items-center rounded border border-border bg-surface shadow-pop transition-colors',
        open ? 'text-accent' : 'text-text-3 hover:bg-surface-2 hover:text-text'
      ]"
      :title="$t('diagramPane.style.show')"
      :aria-label="$t('diagramPane.style.show')"
      :aria-expanded="open"
      @mousedown.stop
      @pointerdown.stop
      @click="emit('toggle')"
    >
      <Palette :size="16" />
    </button>
    <div
      v-if="showGroups()"
      role="group"
      data-canvas-panel
      :aria-label="$t('diagramPane.style.panel')"
      class="flex min-h-0 w-[184px] flex-col gap-2 overflow-y-auto rounded border border-border bg-surface p-2 shadow-pop"
    >
      <!-- Content (canvas shapes S-1, links S-2): a box's icon, subtitle and text. -->
      <div v-if="content" data-testid="canvas-content" class="flex flex-col gap-1">
        <span class="eyebrow text-text-4">{{ $t('diagramPane.content.group') }}</span>
        <div class="grid grid-cols-2 gap-0.5">
          <button
            data-testid="canvas-content-icon"
            data-canvas-icon-opener
            type="button"
            :class="[WIDE, iconsOpen ? ACTIVE : WIDE_IDLE]"
            :title="$t('diagramPane.content.iconTitle')"
            :aria-label="$t('diagramPane.content.iconTitle')"
            aria-haspopup="true"
            :aria-expanded="iconsOpen"
            @click="emit('icons', $event.currentTarget as HTMLElement)"
          >
            <CanvasIconGlyph
              v-if="content.icon"
              :elements="CANVAS_ICON_PATHS[content.icon]"
              :size="14"
              data-testid="canvas-content-current"
              :data-icon="content.icon"
            />
            {{ $t('diagramPane.content.icon') }}
          </button>
          <button
            data-testid="canvas-content-subtitle"
            type="button"
            :class="[WIDE, content.single ? WIDE_IDLE : 'cursor-default text-text-disabled']"
            :title="
              content.single
                ? $t('diagramPane.content.subtitleTitle')
                : $t('diagramPane.content.subtitleOne')
            "
            :aria-label="
              content.single
                ? $t('diagramPane.content.subtitleTitle')
                : $t('diagramPane.content.subtitleOne')
            "
            :aria-disabled="!content.single"
            @click="content.single && emit('subtitle')"
          >
            {{ $t('diagramPane.content.subtitle') }}
          </button>
          <button
            data-testid="canvas-content-text"
            type="button"
            :class="[WIDE, textOff ? 'cursor-default text-text-disabled' : WIDE_IDLE]"
            :title="textTitle"
            :aria-label="textTitle"
            :aria-disabled="textOff"
            @click="textOff || emit('text', $event.currentTarget as HTMLElement)"
          >
            {{ $t('diagramPane.text.button') }}
          </button>
          <button
            data-testid="canvas-content-links"
            type="button"
            :class="[
              WIDE,
              linksOff ? 'cursor-default text-text-disabled' : linksOpen ? ACTIVE : WIDE_IDLE
            ]"
            :title="linksTitle"
            :aria-label="linksTitle"
            :aria-disabled="linksOff"
            aria-haspopup="dialog"
            :aria-expanded="linksOpen && !linksOff"
            @click="!linksOff && emit('links', $event.currentTarget as HTMLElement)"
          >
            {{ $t('diagramPane.links.button') }}
          </button>
          <button
            data-testid="canvas-content-model"
            type="button"
            :class="[
              WIDE,
              runOff ? 'cursor-default text-text-disabled' : runOpen ? ACTIVE : WIDE_IDLE
            ]"
            :title="runButtonTitle"
            :aria-label="runButtonTitle"
            :aria-disabled="runOff"
            aria-haspopup="dialog"
            :aria-expanded="runOpen && !runOff"
            @click="!runOff && emit('run', $event.currentTarget as HTMLElement)"
          >
            {{ $t('diagramPane.run.button') }}
          </button>
        </div>
      </div>
      <div v-for="key in groups" :key="key" class="flex flex-col gap-1">
        <span class="eyebrow text-text-4">{{ $t(`diagramPane.style.group.${key}`) }}</span>
        <div
          v-if="key === 'heads'"
          role="group"
          data-testid="canvas-prop-group-heads"
          :aria-label="$t('diagramPane.style.group.heads')"
          class="flex flex-wrap gap-0.5"
        >
          <CanvasHeadPicker
            v-for="end in headKeys"
            :key="end"
            :end="end"
            :value="values[end]"
            @pick="(head) => pick(end as HeadKey, head)"
          />
        </div>
        <div
          v-else
          role="radiogroup"
          :data-testid="`canvas-prop-group-${key}`"
          :aria-label="$t(`diagramPane.style.group.${key}`)"
          class="flex flex-wrap gap-0.5"
        >
          <button
            v-for="value in valuesFor(key)"
            :key="value"
            :data-testid="`canvas-prop-${key}-${value}`"
            type="button"
            role="radio"
            :class="[BTN, isChecked(key, value) ? ACTIVE : IDLE]"
            :title="label(key, value)"
            :aria-label="label(key, value)"
            :aria-checked="isChecked(key, value)"
            @mousedown.stop
            @pointerdown.stop
            @click="pick(key, value)"
          >
            <svg
              v-if="key === 'tone' && edgeOnly"
              data-testid="canvas-prop-glyph"
              :class="['block', TONE_LINE[value]]"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              :stroke-width="WIDTH.bold"
              aria-hidden="true"
            >
              <line x1="1" y1="8" x2="15" y2="8" />
            </svg>
            <span
              v-else-if="key === 'tone'"
              data-testid="canvas-prop-swatch"
              :class="['block h-4 w-4 rounded-sm border', TONE_SWATCH[value]]"
            />
            <svg
              v-else-if="key === 'stroke' || key === 'strokeWidth'"
              data-testid="canvas-prop-glyph"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              :stroke-width="key === 'strokeWidth' ? WIDTH[value] : WIDTH.regular"
              :stroke-dasharray="key === 'stroke' ? DASH[value] : undefined"
              aria-hidden="true"
            >
              <line x1="1" y1="8" x2="15" y2="8" />
            </svg>
            <Square v-else-if="key === 'corners' && value === 'sharp'" :size="16" />
            <SquareRoundCorner v-else-if="key === 'corners'" :size="16" />
            <component
              :is="ALIGN_ICON[value as keyof typeof ALIGN_ICON]"
              v-else-if="key === 'align'"
              :size="16"
            />
            <component
              :is="MOTION_ICON[value as keyof typeof MOTION_ICON]"
              v-else-if="key === 'motion'"
              :size="16"
            />
            <component
              :is="LINE_ICON[value as keyof typeof LINE_ICON]"
              v-else-if="key === 'line'"
              :size="16"
            />
            <span v-else-if="key === 'fontSize'" class="text-caption leading-none">{{
              SIZE_TEXT[value]
            }}</span>
            <span v-else class="text-caption leading-none">{{ value }}%</span>
          </button>
        </div>
      </div>
      <!-- Layers (T536 U4): actions, not radios — nothing is ever checked. -->
      <div v-if="layers" class="flex flex-col gap-1">
        <span class="eyebrow text-text-4">{{ $t('diagramPane.layers.group') }}</span>
        <div
          role="group"
          data-testid="canvas-layers"
          :aria-label="$t('diagramPane.layers.group')"
          class="flex flex-wrap gap-0.5"
        >
          <button
            v-for="move in LAYER_MOVES"
            :key="move"
            :data-testid="`canvas-layer-${move}`"
            type="button"
            :class="[BTN, IDLE]"
            :title="$t(`diagramPane.layers.${move}`)"
            :aria-label="$t(`diagramPane.layers.${move}`)"
            @mousedown.stop
            @pointerdown.stop
            @click="emit('layer', move)"
          >
            <component :is="LAYER_ICON[move]" :size="16" />
          </button>
        </div>
      </div>
      <div v-if="actions.length > 0" class="flex flex-col gap-1">
        <span class="eyebrow text-text-4">{{ $t('diagramPane.actions.group') }}</span>
        <div
          role="group"
          data-testid="canvas-actions"
          :aria-label="$t('diagramPane.actions.group')"
          class="flex flex-wrap gap-0.5"
        >
          <button
            v-for="action in actions"
            :key="action.id"
            :data-testid="`canvas-action-${action.id}`"
            type="button"
            :class="[BTN, action.disabled ? 'text-text-disabled' : IDLE]"
            :title="$t(action.hint ?? action.label)"
            :aria-label="$t(action.label)"
            :disabled="action.disabled"
            @mousedown.stop
            @pointerdown.stop
            @click="emit('action', action.id)"
          >
            <component :is="action.icon" :size="16" />
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
