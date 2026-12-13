export const TAG_PALETTE = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const

export type TagColour = (typeof TAG_PALETTE)[number] | `#${string}`
export type TagKind = 'folder' | 'checkout' | 'session'

export const DEFAULT_CUSTOM_COLOUR = '#3e8ef7'

export function normalizeHex(input: string): `#${string}` | undefined {
  const digits = input.trim().toLowerCase().replace(/^#/, '')
  if (/^[\da-f]{6}$/.test(digits)) return `#${digits}`
  if (/^[\da-f]{3}$/.test(digits)) {
    return `#${[...digits].map((digit) => digit + digit).join('')}`
  }
  return undefined
}

export function isTagColour(value: unknown): value is TagColour {
  return (
    typeof value === 'string' &&
    ((TAG_PALETTE as readonly string[]).includes(value) || /^#[\da-f]{6}$/.test(value))
  )
}

export function isCustomColour(colour: TagColour | undefined): colour is `#${string}` {
  return colour?.startsWith('#') ?? false
}

export function tagInk(colour: TagColour): string {
  if (!isCustomColour(colour)) return `var(--tag-${colour})`
  return `oklch(from ${colour} clamp(var(--tag-min-lightness), l, var(--tag-max-lightness)) c h)`
}

export interface Hsv {
  hue: number
  saturation: number
  value: number
}

export function hexToHsv(hex: `#${string}`, previousHue = 0): Hsv {
  const red = parseInt(hex.slice(1, 3), 16) / 255
  const green = parseInt(hex.slice(3, 5), 16) / 255
  const blue = parseInt(hex.slice(5, 7), 16) / 255
  const value = Math.max(red, green, blue)
  const chroma = value - Math.min(red, green, blue)
  const saturation = value ? chroma / value : 0
  if (!chroma) return { hue: previousHue, saturation, value }

  let sector: number
  if (value === red) sector = (green - blue) / chroma
  else if (value === green) sector = 2 + (blue - red) / chroma
  else sector = 4 + (red - green) / chroma
  return { hue: (sector * 60 + 360) % 360, saturation, value }
}

export function hsvToHex({ hue, saturation, value }: Hsv): `#${string}` {
  const channels = [5, 3, 1].map((offset) => {
    const sector = (offset + hue / 60) % 6
    const channel = value - value * saturation * Math.max(0, Math.min(sector, 4 - sector, 1))
    return Math.round(channel * 255)
      .toString(16)
      .padStart(2, '0')
  })
  return `#${channels.join('')}`
}
