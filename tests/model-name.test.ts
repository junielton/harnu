import { describe, expect, it } from 'vitest'
import { modelGeneration, prettyModelName } from '../src/shared/model-name'

describe('prettyModelName', () => {
  it('names every family the context window knows about', () => {
    expect(prettyModelName('claude-mythos-5-2')).toBe('Mythos 5.2')
    expect(prettyModelName('claude-fable-5-2')).toBe('Fable 5.2')
    expect(prettyModelName('claude-opus-4-8[1m]')).toBe('Opus 4.8')
  })

  it('shows an id it does not recognise as it is', () => {
    expect(prettyModelName('gpt-5')).toBe('gpt-5')
  })
})

describe('modelGeneration', () => {
  it('reads the major version of a known family', () => {
    expect(modelGeneration('claude-mythos-5-2')).toBe(5)
    expect(modelGeneration('claude-haiku-4-5')).toBe(4)
    expect(modelGeneration('claude-sonnet-5[1m]')).toBe(5)
  })

  it('is null for an unknown family', () => {
    expect(modelGeneration('claude-instant-1')).toBeNull()
    expect(modelGeneration('gpt-5')).toBeNull()
  })
})
