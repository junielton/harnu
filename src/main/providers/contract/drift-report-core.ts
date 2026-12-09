/**
 * What a provider's drift watcher writes (T545 C7, generalized in D1; spec §5.11 layer 3): a
 * Markdown summary for the run page and at most two issues per version, one per kind,
 * deduplicated by what drifted: each body carries a fingerprint of its items, so a later release
 * with the same drift files nothing new.
 *
 * | Diff                                     | Result                                  |
 * | ---------------------------------------- | --------------------------------------- |
 * | Declared usage removed or renamed        | `provider-break` issue                  |
 * | Something added                          | `provider-new-capability` issue         |
 * | A change outside declared usage          | Nothing (the run summary lists it)      |
 *
 * Pure: the workflow files the issues, this module only words them.
 */
import { createHash } from 'node:crypto'
import { hasAdditions, hasBreak, type SurfaceDiff } from './surface-core'

export interface DriftIssue {
  title: string
  label: 'provider-break' | 'provider-new-capability'
  /**
   * A hash of the items this issue reports, not of the version: the diff is always taken
   * against the same snapshot, so every release until it is refreshed shows the same drift.
   */
  fingerprint: string
  /**
   * The hidden line carrying the fingerprint, as it appears in `body`. The workflow searches
   * existing issues (open or closed) for exactly this string, so it is the only copy of the format.
   */
  marker: string
  body: string
}

export interface DriftReporter {
  driftIssueTitle(version: string, label: DriftIssue['label']): string
  driftIssueMarker(label: DriftIssue['label'], fp: string): string
  driftIssues(diff: SurfaceDiff, runUrl?: string): DriftIssue[]
  driftSummary(diff: SurfaceDiff, hookEventsSource: string | null): string
}

export interface DriftProvider {
  /** The provider id, in the marker and the fingerprint. */
  id: string
  /** The CLI's name, as a person reads it: `Claude Code`, `Copilot CLI`. */
  displayName: string
  /** The contract directory, repo-relative, with a trailing slash. */
  contractDir: string
}

function list(items: string[]): string {
  return items.map((x) => `- \`${x}\``).join('\n')
}

function section(title: string, items: string[]): string {
  return items.length ? `**${title}**\n\n${list(items)}\n` : ''
}

export function createDriftReporter(p: DriftProvider): DriftReporter {
  const CONTRACT = p.contractDir

  function driftIssueTitle(version: string, label: DriftIssue['label']): string {
    return label === 'provider-break'
      ? `[provider-drift] ${p.displayName} ${version} drops something Harnu uses`
      : `[provider-drift] ${p.displayName} ${version} adds to its surface`
  }

  function fingerprint(label: DriftIssue['label'], items: string[]): string {
    return createHash('sha256')
      .update(`${p.id}\n${label}\n${[...items].sort().join('\n')}`)
      .digest('hex')
      .slice(0, 16)
  }

  function driftIssueMarker(label: DriftIssue['label'], fp: string): string {
    return `<!-- provider-drift:${p.id}:${label}:${fp} -->`
  }

  function driftIssues(diff: SurfaceDiff, runUrl?: string): DriftIssue[] {
    const run = runUrl ? `\n\nRun: ${runUrl}` : ''
    const out: DriftIssue[] = []
    if (hasBreak(diff)) {
      const rows = diff.removedDeclared
        .map(
          (m) =>
            `| ${m.kind} | \`${m.name}\` | ${m.usedBy} | ${m.gates.length ? m.gates.join(', ') : 'none'} |`
        )
        .join('\n')
      const fp = fingerprint(
        'provider-break',
        diff.removedDeclared.map((m) => `${m.kind}:${m.name}`)
      )
      const marker = driftIssueMarker('provider-break', fp)
      out.push({
        label: 'provider-break',
        title: driftIssueTitle(diff.to, 'provider-break'),
        fingerprint: fp,
        marker,
        body:
          `${p.displayName} ${diff.to} no longer lists part of the surface Harnu declares it depends on ` +
          `(snapshot: ${diff.from}).\n\n` +
          `| Kind | Name | Used by | Capability switched off by the probe |\n| --- | --- | --- | --- |\n${rows}\n\n` +
          `On a machine with this version the adapter's probe turns the listed capabilities off, so ` +
          `the feature disappears instead of breaking. Check whether the item was renamed, update ` +
          `the code that passes it and the declared usage in \`${CONTRACT}contract.ts\`, then ` +
          `refresh \`surface.json\` (see \`docs/dev/provider-drift.md\`).${run}\n\n` +
          marker
      })
    }
    if (hasAdditions(diff)) {
      const fp = fingerprint('provider-new-capability', [
        ...diff.added.options.map((x) => `option:${x}`),
        ...diff.added.commands.map((x) => `command:${x}`),
        ...diff.added.hookEvents.map((x) => `hook:${x}`)
      ])
      const marker = driftIssueMarker('provider-new-capability', fp)
      out.push({
        label: 'provider-new-capability',
        title: driftIssueTitle(diff.to, 'provider-new-capability'),
        fingerprint: fp,
        marker,
        body:
          `${p.displayName} ${diff.to} adds to the surface recorded for ${diff.from}. Nothing breaks; ` +
          `this is a prompt to look for something Harnu could use.\n\n` +
          section('Options', diff.added.options) +
          section('Commands', diff.added.commands) +
          section('Hook events', diff.added.hookEvents) +
          `\nTo record it, refresh \`${CONTRACT}surface.json\` (see \`docs/dev/provider-drift.md\`).${run}\n\n` +
          marker
      })
    }
    return out
  }

  function driftSummary(diff: SurfaceDiff, hookEventsSource: string | null): string {
    const lines = [`## ${p.displayName} drift: ${diff.from} (snapshot) → ${diff.to} (latest)`, '']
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

  return { driftIssueTitle, driftIssueMarker, driftIssues, driftSummary }
}
