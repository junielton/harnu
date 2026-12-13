<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Tag } from '@lucide/vue'
import { isCustomColour, tagInk, type TagColour } from '../lib/tag-colours'

const props = defineProps<{ colour: TagColour; decorative?: boolean }>()
const { t } = useI18n()
const label = computed(() =>
  props.decorative
    ? undefined
    : t('colourTags.tagLabel', {
        colour: isCustomColour(props.colour) ? props.colour : t(`colourTags.${props.colour}`)
      })
)
</script>

<template>
  <span
    data-tag-chip
    class="inline-flex shrink-0"
    :style="{ color: tagInk(colour) }"
    :title="label"
    :aria-label="label"
    :role="decorative ? undefined : 'img'"
    :aria-hidden="decorative || undefined"
  >
    <Tag :size="12" :stroke-width="2" aria-hidden="true" class="[&>path]:fill-current/25" />
  </span>
</template>
