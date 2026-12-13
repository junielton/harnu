import { defineStore } from 'pinia'
import { isTagColour, type TagColour, type TagKind } from '../lib/tag-colours'
import { persistedRef } from './persisted'

export const useColourTagsStore = defineStore('colour-tags', () => {
  const tags = persistedRef<Record<string, TagColour>>(
    'om2tab.colourTags',
    {},
    {
      validate: (value) =>
        value != null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.values(value).every(isTagColour),
      watch: { flush: 'sync' }
    }
  )
  const recent = persistedRef<Array<`#${string}`>>('om2tab.recentTagColours', [], {
    validate: (value) =>
      Array.isArray(value) && value.length <= 6 && value.every((hex) => /^#[\da-f]{6}$/.test(hex)),
    watch: { flush: 'sync' }
  })

  function get(kind: TagKind, id: string): TagColour | undefined {
    return tags.value[`${kind}:${id}`]
  }

  function set(kind: TagKind, id: string, colour?: TagColour): void {
    const key = `${kind}:${id}`
    if (tags.value[key] === colour) return
    if (colour) {
      tags.value = { ...tags.value, [key]: colour }
    } else {
      const next = { ...tags.value }
      delete next[key]
      tags.value = next
    }
  }

  function migrateSession(fromId: string, toId: string): void {
    const colour = get('session', fromId)
    if (!colour || fromId === toId) return
    const next = { ...tags.value }
    next[`session:${toId}`] ??= colour
    delete next[`session:${fromId}`]
    tags.value = next
  }

  function remember(hex: `#${string}`): void {
    recent.value = [hex, ...recent.value.filter((value) => value !== hex)].slice(0, 6)
  }

  return { get, set, migrateSession, recent, remember }
})
