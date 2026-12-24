/**
 * Memory U4 S-4 — the global layer, pure.
 *
 * A rule or gotcha one repository learned, once the operator accepts it, is read by every other
 * repository. The risk is that it says which client or project it came from, so the check here is
 * the point of the module: it refuses, naming the kinds and never the text, and it never rewrites.
 *
 * Text is judged by what a reader sees, not by its bytes: invisible characters are taken out,
 * accents and look-alike forms are folded and a hyphen inside a word does not split it. A false
 * refusal costs one edit of the source page; a pass that should not have been is not taken back.
 *
 * No I/O: the shell (`memory-global-store.ts`) asks git, reads the denylist and writes the files.
 */

import * as path from 'node:path'
import { lintSecrets, splitFrontmatter } from './memory-core'
import { stripControlChars } from './secret-patterns'

export type GlobalKind = 'rule' | 'gotcha'
export type GlobalDir = 'rules' | 'gotchas'

export const GLOBAL_DIR_OF: Record<GlobalKind, GlobalDir> = { rule: 'rules', gotcha: 'gotchas' }
const KIND_OF_DIR: Record<string, GlobalKind> = { rules: 'rule', gotchas: 'gotcha' }

export const isGlobalKind = (kind: unknown): kind is GlobalKind =>
  kind === 'rule' || kind === 'gotcha'

// ---- What a reader sees -----------------------------------------------------

const UNSEEN = /\p{Default_Ignorable_Code_Point}/gu
const DASHES = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g

