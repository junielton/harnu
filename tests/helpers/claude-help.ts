import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ClaudeSurface } from '../../src/main/providers/claude/contract/surface'

/** The Claude contract's surface snapshot (T545 C7). */
export function claudeSurfaceSnapshot(): ClaudeSurface {
  return JSON.parse(
    readFileSync(join(__dirname, '../../src/main/providers/claude/contract/surface.json'), 'utf8')
  ) as ClaudeSurface
}

/** A commander-shaped help page listing `options` and `commands`, as `claude --help` prints. */
export function renderHelp(options: readonly string[], commands: readonly string[]): string {
  const lines = ['Usage: claude [options] [command] [prompt]', '', 'Options:']
  for (const o of options) lines.push(`  ${o}                       a description`)
  lines.push('', 'Commands:')
  for (const c of commands) lines.push(`  ${c} [options]             a description`)
  return lines.join('\n') + '\n'
}

/**
 * A `runHelp` that answers from a surface, as the installed CLI would: `--help` lists the
 * top-level options and commands, `<sub> --help` that subcommand's commands.
 */
export function helpRunnerFor(
  surface: Pick<ClaudeSurface, 'options' | 'commands'>
): (bin: string, args: string[]) => Promise<string> {
  return async (_bin, args) => {
    if (args.length === 1 && args[0] === '--help') {
      return renderHelp(surface.options, surface.commands[''] ?? [])
    }
    if (args.length === 2 && args[1] === '--help')
      return renderHelp([], surface.commands[args[0]] ?? [])
    throw new Error(`unexpected claude ${args.join(' ')}`)
  }
}
