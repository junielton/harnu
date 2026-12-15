/**
 * Automations P3 S-6: the confirm copy for `update_automation`, kept pure so a test can pin what
 * the operator reads. `projects` are the folders the automation runs in now.
 */
import { strField } from './plan-input'

export function updateAutomationConfirmPrompt(
  id: string,
  set: Record<string, unknown>,
  projects: string[]
): string {
  const lead =
    strField(set, 'mode') === 'act'
      ? `Flip automation ${id} to ACT. From its next run on, it runs with PERMISSIONS BYPASSED and the full toolset, and does NOT stop at the Approval Inbox.`
      : `Edit automation ${id}. Fields changing: ${Object.keys(set).join(', ') || '(none)'}.`
  const prompt = strField(set, 'prompt')
  const systemPrompt = strField(set, 'systemPrompt')
  const networkNote =
    set.allowNetwork === true
      ? `\n\nNETWORK ACCESS ON: from its next run on, it gets WebFetch, and can send data from files it reads to the internet.`
      : ''
  const list = (folders: string[]): string => folders.map((f) => `  ${f}`).join('\n')
  // A folders edit replaces the list, so show the whole new one: the operator approves every
  // project the automation will run in, the ones it gains included.
  const newProjects = Array.isArray(set.folders)
    ? set.folders.filter((f): f is string => typeof f === 'string')
    : undefined
  return (
    `${lead}\n\nProjects:\n${list(projects)}` +
    (newProjects !== undefined ? `\n\nNew projects:\n${list(newProjects)}` : '') +
    networkNote +
    (prompt !== undefined ? `\n\nNew prompt:\n\n${prompt}` : '') +
    (systemPrompt !== undefined ? `\n\nNew system prompt:\n\n${systemPrompt}` : '')
  )
}
