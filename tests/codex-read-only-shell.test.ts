/**
 * T545 F6: which shell commands an armed Codex session may run. Only what Harnu knows to change
 * nothing, or to write in an allowed place; everything it cannot read for certain is refused.
 */
import { describe, expect, it } from 'vitest'
import { onlyReads } from '../src/main/providers/codex/read-only-shell'

const mayWrite = (path: string): boolean => path.startsWith('/w/.harnu/') || path === '/w/.harnu'
const reads = (command: string, cwd: string | undefined = '/w'): boolean =>
  onlyReads(command, { cwd, mayWrite })

describe('runs', () => {
  it.each([
    'ls -la src',
    'git status --short',
    'git -C /w/sub log --oneline -5',
    'git --no-pager diff HEAD~1 -- "src/a b.ts"',
    'git log --format=%H -n 1 && git show HEAD:package.json',
    'git branch --show-current',
    'git branch -a',
    'git stash list',
    'git reflog -5',
    'grep -n "\\.ts" a',
    'git stash show -p stash@{0}',
    'git worktree list',
    'git remote -v',
    "rg -n 'write|rm; touch' src | head -20",
    'grep -rn "a > b" .',
    "sed -n '1,200p' src/a.ts",
    "sed -n '$p' a; sed -n 3p a",
    'cat a.txt 2>/dev/null',
    'ls missing 2>&1 | wc -l',
    'cat < a.txt',
    'cd sub && ls',
    'find . -name "*.ts" -not -path "./node_modules/*"',
    'find . \\( -name a -o -name b \\)',
    'ps aux | grep node',
    'command -v codex',
    '/usr/bin/git diff',
    'ls \\\n  -la',
    'ls\n\npwd\n',
    'gh pr view 12 --json state',
    'echo "done $HOME ${USER}"',
    'sort a | uniq -c',
    'echo hi > .harnu/a.md',
    'echo hi >> /w/.harnu/sub/a.md 2>/dev/null',
    'mkdir -p .harnu/out && touch .harnu/out/a',
    'git diff | tee .harnu/out/a.diff',
    'cp src/a.ts .harnu/a.ts',
    'mv .harnu/a .harnu/b; rm -rf .harnu/b'
  ])('%s', (command) => {
    expect(reads(command)).toBe(true)
  })
})

describe('is refused', () => {
  it.each([
    // It writes, or may.
    'touch a',
    'npm test',
    'sh',
    'bash -i',
    'python3',
    'node',
    'git commit -m x',
    'git push',
    'git checkout -- .',
    'git branch new',
    'git branch -D old',
    'git stash',
    'git stash pop',
    'git worktree add ../x',
    'git remote add x y',
    'git reflog expire --all',
    'git tag v1',
    'git remote -v add x y',
    'git reflog --all expire',
    'git grep -nOsh x',
    'git config user.name x',
    'gh pr merge 1',
    'gh api -X POST /x',
    "sed -i '' s/a/b/ a",
    "sed -n 'w out' a",
    "sed -n '1p' -i a",
    'awk \'BEGIN{system("touch a")}\'',
    'find . -delete',
    'find . -exec touch {} ;',
    'find . -fprint out',
    'sort -o a b',
    'sort -uoa b',
    'sort --output=a b',
    'sort --com=x b',
    'uniq a b',
    'rg --pre ./x y',
    'tree -o out',
    'file -C -m x',
    'date 010100002030',
    'env touch a',
    'xargs rm',
    'bash -c "touch a"',
    'sudo ls',
    './ls',
    '/w/bin/git status',
    // git options that write or run something.
    'git diff --output=a',
    'git log --outp a',
    'git -c core.pager=x log',
    'git --exec-path=. log',
    'git grep -Osh x',
    'git diff --ext-diff',
    // Redirects.
    'echo a > b',
    'echo a >> b',
    'echo a >| b',
    'echo a &> b',
    'echo a >& b',
    'echo a > .harnu/../b',
    'echo a > $X',
    'echo a > ~/b',
    'echo a > .harnu/*',
    'cat <> a',
    'ls 2> b',
    'ls >',
    'cd .harnu; echo a > .harnu/x',
    'cp .harnu/a b',
    'cp -t src .harnu/a',
    'mv src/a .harnu/a',
    'rm .harnu/a src/a',
    'mkdir',
    'rm .harnu/a -- -x',
    'echo a > ".harnu/\\\n../b"',
    'echo a > ".harnu/\\x"',
    // One command among others.
    'ls; touch a',
    'ls && touch a',
    'ls || touch a',
    'ls | tee a',
    'ls & touch a',
    'ls\ntouch a',
    // Text a shell runs, or that Harnu cannot read.
    'echo $(touch a)',
    'echo "$(touch a)"',
    'echo `touch a`',
    'echo "`touch a`"',
    'cat <(touch a)',
    'cat <<EOF\n$(touch a)\nEOF',
    '(ls)',
    '{ ls; }',
    'ls *(e:touch a:)',
    'X=1 ls',
    'echo ${X:=1}',
    'echo $((1))',
    'echo $[1]',
    'sort {-o,a} b',
    "ls 'a\\' ; echo '; touch a; '",
    'ls # it’s',
    "echo 'open",
    'echo "open',
    'ls \\',
    'ls\r',
    'if true; then ls; fi',
    '! ls',
    '$X',
    '"l$X"',
    '',
    '  \n '
  ])('%j', (command) => {
    expect(reads(command)).toBe(false)
  })

  it('a relative write when the folder is not known', () => {
    expect(onlyReads('touch .harnu/a', { cwd: undefined, mayWrite })).toBe(false)
    expect(onlyReads('touch /w/.harnu/a', { cwd: undefined, mayWrite })).toBe(true)
  })
})
