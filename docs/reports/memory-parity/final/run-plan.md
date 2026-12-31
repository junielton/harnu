# Plan of the judged runs, written before any of them

- Code: `87a802732` (this branch adds only tests' fixtures and reports under `docs/`).
- One judged run per tool: set `public`, questions `holdout-final`, 3,600 pages, both tracks, two CPUs,
  `nice`. The holdout is asked once per tool. Order: Harnu, then ai-memory (`--history by-hand`).
- A run is thrown away only for: the runner stopping with an error, less than 4,000 MB of memory
  available while it runs, or the computer restarting. Never for its numbers.
- Speed: `ms.p50` of the judged runs is what the verdict command reads for 3,600 pages (one result file
  per tool and size). The separate speed runs on `public`, made last with the load below 6, are reported
  beside it. If the two disagree on whether N4 is `worse`, it is written `worse`.
- No run at 8,100 pages: `N4` at that size is `unknown`.

## Addition: the speed run at 8,100 pages (N4), written before any of its numbers

Authorised by the operator on 2026-12-31. Not started until the leader writes TURN.

**Method.** As the speed runs at 3,600: the `public` set and its questions (not the holdout), invented
data only, both tracks, `ms.p50`. Harnu first, then ai-memory, one at a time, nothing else heavy.

**Limits, the same as at 3,600, for both.** Harnu: `taskset -c 0,1 nice -n 19`. ai-memory: the same
command; the adapter gives its container `--cpus 2`, `--cpuset-cpus` with the runner's two CPUs (0,1),
4 GiB and a low CPU share. So the 3,600 numbers are not taken again.

**Code.** A clone checked out at `1f549f175`, the commit the 3,600 Harnu speed run was taken at (app
code as measured, `87a802732`), so that the two sizes of one side come from one commit. No file of the
memory search changed after it on the chapter branch.

**Memory and throwing away.** Start only with 10,000 MB available. It is read about once a minute; under
10,000 MB the run is stopped, how far it got is written down and nothing of it is judged. A run is
otherwise thrown away only for: the runner stopping with an error, or the computer restarting. Never for
its numbers, and nothing is tuned after they are seen. Start below load 10; the load before and after is
written down.

**Commands**, from the repository root (`T` is `ai-memory` or `harnu`, `X` is `--history by-hand` for
ai-memory and empty for Harnu), detached, with the log read while it runs:

```sh
B=/var/tmp/harnu-ch6/e-s8 && mkdir -p $B/tmp
git clone -q --no-local . $B/clone && git -C $B/clone checkout -q 1f549f175
ln -s "$PWD/node_modules" $B/clone/node_modules
OUT="$PWD/docs/reports/memory-parity/final"

# once per tool; zsh: ${=X} splits the words
cd $B/clone
uptime > $B/$T.before
TMPDIR=$B/tmp setsid taskset -c 0,1 nice -n 19 node scripts/memory-bench-parity.mjs \
  --tool $T ${=X} --set public --pages 8100 --out "$OUT/$T-p8100-speed.json" > $B/$T.log 2>&1 &
run=$!
while kill -0 $run 2>/dev/null; do
  free=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
  if [ $free -lt 10000 ]; then echo "stopped at $free MB" >> $B/$T.log; kill -INT $run; break; fi
  sleep 60
done
wait $run; uptime > $B/$T.after
```

`kill -INT` lets the runner close what it started, its container included.

**Open before the run: how N4 is read.** The verdict command takes one result per tool and size and
refuses two sets for one tool. The judged 3,600 files are `public+holdout-final`; these 8,100 files will
be `public`. **As the command stands it cannot read them together.** Two ways, the leader's to choose
before any number exists:

1. (proposed) a small change to `scripts/memory-bench-rows.mjs`, with a test and an amendment of the
   parity spec: `ms.p50` is read from its own pair of result files (`--harnu-speed`, `--theirs-speed`;
   3,600 and 8,100, one set, one commit per side), here the two 3,600 speed runs and the two new ones;
2. no change: run 8,100 with the `holdout-final` overlay at `e26bcc379`. This asks the holdout a second
   time, against "asked once", although no accuracy number at 8,100 is judged.
