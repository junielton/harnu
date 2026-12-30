import { it } from 'vitest'
import { withholdsOutput } from '../src/main/mcp/command-withhold'
const tricks = [
  'F=a.txt; F=.env && cat $F',
  'F=a.txt; x=1 F=.env; cat $F',
  'F=a.txt; env F=.env cat $F',
  'F=a.txt; if x; then echo; fi; cat $F; F=.env',
  'F=a.txt; getopts ab F; cat $F',
  'F=a.txt; read "F"; cat $F',
  'F=a.txt; read -r "$N"; cat $F',
  'F=a.txt; "read" F; cat $F',
  'F=a.txt; builtin read F; cat $F',
  'F=a.txt; command source x; cat $F',
  'F=a.txt; e\\val x; cat $F',
  'F=a.txt; FOO=1 source x; cat $F',
  'F=a.txt; FOO=1 eval x; cat $F',
  'F=a.txt; FOO=1 read F; cat $F',
  'F=a.txt; >log source x; cat $F',
  'F=a.txt\nsource x\ncat $F',
  'true &&\nF=a.txt; cat $F',
  'false ||\n F=a.txt; cat $F',
  'false && x || F=a.txt; cat $F',
  'F=a.txt || F=.env; cat $F',
  'cd x && F=a.txt\ncat $F',
  'cd x &&\\\n F=a.txt; cat $F',
  '! F=a.txt; cat $F',
  'time F=a.txt; cat $F',
  'F=a.txt >/nope; cat $F',
  'F=a.txt < /nope; cat $F',
  'F=a.txt 2>/nope && cat $F',
  'function g { F=a.txt; }; cat $F',
  'g()\n{\n F=a.txt\n}\ncat $F',
  'select F in a; do :; done; cat $F',
  'for F in; do :; done; cat $F',
  'X=; for f in $X; do :; done; cat $f',
  "F=$'\\x2eenv'; cat $F",
  'F=a.txt; G="$F.bak"; cat ~/$G',
  'D=conf; cat $D/*',
  'D=.ssh; cat $D/id',
  'F=a.txt; cat $F $G',
  'F=a.txt; cat ${F}${G}',
  'export F=.env; cat $F',
  "F=.env; cat '$F' $F",
  'F="$(cat p)"; cat $F',
  'F=a.txt; cat <(cat $G)'
]
it('probe', () => {
  console.log(
    tricks
      .filter((c) => !withholdsOutput(c))
      .map((c) => JSON.stringify(c))
      .join('\n') || '(none kept)'
  )
})
