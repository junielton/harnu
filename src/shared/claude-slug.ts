/**
 * The Claude project slug (T545 B2): the one encoder the main process and the renderer share.
 *
 * Claude Code stores each project under `~/.claude/projects/<slug>/`, where `<slug>` is the cwd
 * with **every non-alphanumeric character** replaced by `-`: `/`, `\`, `.`, `@`, spaces,
 * underscores and any existing `-` all become `-`; case is preserved. Confirmed against real slug
 * directories (`/home/u/example.com.br/www` → `-home-u-example-com-br-www`, `…/.claude/skills` →
 * `…--claude-skills`). The match is per JavaScript string code unit, so a character outside the BMP becomes
 * two dashes.
 *
 * The mapping is many-to-one (`a-b`, `a/b` and `a.b` all encode to `a-b`): use it to test a known
 * candidate path against a slug, never to recover the path. There is deliberately no decoder here.
 */
export function encodePathToSlug(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, '-')
}
