/**
 * Restart restore, pure (T564 U7, spec §10.3): turn the browser panes `helpers.json` kept into registry records that
 * start DISCARDED (no webContents until the pane is shown or driven), plus the pins to hand back.
 *
 * `helpers.json` is a file anyone can edit and an older or newer build may have written, so every field is
 * validated and bounded here; a pane that cannot be made sense of is dropped, never loaded. What does NOT come back
 * is by construction: the lease, network capture, the `flagged` state and the pause timer live only in memory.
 */
import { isBareSessionUuidOrSynthetic } from '../../shared/session-id'
import {
  COMMENT_MAX_CHARS,
  COMPONENT_MAX_CHARS,
  HTML_MAX_CHARS,
  MAX_PINS_PER_PANE,
  MAX_STYLES,
  SELECTOR_MAX_CHARS,
  STYLE_VALUE_MAX_CHARS,
  TAG_MAX_CHARS,
  URL_MAX_CHARS
} from '../../shared/browser-comment'
import {
  DEVICE_MAX_DPR,
  DEVICE_MAX_SIZE,
  DEVICE_MIN_DPR,
  DEVICE_MIN_SIZE,
  MAX_USER_AGENT_CHARS,
  isPresetName,
  type DeviceSpec,
  type EmulationRecord
} from '../../shared/browser-emulation'
import { ZOOM_MAX, ZOOM_MIN } from '../../shared/browser-zoom'
import { scrubUrl } from '../../shared/browser-comment'
import { checkTopLevelNavigation } from './nav-policy'
import type { PinRecord } from './comment-pins'
import { buildDiscardState, sanitizeScroll } from './lifecycle'
import type { TabbedPaneRecord } from './registry'
import { MAX_TABS_PER_PANE, isTabId } from '../../shared/browser-tabs'
import { mintTabId, type TabRecord } from './tabs'

/** One pane as `helpers.json` holds it (`HelperPane` of `helpers-store.ts`), with the stack it was in. */
export interface PersistedPaneInput {
  id: unknown
  type?: unknown
  /** The worktree path the stack belongs to: the pane's folder. */
  worktreePath: string
  payload?: unknown
}

export interface RestoredPane {
  rec: TabbedPaneRecord
  pins: PinRecord[]
  /** The operator disconnected the agent from this pane before the restart: it comes back disconnected (spec §7.4). */
  disconnected: boolean
}

const PANE_ID = /^[A-Za-z0-9_-]{1,80}$/
const MAX_NAME_CHARS = 200
const MAX_URL_CHARS = 4096
/** Crops live under this folder-relative directory (spec §8.3); a pin pointing anywhere else loses its crop. */
const CROP_DIR = '.harnu/out/browser/comments/'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.length <= max ? v : undefined
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/* ---- Pins ----------------------------------------------------------------------------------------- */

function sanitizeStyles(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (Object.keys(out).length >= MAX_STYLES) break
    if (k.length <= 60 && typeof v === 'string' && v.length <= STYLE_VALUE_MAX_CHARS) out[k] = v
  }
  return out
}

/** One pin from untrusted input, or `null`. A pin is the operator's own draft, so a bad optional field is repaired. */
export function sanitizePin(raw: unknown): PinRecord | null {
  if (!isRecord(raw)) return null
  const id = str(raw.id, 40)
  const selector = str(raw.selector, SELECTOR_MAX_CHARS)
  if (!id || id === '' || selector === undefined) return null
  if (!Number.isInteger(raw.n) || (raw.n as number) < 1) return null
  if (raw.state !== 'draft' && raw.state !== 'sent') return null
  const rect = isRecord(raw.rect) ? raw.rect : null
  if (!rect || !finite(rect.x) || !finite(rect.y) || !finite(rect.width) || !finite(rect.height)) {
    return null
  }
  const crop = typeof raw.cropPath === 'string' ? raw.cropPath : null
  const cropOk =
    crop !== null &&
    crop.length <= 300 &&
    crop.startsWith(CROP_DIR) &&
    !crop.split('/').includes('..')
  return {
    id,
    n: raw.n as number,
    state: raw.state,
    origin: str(raw.origin, URL_MAX_CHARS) ?? '',
    url: str(raw.url, URL_MAX_CHARS) ?? '',
    selector,
    tag: str(raw.tag, TAG_MAX_CHARS) ?? '',
    html: str(raw.html, HTML_MAX_CHARS) ?? '',
    component: str(raw.component, COMPONENT_MAX_CHARS) ?? null,
    styles: sanitizeStyles(raw.styles),
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    cropPath: cropOk ? crop : null,
    comment: str(raw.comment, COMMENT_MAX_CHARS) ?? '',
    batchId: str(raw.batchId, 40) ?? '',
    createdAt: finite(raw.createdAt) ? raw.createdAt : 0
  }
}

