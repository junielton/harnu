/**
 * The vendor's `settings.json` schema (T545 E7, plan E7-3), read for the one thing the drift job
 * compares: the names of its top-level settings. `agy`'s help documents no key list. Pure: no I/O.
 */

/**
 * The sorted keys of the schema's `properties`, without the `$schema` pointer (not a setting). Null
 * when `text` is not such a schema (an HTML error page, `{}`): no list is not every key removed.
 */
export function parseAntigravitySettingsSchema(text: string): string[] | null {
  let schema: unknown
  try {
    schema = JSON.parse(text)
  } catch {
    return null
  }
  const properties = (schema as { properties?: unknown } | null)?.properties
  if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
    return null
  }
  const keys = Object.keys(properties)
    .filter((k) => k !== '$schema')
    .sort()
  return keys.length > 0 ? keys : null
}
