// Anthropic first-party API list prices, cached 2026-11-03 (USD per million tokens).
const PRICES = new Map([
  ['claude-opus-5-5', { input: 4, output: 20, cacheRead: 0.2 }],
  ['claude-sonnet-5-5', { input: 2, output: 10, cacheRead: 0.1 }],
  ['claude-haiku-5-5', { input: 0.1, output: 0.5, cacheRead: 0.01, assumedCacheRead: true }]
])

const FIVE_MINUTE_RATE = 1.25
const ONE_HOUR_RATE = 2
const MILLION = 1_000_000

export const PRICING_NOTE =
  'Estimated at Anthropic API list prices cached 2026-11-03. Cache writes use 1.25× input for 5 minutes and 2× for 1 hour, with 5 minutes assumed when no TTL split is recorded. Haiku cache reads assume 0.1× input.'

export const missingCostUsage = () => ({
  code: 'COST_USAGE_MISSING',
  message: 'Stored usage cannot establish the estimated cost of every shared run.'
})

export const unknownPrice = () => ({
  code: 'UNKNOWN_PRICE',
  message: 'A recorded model has no list price in the bake-off.'
})

/** Price one deduplicated assistant message. */
export function priceUsage(model, usage, tokens) {
  if (typeof model !== 'string' || model === '') return missingCostUsage()
  const price = PRICES.get(model)
  if (price === undefined) return unknownPrice()
  const split = usage.cache_creation
  const fiveMinutes = split?.ephemeral_5m_input_tokens
  const oneHour = split?.ephemeral_1h_input_tokens
  const hasSplit = fiveMinutes != null || oneHour != null
  const shortWrites = hasSplit ? (fiveMinutes ?? 0) : tokens.cacheWrite
  const longWrites = oneHour ?? 0
  if (
    ![tokens.input, tokens.output, tokens.cacheRead, shortWrites, longWrites].every(
      (n) => Number.isSafeInteger(n) && n >= 0
    ) ||
    shortWrites + longWrites !== tokens.cacheWrite
  ) {
    return missingCostUsage()
  }
  const assumptions = []
  if (!hasSplit && shortWrites > 0) assumptions.push('cache-write-5m')
  if (price.assumedCacheRead && tokens.cacheRead > 0) assumptions.push('haiku-cache-read')
  const usd =
    (tokens.input * price.input +
      tokens.output * price.output +
      tokens.cacheRead * price.cacheRead +
      (shortWrites * FIVE_MINUTE_RATE + longWrites * ONE_HOUR_RATE) * price.input) /
    MILLION
  return { usd, assumptions }
}