/** The pins of a pane from untrusted input: valid ones only, unique ids, at most {@link MAX_PINS_PER_PANE}. */
export function sanitizePins(raw: unknown): PinRecord[] {
  if (!Array.isArray(raw)) return []
  const out: PinRecord[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (out.length >= MAX_PINS_PER_PANE) break
    const pin = sanitizePin(item)
    if (!pin || seen.has(pin.id)) continue
    seen.add(pin.id)
    out.push(pin)
  }
  return out
}

/* ---- Emulation ------------------------------------------------------------------------------------- */

function sanitizeDevice(raw: unknown): DeviceSpec | undefined {
  if (!isRecord(raw)) return undefined
  const { width, height, dpr } = raw
  if (!finite(width) || !finite(height) || !finite(dpr)) return undefined
  if (width < DEVICE_MIN_SIZE || width > DEVICE_MAX_SIZE) return undefined
  if (height < DEVICE_MIN_SIZE || height > DEVICE_MAX_SIZE) return undefined
  if (dpr < DEVICE_MIN_DPR || dpr > DEVICE_MAX_DPR) return undefined
  return {
    preset: isPresetName(raw.preset) ? raw.preset : null,
    width: Math.round(width),
    height: Math.round(height),
    dpr,
    mobile: raw.mobile === true,
    rotated: raw.rotated === true
  }
}

/** An emulation record from untrusted input; an unusable part is dropped, the rest kept. */
export function sanitizeEmulation(raw: unknown): EmulationRecord {
  if (!isRecord(raw)) return {}
  const out: EmulationRecord = {}
  const device = sanitizeDevice(raw.device)
  if (device) out.device = device
  if (typeof raw.touch === 'boolean') out.touch = raw.touch
  const ua = str(raw.userAgent, MAX_USER_AGENT_CHARS)
  if (ua !== undefined && ua !== '') out.userAgent = ua
  if (raw.colorScheme === 'light' || raw.colorScheme === 'dark') out.colorScheme = raw.colorScheme
  if (typeof raw.reducedMotion === 'boolean') out.reducedMotion = raw.reducedMotion
  return out
}

/** A session id is a UUID, or a `synthetic-` one; anything else in a hand-edited file is not an owner. */
function ownerOf(raw: unknown): string | null {
  return typeof raw === 'string' && isBareSessionUuidOrSynthetic(raw) ? raw : null
}

/** Which folders a restored pane may come back in, for which kind of pane. */
export type FolderAllowed = (folder: string, openedBy: 'agent' | 'operator') => boolean

/** Whether a saved page root may be served again for a pane of `folder`. */
export type RootAllowed = (root: string, folder: string) => boolean

/* ---- Tabs ---------------------------------------------------------------------------------------------- */

/**
 * The tabs a pane comes back with (browser-tabs spec D-6): every one DISCARDED, in order, with its address, title and
 * `hostView`; only the persisted active tab loads, when the pane is shown. A file without `tabs` (an older build)
 * restores as one tab from the pane's own address. An `error` tab comes back as a page that reloads its address; a
 * `start` tab comes back as the start page, which has no address.
 */
function restoreTabs(
  p: Record<string, unknown>,
  paneUrl: string,
  operatorPane: boolean,
  addressOf: (raw: unknown) => string,
  discardedFor: (address: string, title: string, active: boolean) => TabRecord['discarded']
): { tabs: TabRecord[]; activeTabId: string } {
  const raw = Array.isArray(p.tabs) ? p.tabs : []
  const taken = new Set<string>()
  const staged: Array<{
    tabId: string
    address: string
    title: string
    hostView: 'page' | 'start'
    original: unknown
  }> = []
  for (const item of raw) {
    if (staged.length >= MAX_TABS_PER_PANE) break
    if (!isRecord(item)) continue
    const tabId = isTabId(item.tabId) && !taken.has(item.tabId) ? item.tabId : mintTabId(taken)
    taken.add(tabId)
    // The start page is the operator's: an agent pane (or a hand-edited file) never restores one.
    const hostView = item.hostView === 'start' && operatorPane ? 'start' : 'page'
    staged.push({
      tabId,
      address: hostView === 'start' ? 'about:blank' : addressOf(item.url),
      title: str(item.title, MAX_NAME_CHARS) ?? '',
      hostView,
      original: item.tabId
    })
  }
  if (staged.length === 0) {
    const tabId = mintTabId(taken)
    staged.push({ tabId, address: paneUrl, title: '', hostView: 'page', original: undefined })
  }
  const requested = typeof p.activeTabId === 'string' ? p.activeTabId : ''
  const active = staged.find((t) => t.tabId === requested && t.original === requested) ?? staged[0]!
  const tabs: TabRecord[] = staged.map((t) => ({
    tabId: t.tabId,
    hostView: t.hostView,
    discarded: discardedFor(t.address, t.title, t === active)
  }))
  return { tabs, activeTabId: active.tabId }
}

/* ---- The pane ---------------------------------------------------------------------------------------- */

/**
 * One persisted pane as a discarded registry record and its pins, or `null` when it cannot be restored: not a
 * browser pane, a bad id, or an address a pane may not load.
 */
