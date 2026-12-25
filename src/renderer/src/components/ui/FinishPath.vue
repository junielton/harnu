<script setup lang="ts">
/**
 * A line of points that says how far along something is (design.md §6 "Path"; PRD "Path"). The caller works
 * the points out (`dayTrack` in `lib/bots-view.ts` for a bot's day) and sets the folder's colour with an
 * `fh-*` class. One component draws all the points: a card has one, and a screen can have many cards.
 */
import type { PathPoint } from '../../lib/bots-view'

defineProps<{
  points: readonly PathPoint[]
  /** How many points that are past are left out: "+{n}" before the first one. */
  earlier?: number
  /** The tooltip of that "+{n}". */
  earlierLabel?: string
  /** How many points still to come are left out: "+{n}" after the last one. */
  more?: number
  /** The tooltip of "+{n}". */
  moreLabel?: string
  /** What the line is about. */
  label: string
}>()
</script>

<template>
  <ol class="finish-path" data-size="md" data-dsqa-part="path" :aria-label="label">
    <li
      v-if="earlier"
      class="path-more path-earlier"
      data-dsqa-part="path-earlier"
      :title="earlierLabel"
      :aria-label="earlierLabel"
    >
      +{{ earlier }}
    </li>
    <li
      v-for="p in points"
      :key="p.key"
      :data-state="p.state"
      :aria-current="p.now ? 'step' : undefined"
      :title="[p.label, p.note, p.word].filter(Boolean).join(' · ')"
    >
      <span
        class="path-node"
        :class="p.state === 'running' ? 'anim-pulse-halo' : undefined"
        data-dsqa-part="path-node"
        aria-hidden="true"
      />
      <span class="path-label">{{ p.label }}</span>
      <span
        v-if="p.note"
        class="path-note"
        :data-word="p.noteIsWord ? '' : undefined"
        data-dsqa-part="path-note"
        >{{ p.note }}</span
      >
      <span class="sr-only">{{ p.word }}</span>
    </li>
    <li
      v-if="more"
      class="path-more"
      data-dsqa-part="path-more"
      :title="moreLabel"
      :aria-label="moreLabel"
    >
      +{{ more }}
    </li>
  </ol>
</template>

<style scoped>
.finish-path {
  display: flex;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  position: relative;
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
li[data-state] + li[data-state]::before {
  position: absolute;
  top: 4px;
  right: calc(50% + 5px);
  width: calc(100% - 10px);
  height: 2px;
  background: var(--color-border-2);
  content: '';
  transition: background-color var(--dur-slow) var(--ease);
}
li[data-state] + li[data-state='passed']::before {
  background: color-mix(in srgb, var(--fh) 55%, var(--color-surface));
}
.path-node {
  width: 10px;
  height: 10px;
  flex: none;
  border: 2px solid var(--color-border-2);
  border-radius: 999px;
  transition:
    background-color var(--dur-slow) var(--ease),
    border-color var(--dur-slow) var(--ease);
}
[data-state='passed'] .path-node {
  border-color: var(--fh);
  background: var(--fh);
}
/* The halo passes the ring by 4. It is drawn over the node's own ring and fill, so the node is drawn again on
   top of it, opaque: the halo tints neither. */
[data-state='running'] .path-node {
  --pulse-from: 0.56;
}
[data-state='running'] .path-node::after {
  inset: -6px;
  background: color-mix(in srgb, var(--fh) 55%, transparent);
}
[data-state='running'] .path-node::before {
  inset: -2px;
  box-sizing: border-box;
  border: 2px solid var(--fh);
  background: color-mix(in srgb, var(--fh) 18%, var(--color-sidebar));
}
[data-state='running'] .path-node,
[data-state='current'] .path-node {
  border-color: var(--fh);
  background: color-mix(in srgb, var(--fh) 18%, transparent);
}
[data-state='asks'] .path-node {
  border-color: var(--color-warning);
  background: var(--color-warning-soft);
}
[data-state='stopped'] .path-node {
  border-color: var(--color-red);
  background: var(--color-red-soft);
}
[data-state='failed'] .path-node {
  border-color: var(--color-red);
  background: var(--color-red);
}
.path-label,
.path-note {
  overflow: hidden;
  max-width: 100%;
  padding: 0 2px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.path-label {
  color: var(--color-text-2);
  font-size: 11px;
  line-height: 16px;
}
[data-state='running'] .path-label,
[data-state='current'] .path-label {
  color: var(--color-text);
  font-weight: 500;
}
.path-note {
  margin-top: -2px;
  color: var(--color-text-4);
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  line-height: 14px;
}
.path-note[data-word] {
  font-family: inherit;
}
.path-more {
  flex: none;
  align-self: center;
  padding-left: 8px;
  color: var(--color-text-3);
  font-family: var(--font-mono);
  font-size: 11px;
}
.path-earlier {
  padding: 0 8px 0 0;
}
</style>
