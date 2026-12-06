/**
 * What the drift watcher writes (T545 C7, spec §5.11 layer 3): a Markdown summary for the run
 * page and at most two issues per version, one per kind, deduplicated by title.
 *
 * | Diff                                     | Result                                  |
 * | ---------------------------------------- | --------------------------------------- |
 * | Declared usage removed or renamed        | `provider-break` issue                  |
 * | Something added                          | `provider-new-capability` issue         |
 * | A change outside declared usage          | Nothing (the run summary lists it)      |
 *
 * Pure: the workflow files the issues, this module only words them.
 */
import { hasAdditions, hasBreak, type SurfaceDiff } from './surface'

export interface DriftIssue {
  /** Stable per provider, version and kind: the workflow skips a title that already exists. */
  title: string
  label: 'provider-break' | 'provider-new-capability'
  body: string
}

const CONTRACT = 'src/main/providers/claude/contract/'

function list(items: string[]): string {
  return items.map((x) => `- \`${x}\``).join('\n')
}

function section(title: string, items: string[]): string {
  return items.length ? `**${title}**\n\n${list(items)}\n` : ''
}

export function driftIssueTitle(version: string, label: DriftIssue['label']): string {
  return label === 'provider-break'
    ? `[provider-drift] Claude Code ${version} drops something Harnu uses`
    : `[provider-drift] Claude Code ${version} adds to its surface`
}

export function driftIssues(diff: SurfaceDiff, runUrl?: string): DriftIssue[] {
  const run = runUrl ? `\n\nRun: ${runUrl}` : ''
  const out: DriftIssue[] = []
  if (hasBreak(diff)) {
    const rows = diff.removedDeclared
      .map(
        (m) =>
          `| ${m.kind} | \`${m.name}\` | ${m.usedBy} | ${m.gates.length ? m.gates.join(', ') : 'none'} |`
      )
      .join('\n')
    out.push({
      label: 'provider-break',
      title: driftIssueTitle(diff.to, 'provider-break'),
      body:
        `Claude Code ${diff.to} no longer lists part of the surface Harnu declares it depends on ` +
        `(snapshot: ${diff.from}).\n\n` +
        `| Kind | Name | Used by | Capability switched off by the probe |\n| --- | --- | --- | --- |\n${rows}\n\n` +
        `On a machine with this version the adapter's probe turns the listed capabilities off, so ` +
        `the feature disappears instead of breaking. Check whether the item was renamed, update ` +
        `the code that passes it and the declared usage in \`${CONTRACT}contract.ts\`, then ` +
        `refresh \`surface.json\` (see \`docs/dev/provider-drift.md\`).${run}`
    })
  }
  if (hasAdditions(diff)) {
    out.push({
      label: 'provider-new-capability',
      title: driftIssueTitle(diff.to, 'provider-new-capability'),
      body:
        `Claude Code ${diff.to} adds to the surface recorded for ${diff.from}. Nothing breaks; ` +
        `this is a prompt to look for something Harnu could use.\n\n` +
        section('Options', diff.added.options) +
        section('Commands', diff.added.commands) +
        section('Hook events', diff.added.hookEvents) +
        `\nTo record it, refresh \`${CONTRACT}surface.json\` (see \`docs/dev/provider-drift.md\`).${run}`
    })
  }
  return out
}

export function driftSummary(diff: SurfaceDiff, hookEventsSource: string | null): string {
  const lines = [`## Claude Code drift: ${diff.from} (snapshot) → ${diff.to} (latest)`, '']
  if (!hasBreak(diff) && !hasAdditions(diff)) {
    lines.push('No change to the declared usage and nothing added.', '')
  }
  if (hasBreak(diff)) {
    lines.push('**Declared usage removed (provider-break):**', '')
    for (const m of diff.removedDeclared) lines.push(`- ${m.kind} \`${m.name}\`: ${m.usedBy}`)
    lines.push('')
  }
  lines.push(
    section('Added options', diff.added.options),
    section('Added commands', diff.added.commands),
    section('Added hook events', diff.added.hookEvents),
    section('Removed, outside the declared usage', [
      ...diff.removedOther.options,
      ...diff.removedOther.commands,
      ...diff.removedOther.hookEvents
    ])
  )
  lines.push(`Hook events read from: ${hookEventsSource ?? 'nothing (hooks not compared)'}`, '')
  return (
    lines
      .filter((l, i, a) => !(l === '' && a[i - 1] === ''))
      .join('\n')
      .trimEnd() + '\n'
  )
}
