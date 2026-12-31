<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { BotInside } from '../../../main/gc/bundle-core'

/**
 * What a dialog that removes a worktree says of the bots in it (design.md "Bulk-clean and remove-selected
 * dialog" and "Remove worktree"). It names them and says that their notes go too. It never refuses:
 * the operator decides.
 */
const props = withDefaults(
  defineProps<{
    bots: readonly BotInside[]
    /** The list of bots could not be read. */
    unread?: boolean
    /** This removal does not use the OS trash. */
    forGood?: boolean
  }>(),
  { unread: false, forGood: false }
)
const { t } = useI18n()

/** Each bot once over several rows, by its id: two bots may have one name, and then it is there twice. */
const namesOf = (notes: boolean): string[] => [
  ...new Map(props.bots.filter((b) => b.notes === notes).map((b) => [b.id, b.name])).values()
]
const homes = computed(() => namesOf(true))
const routines = computed(() => namesOf(false))
const line = (key: string, names: string[]): string =>
  t(`cleanup.gc.bots.${key}`, names.length, { named: { names: names.join(', ') } })
</script>

<template>
  <div
    v-if="homes.length > 0 || routines.length > 0 || unread"
    class="mb-1 flex flex-col gap-1 font-semibold text-warning"
  >
    <p v-if="homes.length > 0" class="m-0" data-testid="bot-home">
      {{ line(forGood ? 'homeForGood' : 'home', homes) }}
    </p>
    <p v-if="routines.length > 0" class="m-0" data-testid="bot-routine">
      {{ line('routine', routines) }}
    </p>
    <p v-if="unread" class="m-0" data-testid="bots-unread">{{ t('cleanup.gc.bots.unread') }}</p>
  </div>
</template>
