/**
 * Memory U3 S-1 — the typed page model, pure.
 *
 * A typed page is one file, `pages/<kind>-<slug>.md`: a decision, gotcha, rule or concept with a
 * fixed frontmatter and a markdown body that ends with the usual `> provenance:` stamp.
 *
 * A leaf module: it imports nothing, so the page gate (`memory-core.ts`) and the supersede chain
 * (`memory-entries.ts`) can both depend on it.
 */

export const TYPED_PAGE_KINDS = ['decision', 'gotcha', 'rule', 'concept'] as const
export type TypedPageKind = (typeof TYPED_PAGE_KINDS)[number]

/** `<kind>-<slug>`: the slug is lowercase ASCII words joined by single dashes. */
const TYPED_NAME = new RegExp(`^(${TYPED_PAGE_KINDS.join('|')})-[a-z0-9]+(?:-[a-z0-9]+)*$`)

/** The kind a page name (no directory, no `.md`) belongs to, or null when it is not a typed page. */
export function typedPageKind(name: string): TypedPageKind | null {
  return (TYPED_NAME.exec(name)?.[1] as TypedPageKind | undefined) ?? null
}
