/**
 * PR #492 review: until a provider's probe answers, the router reads Claude's declared
 * `liveness.firstEventMs`. The router keeps its own copy so it does not import the Claude adapter;
 * this pins the two together, so changing one without the other fails here.
 */
import { describe, it, expect } from 'vitest'
import { DEFAULT_FIRST_EVENT_MS } from '../src/main/adapter-router'
import { CLAUDE_MANIFEST_DEFAULTS } from '../src/main/providers/claude/adapter'

describe('the router default for the first-event deadline', () => {
  it("equals Claude's declared liveness.firstEventMs", () => {
    expect(DEFAULT_FIRST_EVENT_MS).toBe(CLAUDE_MANIFEST_DEFAULTS.liveness.firstEventMs)
  })
})