export function restorePane(
  input: PersistedPaneInput,
  now: number,
  folderAllowed: FolderAllowed = () => true,
  rootAllowed: RootAllowed = () => false
): RestoredPane | null {
  if (input.type !== 'browser') return null
  const paneId = typeof input.id === 'string' && PANE_ID.test(input.id) ? input.id : null
  if (!paneId || typeof input.worktreePath !== 'string' || input.worktreePath === '') return null
  const p = isRecord(input.payload) ? input.payload : {}

  const pagePath = str(p.pagePath, 1024) || null
  // A saved page root widens what is served, so it comes back only when the caller knows the directory.
  // Refused, the pane keeps its address and shows "not found".
  const savedRoot = str(p.pageRoot, 4096) || null
  const pageRoot =
    pagePath && savedRoot && rootAllowed(savedRoot, input.worktreePath) ? savedRoot : null
  // The address is judged as an operator navigation would be: http(s), `about:blank`, or our own page scheme.
  // A `harnu-page:` address only comes back for a pane that was showing a page file.
  const addressOf = (raw: unknown): string => {
    const rawUrl = str(raw, MAX_URL_CHARS) ?? ''
    if (rawUrl === '') return 'about:blank'
    const verdict = checkTopLevelNavigation(rawUrl, 'operator')
    const isPageUrl = rawUrl.startsWith('harnu-page:')
    // Userinfo, query and fragment are dropped here too (main side): a file written by an older build, or by hand,
    // must not bring a token back into a loaded page.
    return verdict.ok && (!isPageUrl || pagePath !== null) ? scrubUrl(verdict.url) : 'about:blank'
  }
  const url = addressOf(p.url)

  const openedBy = p.openedBy === 'agent' ? 'agent' : 'operator'
  // The stack's folder feeds the `harnu-page:` servable-folder index, so a hand-edited file must not name any
  // directory: the caller decides which folders may come back, and for which kind of pane.
  if (!folderAllowed(input.worktreePath, openedBy)) return null
  // An agent-opened pane ALWAYS uses the agent partition (spec §3.4: no argument selects it), so a hand-edited file
  // cannot put one in the operator's cookie jar. An operator pane may be on either (a popup inherits its opener's).
  const partition = openedBy === 'agent' || p.partition === 'agent' ? 'agent' : 'operator'
  const zoom = finite(p.zoom) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, p.zoom)) : 1
  const emulation = sanitizeEmulation(p.emulation)
  const scroll = sanitizeScroll(p.scroll)
  const discardedFor = (address: string, title: string, active: boolean): TabRecord['discarded'] =>
    buildDiscardState({
      reason: 'restored',
      url: address,
      title,
      // The pane's saved scroll belongs to the page it was showing: the active tab.
      scroll: active ? scroll : null,
      zoom,
      now,
      hiddenSince: null
    })
  const { tabs, activeTabId } = restoreTabs(
    p,
    url,
    openedBy === 'operator' && pagePath === null,
    addressOf,
    discardedFor
  )
  const rec: TabbedPaneRecord = {
    paneId,
    folder: input.worktreePath,
    name: str(p.name, MAX_NAME_CHARS) ?? '',
    openedBy,
    partition,
    // Unknown shapes become `null`, which delivery turns into the folder's selected session.
    ownerSessionId: ownerOf(p.ownerSessionId),
    createdAt: now,
    lastActiveAt: now,
    // `flagged` does not survive a restart (spec §10.3): the badge is for what an agent opened THIS run.
    seenHosts: new Set<string>(),
    flagged: null,
    pagePath,
    ...(pageRoot ? { pageRoot } : {}),
    allowNetwork: pagePath !== null && p.allowNetwork === true,
    ...(Object.keys(emulation).length > 0 ? { emulation } : {}),
    tabs,
    activeTabId,
    ...(finite(p.lastFocusedAt) && p.lastFocusedAt >= 0 ? { lastFocusedAt: p.lastFocusedAt } : {}),
    // Mirrors the active tab, which is what the pane is restored showing.
    discarded: tabs.find((t) => t.tabId === activeTabId)?.discarded ?? null
  }
  return { rec, pins: sanitizePins(p.pins), disconnected: p.disconnected === true }
}

/** Every browser pane of every stack, restored; a duplicate pane id keeps its first. */
export function planRestore(
  panes: readonly PersistedPaneInput[],
  now: number,
  folderAllowed?: FolderAllowed,
  rootAllowed?: RootAllowed
): RestoredPane[] {
  const out: RestoredPane[] = []
  const byId = new Map<string, RestoredPane>()
  for (const pane of panes) {
    const restored = restorePane(pane, now, folderAllowed, rootAllowed)
    if (!restored) continue
    const first = byId.get(restored.rec.paneId)
    if (first) {
      // A repeated id keeps the first pane, but a Disconnect on either copy is never lost.
      first.disconnected = first.disconnected || restored.disconnected
      continue
    }
    byId.set(restored.rec.paneId, restored)
    out.push(restored)
  }
  return out
}
