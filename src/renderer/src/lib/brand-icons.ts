/**
 * Brand glyphs Lucide no longer ships.
 *
 * `@lucide/vue` dropped its brand icons (GitHub, Figma), so these two are built
 * here with the same `createLucideIcon` factory and the exact path data
 * `lucide-vue-next` 1.0.0 (its deprecated predecessor) used. They take the same props (`size`, `stroke-width`)
 * and render the same `lucide-<name>` class, so call sites read like any other
 * Lucide icon. design.md §5.
 */
import { createLucideIcon } from '@lucide/vue'

export const Github = createLucideIcon('github', [
  [
    'path',
    {
      d: 'M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4',
      key: 'tonef'
    }
  ],
  ['path', { d: 'M9 18c-4.51 2-5-2-7-2', key: '9comsn' }]
])

export const Figma = createLucideIcon('figma', [
  ['path', { d: 'M5 5.5A3.5 3.5 0 0 1 8.5 2H12v7H8.5A3.5 3.5 0 0 1 5 5.5z', key: '1340ok' }],
  ['path', { d: 'M12 2h3.5a3.5 3.5 0 1 1 0 7H12V2z', key: '1hz3m3' }],
  ['path', { d: 'M12 12.5a3.5 3.5 0 1 1 7 0 3.5 3.5 0 1 1-7 0z', key: '1oz8n2' }],
  ['path', { d: 'M5 19.5A3.5 3.5 0 0 1 8.5 16H12v3.5a3.5 3.5 0 1 1-7 0z', key: '1ff65i' }],
  ['path', { d: 'M5 12.5A3.5 3.5 0 0 1 8.5 9H12v7H8.5A3.5 3.5 0 0 1 5 12.5z', key: 'pdip6e' }]
])
