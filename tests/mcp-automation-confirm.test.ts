/**
 * Automations P3 S-6: the `update_automation` confirm names what the operator approves. A folders
 * edit lists the projects the automation will run in after the edit, not only the ones it has now.
 */
import { describe, it, expect } from 'vitest'
import { updateAutomationConfirmPrompt } from '../src/main/mcp/automation-confirm'

describe('updateAutomationConfirmPrompt', () => {
  it('lists the new projects of a folders edit beside the current ones', () => {
    const prompt = updateAutomationConfirmPrompt(
      'aut-1',
      { folders: ['/work/example-web', '/work/api-gateway'] },
      ['/work/example-web']
    )
    expect(prompt).toContain('Projects:\n  /work/example-web')
    expect(prompt).toContain('New projects:\n  /work/example-web\n  /work/api-gateway')
  })

  it('shows no New projects block when the folders are not edited', () => {
    const prompt = updateAutomationConfirmPrompt('aut-1', { prompt: 'Check.' }, ['/work/portal'])
    expect(prompt).not.toContain('New projects:')
    expect(prompt).toContain('New prompt:\n\nCheck.')
  })
})
