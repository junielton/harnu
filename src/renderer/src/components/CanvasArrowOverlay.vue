<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import type { ArrowOverlayData } from '../composables/useCanvasArrows'
import type { GhostData } from '../composables/useCanvasNextStep'
import type { LitLine } from '../composables/useCanvasMiddleStep'

// design.md §6, "Editing arrows by hand". Draws what it is given over the board, in screen
// pixels, so nothing here grows with the zoom and nothing here is part of the board.
const props = defineProps<{
  data: ArrowOverlayData
  ghosts?: GhostData | null
  lit?: LitLine | null
}>()

/** Its own in each pane: two panes can be on screen at once. */
const pillMask = useId()

/** The circle behind the dot under the pointer stays where it last was, so it can fade out. */
const halo = ref({ x: 0, y: 0 })
watch(
  () => props.data.hot,
  (hot) => {
    if (hot) halo.value = { x: hot.x, y: hot.y }
  },
  { immediate: true }
)

const diamond = computed(() => {
  const o = props.data.outline
  if (!o) return ''
  const midX = o.x + o.width / 2
  const midY = o.y + o.height / 2
  return `${midX},${o.y} ${o.x + o.width},${midY} ${midX},${o.y + o.height} ${o.x},${midY}`
})

/** The 8px band under, the 2px line over it. */
const STROKES = [
  { width: 8, opacity: 0.28 },
  { width: 2, opacity: 1 }
]
</script>

<template>
  <svg class="pointer-events-none absolute inset-0 h-full w-full overflow-hidden">
    <!-- The next step from the keyboard: one opacity for all, so that lines that share a
         stretch are no darker there. -->
    <g
      v-if="ghosts"
      data-testid="canvas-ghosts"
      class="fill-none stroke-text-3"
      stroke-width="1.5"
      opacity="0.55"
    >
      <g v-for="(ghost, i) in ghosts.ghosts" :key="i" data-testid="canvas-ghost">
        <g :transform="ghosts.transform">
          <ellipse
            v-if="ghost.shape === 'ellipse'"
            data-testid="canvas-ghost-outline"
            vector-effect="non-scaling-stroke"
            :cx="ghost.x + ghost.width / 2"
            :cy="ghost.y + ghost.height / 2"
            :rx="ghost.width / 2"
            :ry="ghost.height / 2"
          />
          <rect
            v-else
            data-testid="canvas-ghost-outline"
            vector-effect="non-scaling-stroke"
            :x="ghost.x"
            :y="ghost.y"
            :width="ghost.width"
            :height="ghost.height"
            :rx="ghost.radius"
          />
          <path
            data-testid="canvas-ghost-line"
            vector-effect="non-scaling-stroke"
            :d="ghost.line"
          />
        </g>
        <path data-testid="canvas-ghost-head" :d="ghost.head" />
      </g>
    </g>

    <!-- The arrow a release would split. Over the shape being dragged, which would else hide
         it, and never over the arrow's own text: black in the mask cuts the line there. -->
    <g
      v-if="lit"
      data-testid="canvas-lit-arrow"
      :data-edge="lit.edge"
      :mask="lit.pill ? `url(#${pillMask})` : undefined"
    >
      <mask
        v-if="lit.pill"
        :id="pillMask"
        maskUnits="userSpaceOnUse"
        x="0"
        y="0"
        width="100%"
        height="100%"
      >
        <rect width="100%" height="100%" fill="white" />
        <rect v-bind="lit.pill" fill="black" />
      </mask>
      <g :transform="lit.transform">
        <path
          class="fill-none stroke-accent"
          stroke-width="2.5"
          vector-effect="non-scaling-stroke"
          :d="lit.d"
        />
      </g>
    </g>

    <g v-if="data.outline" data-testid="canvas-aim-outline" :data-node="data.outline.node">
      <g
        v-for="stroke in STROKES"
        :key="stroke.width"
        class="fill-none stroke-accent"
        :stroke-width="stroke.width"
        :stroke-opacity="stroke.opacity"
      >
        <ellipse
          v-if="data.outline.shape === 'ellipse'"
          :cx="data.outline.x + data.outline.width / 2"
          :cy="data.outline.y + data.outline.height / 2"
          :rx="data.outline.width / 2"
          :ry="data.outline.height / 2"
        />
        <polygon v-else-if="data.outline.shape === 'diamond'" :points="diamond" />
        <rect
          v-else
          :x="data.outline.x"
          :y="data.outline.y"
          :width="data.outline.width"
          :height="data.outline.height"
          :rx="data.outline.radius"
        />
      </g>
    </g>

    <circle
      v-if="data.dots.length || data.path.length"
      data-testid="canvas-dot-halo"
      class="canvas-dot-halo fill-accent"
      :cx="halo.x"
      :cy="halo.y"
      r="10"
      :style="{ opacity: data.hot ? 0.35 : 0 }"
    />
    <!-- 8px across with its 1.5px line. -->
    <circle
      v-for="dot in data.dots"
      :key="`${dot.edge}:${dot.end}`"
      data-testid="canvas-end-dot"
      :data-edge="dot.edge"
      :data-end="dot.end"
      class="fill-bg stroke-accent"
      :cx="dot.x"
      :cy="dot.y"
      r="3.25"
      stroke-width="1.5"
    />

    <!-- Along the line: hollow where something was put, filled where a drag would start it. -->
    <circle
      v-for="dot in data.path"
      :key="`${dot.edge}:${dot.kind}:${dot.at}`"
      data-testid="canvas-path-dot"
      :data-edge="dot.edge"
      :data-kind="dot.kind"
      :data-at="dot.at"
      :data-kept="dot.kept"
      :class="dot.kept ? 'fill-bg stroke-accent' : 'fill-accent stroke-accent'"
      :cx="dot.x"
      :cy="dot.y"
      r="3.25"
      stroke-width="1.5"
    />

    <circle
      v-if="data.aim"
      data-testid="canvas-aim-dot"
      class="fill-accent"
      :cx="data.aim.x"
      :cy="data.aim.y"
      r="5"
    />
  </svg>
</template>
