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

**How N4 is read** (the leader's choice, made before any of these numbers exist). The judged 3,600 files
are `public+holdout-final` and these are `public`, so speed is read from a pair of its own, with the
two 3,600 speed runs and the two new ones. Only `ms.*` keys come from the pair; the judged runs are
printed beside it, and N4 is `worse` if either says so. From the repository root, `F` being this
folder:

```sh
F=docs/reports/memory-parity/final
node scripts/memory-bench-rows.mjs \
  --harnu $F/harnu-p3600-judged.json --theirs $F/ai-memory-p3600-judged.json \
  --harnu-speed $F/harnu-p3600-speed.json --harnu-speed $F/harnu-p8100-speed.json \
  --theirs-speed $F/ai-memory-p3600-speed.json --theirs-speed $F/ai-memory-p8100-speed.json \
  --verdicts $F/verdicts.json > $F/verdict-output.md
```

## Added at TURN, before the first 8,100 number

- **Start:** below load 10; if the load does not get there within 20 minutes, start anyway, record it
  and say the computer was busy.
- **Comparable load.** The watcher writes the 1-minute load once a minute; a run's load is the mean of
  those lines. If one tool's run had a load more than twice the other's, that is said beside N4 and
  Harnu's run (the short one) is repeated under the closer load. Both files are kept and both reported.
  This is the only repeat allowed.
- The commands above run as one detached script, so that the watcher outlives a foreground command.

## During the run

- 20:13: started with the load at 14, after 20 minutes above 10 (busy computer).
- 21:57: the first ai-memory run **stopped with an error and is thrown away**; it wrote no result and no
  time. Every page was stored (8,000 reported of 8,100), the adapter restarted the server, and the first
  call after the restart gave up after the client's own 3 seconds (`Connection refused`). Run again once,
  with the same command and no change; this replaces the thrown-away run and is not the load repeat.
- 22:03: whose 3 seconds they are, checked before going on. They are ai-memory's own: its command-line
  client gives up after 3 s, and the adapter asks the server once after the restart. The same adapter
  passed that step at 8,100 pages in the baseline run and in the three 3,600-page runs, and the failed
  run's load at that moment was 8. Taken as a one-off of ai-memory's limit: the second run goes on
  unchanged. If it fails again, N4 stays `unknown` and no third run is made without the leader's word.
  The failed run's log is `ai-memory-p8100-first-run.log`.
- 23:33: the second ai-memory run finished (exit 0). Mean load 13.1 (Harnu) and 10.9 (ai-memory): no
  load repeat.