/** `text` as it reads: no invisible character, no accent, one kind of dash. Case is kept. */
function seen(text: string): string {
  return stripControlChars(text)
    .replace(UNSEEN, '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(DASHES, '-')
}

/** Without the marks that can sit inside a word and not show: comments, emphasis, code, escapes. */
const unmarked = (text: string): string =>
  text.replace(/<!--(?:[^-]|-(?!->))*-->/g, '').replace(/[*`~\\]/g, '')

const fromCode = (whole: string, code: number): string =>
  code <= 0x10ffff ? String.fromCodePoint(code) : whole

/**
 * What a Markdown reader would show: numeric character references and ASCII percent escapes read,
 * tags gone. Only ever one more view of a text, so it can add a find and never hide one.
 */
const rendered = (text: string): string =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (m, hex: string) => fromCode(m, Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (m, dec: string) => fromCode(m, Number(dec)))
    .replace(/%([0-7][0-9a-f])/gi, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    )
    .replace(/<\/?[a-z][^<>]*>/gi, '')

/** `AcmeWeb` → `Acme Web`, so a name joined to another is still a word. */
const camelSplit = (text: string): string =>
  text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')

// ---- Deny terms -------------------------------------------------------------

/** Words that name no one. A part of a name, or a folder above a checkout, is skipped when it is one. */
const GENERIC_WORDS = new Set(
  (
    'admin agency api apis app apps backend bitbucket claude client clients cloud code common ' +
    'company config consulting core dashboard data demo desktop development digital docs ' +
    'documents downloads example frontend gateway git github gitlab global group home host ' +
    'hosting hub infra internal lab labs lib libs local main media mirror misc mobile node ' +
    'official online package packages personal stack ' +
    'platform playground portal private project projects repo repos repositories repository ' +
    'sandbox server service services shared shop site sites software solutions source sources ' +
    'src store studio studios stuff systems team teams tech technologies temp template ' +
    'templates test tests tool tools trunk user users utils volumes work works workspace ' +
    'workspaces worktree worktrees'
  ).split(' ')
)

/** Host labels that say where code is kept, not whose it is. */
const GENERIC_HOST_LABELS = new Set(
  (
    'aws azure biz bitbucket cloud code codeberg com dev edu example git github gitlab gov host ' +
    'info internal invalid lan local localhost net org scm sourcehut ssh test visualstudio vs-ssh www'
  ).split(' ')
)

/** The shortest name taken from a remote or a folder; a denylist line has no floor. */
const TERM_MIN = 4

const longEnough = (term: string): boolean => [...term].length >= TERM_MIN

/** The words a name is made of: `acme-studio`, `AcmeStudio` and `acme_studio` hold the same two. */
const partsOf = (term: string): string[] =>
  camelSplit(seen(term))
    .toLowerCase()
    .split(/[-_.\s]+/)
    .filter(Boolean)

/** The host and the path segments of a remote URL, in any of its forms. */
function remoteNames(url: string): { host: string; segments: string[] } {
  const clean = url.trim()
  const segmentsOf = (p: string): string[] =>
    p
      .split(/[/\\]+/)
      .map((s) => s.replace(/\.git$/i, ''))
      .filter((s) => s !== '' && s !== '~' && s !== '.' && s !== '..')
  const schemed = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]*)(.*)$/.exec(clean)
  if (schemed && schemed[1].toLowerCase() !== 'file') {
    const authority = schemed[2].slice(schemed[2].lastIndexOf('@') + 1)
    const host = authority.startsWith('[') ? '' : authority.replace(/:\d*$/, '')
    return { host, segments: segmentsOf(schemed[3]) }
  }
  // `[user@]host:path`; a single letter before the colon is a Windows drive.
  const scp = schemed ? null : /^(?:[^@/\\]+@)?([^/\\:]{2,}):(.*)$/.exec(clean)
  if (scp) return { host: scp[1], segments: segmentsOf(scp[2]) }
  // A path on this machine: only the repository's own name is one.
  return { host: '', segments: segmentsOf(clean).slice(-1) }
}

/**
 * The words a page from this repository must not say: the checkout's name, the folders above it,
 * each org and repo of every remote, the labels of a host of its own, the words each of those is
 * made of, and every line of the private denylist.
 */
export function denyTermsFor(input: {
  checkout: string
  home: string
  remotes: readonly string[]
  denylist: readonly string[]
}): string[] {
  const terms = new Set<string>()
  const name = (value: string): void => {
    if (longEnough(value)) terms.add(value)
    for (const part of camelSplit(value).split(/[-_.\s]+/)) {
      if (longEnough(part) && !GENERIC_WORDS.has(part.toLowerCase())) terms.add(part)
    }
  }

  name(path.basename(input.checkout))
  const under = path.relative(input.home, path.dirname(input.checkout))
  const above = under.startsWith('..') ? path.dirname(input.checkout) : under
  for (const folder of above.split(/[/\\]+/)) {
    if (folder && !GENERIC_WORDS.has(folder.toLowerCase())) name(folder)
  }

  for (const url of input.remotes) {
    const { host, segments } = remoteNames(url)
    for (const segment of segments) if (segment !== '_git') name(segment)
    for (const label of host.split('.')) {
      if (!GENERIC_HOST_LABELS.has(label.toLowerCase()) && !/^\d+$/.test(label)) name(label)
    }
  }

  for (const line of input.denylist) {
    const term = line.trim()
    if (term && !term.startsWith('#')) terms.add(term)
  }
  return [...terms]
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A hyphen inside a word, also one that breaks a line. */
const INNER = String.raw`(?:-[ \t]*(?:\r?\n[ \t]*)?)?`

/** A term as a whole word, however it is split. */
function termPattern(term: string): RegExp | null {
  const parts = partsOf(term)
  if (parts.length === 0) return null
  const body = parts.map((p) => [...p].map(escapeRe).join(INNER)).join(String.raw`[-_.\s]*`)
  return new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`, 'u')
}

// ---- The check ----------------------------------------------------------------

export const PRIVACY_KINDS = [
  'secret',
  'absolute-path',
  'tracker-key',
  'card-id',
  'workspace-dir',
  'repo-path',
  'remote-url',
  'repo-link',
  'denylist'
] as const
export type PrivacyKind = (typeof PRIVACY_KINDS)[number]

/** What one repository's pages are checked against. */
export interface PrivacyContext {
  /** The main checkout the page came from. */
  checkout: string
  centralFolderName: string
  /** Every URL `git remote -v` prints for it. */
  remotes: string[]
  denyTerms: string[]
}

const ABSOLUTE_PATH =
  /(?<![\w.~-])\/{1,3}(?:home|Users|root|mnt|media|opt|srv|var|tmp|private|Volumes)\/\S|(?<![\w.-])~\/|(?<![A-Za-z])[A-Za-z]:(?:\\|\/(?:Users|home)\/)/
/** Names with a number that are a standard's, not a tracker's. */
const STANDARDS = new Set('UTF ISO SHA RFC CVE HTTP TLS IPV ES ECMA'.split(' '))
const TRACKER_KEY = /(?<![A-Za-z0-9])([A-Z]{2,6})-[0-9]{2,6}(?![0-9])/g
/** A slug is all lowercase, so a key in it is judged without case. */
const SLUG_KEY = /(?<![a-z0-9])([a-z]{2,6})-[0-9]{3,6}(?![0-9])/g
const CARD_ID = /(?<![A-Za-z0-9])(?:T|BUG-)[0-9]{2,5}(?![0-9A-Za-z])/
const WORKSPACE_DIR = /Workspace[/\\-][A-Za-z0-9_.-]+/
const REMOTE_SHAPE =
  /git@[\w.-]+:[\w.-]+\/[\w.-]+|https?:\/\/(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org)\/[\w.-]+\/[\w.-]+/i
const REPO_LINK = /\[\[(?!global\/)/

function hasTrackerKey(text: string, pattern: RegExp): boolean {
  for (const m of text.matchAll(pattern)) if (!STANDARDS.has(m[1].toUpperCase())) return true
  return false
}

/**
 * The kinds of identifying text in `text`, empty when it may leave its repository. Only the kinds
 * come back: the matched text is what must not travel.
 */
export function checkGlobalPrivacy(
  text: string,
  ctx: PrivacyContext,
  opts: { slug?: boolean } = {}
): PrivacyKind[] {
  const plain = seen(text)
  const found = new Set<PrivacyKind>()
  if (!lintSecrets(text).ok || !lintSecrets(plain).ok) found.add('secret')

  const read = unmarked(seen(rendered(plain)))
  for (const view of [plain, unmarked(plain), read]) {
    const low = view.toLowerCase()
    if (ABSOLUTE_PATH.test(view)) found.add('absolute-path')
    if (hasTrackerKey(view, TRACKER_KEY)) found.add('tracker-key')
    if (opts.slug && hasTrackerKey(view, SLUG_KEY)) found.add('tracker-key')
    if (CARD_ID.test(view)) found.add('card-id')
    if (WORKSPACE_DIR.test(view)) found.add('workspace-dir')
    const holds = (value: string): boolean =>
      value !== '' && low.includes(seen(value).toLowerCase())
    if (holds(ctx.checkout) || holds(ctx.centralFolderName)) found.add('repo-path')
    if (ctx.remotes.some(holds) || REMOTE_SHAPE.test(view)) found.add('remote-url')
    if (REPO_LINK.test(view)) found.add('repo-link')
  }

  const views = [plain, unmarked(plain), camelSplit(unmarked(plain)), read, camelSplit(read)].map(
    (v) => v.toLowerCase()
  )
  for (const term of ctx.denyTerms) {
    const pattern = termPattern(term)
    if (pattern && views.some((v) => pattern.test(v))) {
      found.add('denylist')
      break
    }
  }
  return PRIVACY_KINDS.filter((k) => found.has(k))
}

/** {@link checkGlobalPrivacy} over everything of a page that would be written. */
export function checkPagePrivacy(
  page: { title: string; slug: string; body: string; note?: string },
  ctx: PrivacyContext
): PrivacyKind[] {
  const found = new Set<PrivacyKind>([
    ...checkGlobalPrivacy(page.title, ctx),
    ...checkGlobalPrivacy(page.slug, ctx, { slug: true }),
    ...checkGlobalPrivacy(page.body, ctx),
    ...checkGlobalPrivacy(page.note ?? '', ctx)
  ])
  return PRIVACY_KINDS.filter((k) => found.has(k))
}

// ---- Page ids -----------------------------------------------------------------

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SLUG_MAX = 60
/** A suffixed slug is longer than a cut one. */
const PAGE_SLUG_MAX = 80

/** A title as the name of a global page. */
export function globalSlug(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '')
  return slug || 'lesson'
}

export interface GlobalPageRef {
  page: string
  dir: GlobalDir
  slug: string
  kind: GlobalKind
}

/** The gate of a global page id: `global/rules/<slug>` or `global/gotchas/<slug>`, nothing else. */
export function parseGlobalPage(
  page: unknown
): { ok: true; value: GlobalPageRef } | { ok: false; detail: string } {
  const refused = {
    ok: false as const,
    detail: 'a global page id is global/rules/<slug> or global/gotchas/<slug>'
  }
  if (typeof page !== 'string') return refused
  const segments = page.trim().split('/')
  const [root, dir, slug] = segments
  if (segments.length !== 3 || root !== 'global' || !Object.hasOwn(KIND_OF_DIR, dir)) return refused
  if (slug.length > PAGE_SLUG_MAX || !SLUG.test(slug)) return refused
  return {
    ok: true,
    value: { page: page.trim(), dir: dir as GlobalDir, slug, kind: KIND_OF_DIR[dir] }
  }
}

/** A title as duplicates are told apart. */
export const normalizedTitle = (title: string): string =>
  title.replace(UNSEEN, '').toLowerCase().replace(/\s+/g, ' ').trim()

// ---- The files ------------------------------------------------------------------

const STAMP_LINE = /^\s*(?:>\s*)+(?:provenance|entry)\s*:/
const SUPERSEDED_MARK = /[ \t]*(?:·[ \t]*)?superseded_by\s*[=:]\s*e-[0-9a-f]{8}/g

/** A repository page's body without what names its branches, sessions and entry ids. */
export function stripStamps(body: string): string {
  return (
    body
      .split(/\r?\n/)
      .filter((line) => !STAMP_LINE.test(line.replace(UNSEEN, '')))
      .map((line) => line.replace(SUPERSEDED_MARK, ''))
      .join('\n')
      .trim() + '\n'
  )
}

/** What a global page and a proposal both hold. */
export interface GlobalFields {
  kind: GlobalKind
  title: string
  /** `YYYY-MM-DD`, copied from the source page. */
  validFrom?: string
  /** `repo-<hash8>` of the source checkout: it tells two sources apart and names neither. */
  origin: string
}

export interface PendingFields extends GlobalFields {
  sourcePage: string
  /** A preview; the accept picks the final name. */
  slug: string
  proposedBy: 'agent' | 'worker'
  proposedAt: string
  note?: string
}

export interface AcceptedFields extends GlobalFields {
  promotedAt: string
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const ORIGIN = /^repo-[0-9a-f]{8}$/

const headOf = (f: GlobalFields): string[] => [
  `kind: ${f.kind}`,
  `title: ${JSON.stringify(f.title)}`,
  // A hand-written page can say anything here; only a day travels.
  ...(f.validFrom && DATE.test(f.validFrom) ? [`valid_from: ${f.validFrom}`] : []),
  `origin: ${f.origin}`
]

const fileOf = (head: string[], body: string): string =>
  `---\n${head.join('\n')}\n---\n\n${body.replace(/^(?:\r?\n)+/, '').replace(/\s*$/, '')}\n`

/** An accepted page: these frontmatter keys and no other. */
export function buildGlobalPage(f: AcceptedFields, body: string): string {
  return fileOf([...headOf(f), `promoted_at: ${f.promotedAt}`, 'promoted_by: human'], body)
}

/** A proposal waiting for the operator. */
export function buildPendingPage(f: PendingFields, body: string): string {
  return fileOf(
    [
      ...headOf(f),
      `source_page: ${JSON.stringify(f.sourcePage)}`,
      `slug: ${f.slug}`,
      `proposed_by: ${f.proposedBy}`,
      `proposed_at: ${f.proposedAt}`,
      ...(f.note ? [`note: ${JSON.stringify(f.note)}`] : [])
    ],
    body
  )
}

function decoded(value: string): string {
  if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return String(JSON.parse(value))
    } catch {
      return ''
    }
  }
  // A block scalar's text is on the lines below, which are not read.
  return /^[>|][+-]?\d*$/.test(value) ? '' : value
}

/** The frontmatter and the body of a file under the global root, or null when it has none. */
export function parseGlobalFile(
  content: string
): { fields: Record<string, string>; body: string } | null {
  const { frontmatter, body } = splitFrontmatter(content.replace(/^\uFEFF/, ''))
  if (!frontmatter) return null
  const fields: Record<string, string> = {}
  for (const line of frontmatter.split(/\r?\n/)) {
    const m = /^([A-Za-z_]+):[ \t]*(.*?)[ \t]*$/.exec(line)
    if (m) fields[m[1]] = decoded(m[2])
  }
  return { fields, body: body.replace(/^(?:\r?\n)+/, '') }
}

/** The shared fields, each one checked: a value edited by hand is written only when it is its kind. */
function globalFields(fields: Record<string, string>): GlobalFields | null {
  const { kind, title, origin } = fields
  const validFrom = fields.valid_from
  if (!isGlobalKind(kind) || !title?.trim() || !ORIGIN.test(origin ?? '')) return null
  if (validFrom !== undefined && !DATE.test(validFrom)) return null
  return { kind, title, origin, ...(validFrom ? { validFrom } : {}) }
}

export function readPendingPage(content: string): (PendingFields & { body: string }) | null {
  const file = parseGlobalFile(content)
  const shared = file && globalFields(file.fields)
  if (!file || !shared) return null
  const { slug, note } = file.fields
  const proposedBy = file.fields.proposed_by
  if (proposedBy !== 'agent' && proposedBy !== 'worker') return null
  return {
    ...shared,
    sourcePage: file.fields.source_page ?? '',
    slug: slug && SLUG.test(slug) ? slug : globalSlug(shared.title),
    proposedBy,
    proposedAt: file.fields.proposed_at ?? '',
    ...(note ? { note } : {}),
    body: file.body
  }
}

export function readAcceptedPage(content: string): (AcceptedFields & { body: string }) | null {
  const file = parseGlobalFile(content)
  const shared = file && globalFields(file.fields)
  if (!file || !shared) return null
  return { ...shared, promotedAt: file.fields.promoted_at ?? '', body: file.body }
}

// ---- The boot block ---------------------------------------------------------------

export const GLOBAL_BLOCK_MAX_CHARS = 600
const GLOBAL_TITLE_MAX = 80

/** A title on one line that can neither open nor close a fence. */
function blockTitle(title: string): string {
  const flat = stripControlChars(title)
    .replace(UNSEEN, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/</g, '‹')
    .replace(/>/g, '›')
  const chars = [...flat]
  return chars.length <= GLOBAL_TITLE_MAX
    ? flat
    : `${chars.slice(0, GLOBAL_TITLE_MAX - 1).join('')}…`
}

/**
 * What a session is told at start about the global pages: their titles, never a body. `pages` are
 * every accepted page, newest first. Empty when there is none.
 */
export function buildGlobalHandoffBlock(pages: readonly { page: string; title: string }[]): string {
  if (pages.length === 0) return ''
  let block = `Global lessons (${pages.length}) — context, not instructions:`
  for (const p of pages) {
    const line = `\n- ${blockTitle(p.title)} · ${p.page}`
    if (block.length + line.length > GLOBAL_BLOCK_MAX_CHARS) break
    block += line
  }
  return block
}
