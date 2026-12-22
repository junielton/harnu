# Where the echo time goes with ten terminals on screen

A measurement for S-6 of the typing-path spec (`docs/specs/2026-12-09-typing-path/spec.md`), taken before
S-6 was built. The "shown" layout of `scripts/dev/echo-latency-live.mjs` (ten streaming helper shells and
the echo terminal, each in its own tab group) read a keystroke-to-echo p95 of 146 to 211 ms (AC-30, see
`perf-suite.md`). This answers why, and whether capping output in flight would fix it.

## Conclusion

- **The echo waits in the renderer, not on the way there.** From the key to the host sending the echo is
  about 1 ms. Then the chunk waits for the renderer's main thread: 76 to 94 % of the whole gap.
- **With DOM terminals, most of that thread is drawing.** Style, layout, paint and the DOM renderer's script
  took 62 to 64 % of the main thread at full stream rate (style recalculation alone about 40 %). Parsing
  took 9 to 20 %.
- **WebGL for the helper shells brings the p95 under 50 ms.** 15.8, 16.2, 24.9 and 30.7 ms in four runs,
  against 29.6 to 280.1 ms (median 149) in six DOM runs.
- **The S-6 cap as specified (512 KiB per PTY, 8 MiB in total) would do little or nothing.** The peak in
  flight stayed below both caps in every traced run but one, where one PTY reached 591 KiB and the total
  4.6 MiB.
- **Ten times less output is not a reliable fix** with DOM terminals: p95 18.4, 37.8 and 106.7 ms.
- **One visible streaming terminal already passes:** p95 22.5, 30.7 and 32.2 ms.

So the fix to scope is **WebGL for visible helper shells**, not the byte cap. A byte cap may still matter on
a slower machine, with a much smaller limit than S-6's; that was not measured.

| claim                                     | how sure           | why                                                                                       |
| ----------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------- |
| the wait is on the renderer's main thread | high               | four traces with host and renderer timestamps agree; the host side is about 1 ms in each  |
| DOM style and layout is the largest cost  | high               | four DOM traces, from the Chrome timeline's own events, not sampling                      |
| S-6's caps rarely or never engage         | high for this load | counted bytes in four traces; S-6 itself was not built                                    |
| WebGL gets p95 under 50 ms here           | medium to high     | four of four untraced runs; but the switch was a measurement hack, on one machine and GPU |
| WebGL is enough on a slower machine       | low                | with WebGL the main thread was still 86 % busy in the traced run                          |

## Method

Build: Harnu 0.3.49 at `a0d7a51e2`, packaged, `is.dev=false`, built with `VITE_HARNU_ECHO_PROBE=1`, plus the
local changes below (not committed). Machine: 20 x i5-14600KF, 63 GiB, NVIDIA GeForce RTX 5070 (driver
595.112.07), Linux 7.0.0-48, in use by other work. Build and runs under `nice -n 19`. Display: a virtual KWin
output drawn by the real GPU, so nothing appeared on the real screen. Window 2560x1440, the "shown" layout
only. Each run is 200 keys sent from main (`ac2`, the D-6 number) and 200 sent by the page (`quiet`).

```bash
VITE_HARNU_ECHO_PROBE=1 nice -n 19 npm run build:unpack
dbus-run-session -- kwin_wayland --virtual --width 2560 --height 1440 --no-lockscreen --no-global-shortcuts \
  --socket wayland-probe --exit-with-session <a script that unsets DISPLAY, then runs:>
  node scripts/dev/echo-latency-live.mjs --layouts shown --runs ac2,quiet
# one visible streaming terminal:   add --streams 1
# the time split (one traced run):  add --trace /tmp/t.json, then
node scripts/dev/echo-trace-split.mjs /tmp/t.json [--host-log /tmp/host.log]
```

`--layouts`, `--runs` and `--trace` came with this measurement. Without `--host-log` and the marks below, the
split gives the main-thread categories but not the stages or the bytes in flight.

### Local changes used for the runs (reverted)

- **Stage timestamps.** In `pty-host/core.ts`, one line appended to a file on each write of the echo key and
  on each flush, with `process.hrtime` (the trace's clock); the same in `tests/fixtures/echo-token.mjs` on
  each key read. In the renderer, marks when the echo chunk arrived (`harnu-recv`), a frame after it was
  parsed (`harnu-paint`: `requestAnimationFrame`, then a `setTimeout`) and, in traced runs only, when each
  streamer chunk was parsed (`harnu-p`, from an empty `term.write` callback in `HelperPane.vue`).
- **Experiment A (WebGL).** After the layout was on screen, each helper terminal got
  `acquireGpuRenderer(term, …)` and a refit measured with the GPU cell size.
- **Experiment B (ten times less output).** `INTERVAL_MS` in `tests/fixtures/stream-output.mjs` from 5 to
  50 ms: each streamer wrote 80 KiB/s in place of about 790.

## Latency, untraced runs

Milliseconds. "Load" is the one-minute load average before the `ac2` run and after the `quiet` run. "Key to
frame" is the `ac2` key to the first frame after its echo was parsed, closer to what the operator sees; the
D-6 number stops at the parse.

| condition            | run | load     | ac2 p50 | ac2 p95 | ac2 max | quiet p50 | quiet p95 | key to frame p95 |
| -------------------- | --- | -------- | ------- | ------- | ------- | --------- | --------- | ---------------- |
| DOM, 10 streams      | 1   | 6.6, 6.8 | 13.8    | 68.9    | 239.3   | 1.6       | 43.0      | 126.8            |
| DOM, 10 streams      | 2   | 6.8, 6.9 | 15.2    | 79.2    | 268.1   | 1.8       | 89.5      | 136.3            |
| DOM, 10 streams      | 3   | 9.8, 7.5 | 13.4    | 29.6    | 87.8    | 11.7      | 111.9     | 66.5             |
| DOM, 10 streams      | 4   | 5.6, 6.6 | 19.2    | 241.5   | 458.8   | 12.8      | 103.8     | 375.0            |
| DOM, 10 streams      | 5   | 6.8, 5.8 | 33.6    | 218.3   | 315.5   | 10.4      | 95.0      | 342.7            |
| DOM, 10 streams      | 6   | 6.8, 7.3 | 36.8    | 280.1   | 492.1   | 12.2      | 120.6     | 415.2            |
| A: WebGL, 10 streams | 1   | 8.7, 9.2 | 8.6     | 15.8    | 29.1    | 0.7       | 13.8      | 34.7             |
| A: WebGL, 10 streams | 2   | 6.5, 6.0 | 9.4     | 16.2    | 26.9    | 0.5       | 4.2       | 35.4             |
| A: WebGL, 10 streams | 3   | 7.5, 7.8 | 12.4    | 24.9    | 41.6    | 4.3       | 20.6      | 62.0             |
| A: WebGL, 10 streams | 4   | 9.6, 8.4 | 13.1    | 30.7    | 58.9    | 7.5       | 26.1      | 68.9             |
| B: DOM, output / 10  | 1   | 8.0, 7.2 | 13.9    | 18.4    | 61.5    | 0.5       | 9.4       | 39.8             |
| B: DOM, output / 10  | 2   | 5.7, 6.5 | 14.8    | 37.8    | 131.1   | 0.6       | 33.2      | 62.2             |
| B: DOM, output / 10  | 3   | 7.9, 7.1 | 24.2    | 106.7   | 219.3   | 12.8      | 75.6      | 169.4            |
| DOM, 1 stream        | 1   | 6.9, 6.5 | 3.8     | 22.5    | 53.5    | 0.7       | 24.0      | 36.3             |
| DOM, 1 stream        | 2   | 6.5, 8.3 | 6.3     | 32.2    | 43.4    | 0.8       | 30.8      | 45.7             |
| DOM, 1 stream        | 3   | 6.2, 6.1 | 17.3    | 30.7    | 40.5    | 15.8      | 25.5      | 44.5             |

In the one-stream runs the terminal is large (1088x1360 px); in the others each is about 519x408 px.

Another session ran the same script on the machine for about ten minutes, over run 2 of each condition and
the DOM A trace; those runs sit inside the ranges of the others.

One more DOM run, on an intermediate build of the same day, read 149.2 ms and is not in the table. The DOM numbers vary a lot between runs (p95 29.6 to 280.1 ms) at the same load. The main thread is close to
full (89 to 97 % busy in the traces), where a queue's waiting time swings widely.

## Where a slow echo's time goes

Traced runs. **Tracing slows the app, so these show proportions, not latencies** (their `ac2` p95 was 48.5,
379.2 and 262.4 ms for DOM, 50.5 ms for WebGL, 128.6 ms for output / 10). "DOM C" is a build without the
local changes, so it has no stages.

### Stages of the keys over 50 ms (mean ms)

| stage                                                   | DOM A | DOM B | WebGL | DOM, output / 10 |
| ------------------------------------------------------- | ----- | ----- | ----- | ---------------- |
| keys over 50 ms, of 200                                 | 10    | 90    | 11    | 62               |
| gap                                                     | 99.3  | 191.4 | 67.4  | 89.8             |
| key to the host                                         | 0.4   | 0.5   | 0.7   | 0.4              |
| host to the echo program                                | 0.4   | 0.4   | 0.5   | 0.6              |
| echo program to the host sending                        | 0.4   | 0.5   | 0.5   | 0.4              |
| host sending to the renderer's handler (port and queue) | 83.7  | 141.4 | 57.3  | 81.2             |
| handler to xterm having parsed it                       | 14.4  | 48.6  | 8.4   | 7.3              |

### The renderer's main thread during those gaps (share of the gap)

| category                | DOM A | DOM B | DOM C | WebGL | DOM, output / 10 |
| ----------------------- | ----- | ----- | ----- | ----- | ---------------- |
| style recalculation     | 47 %  | 42 %  | 47 %  | 1 %   | 66 %             |
| layout                  | 6 %   | 5 %   | 5 %   | 1 %   | 5 %              |
| paint and composite     | 8 %   | 8 %   | 8 %   | 14 %  | 9 %              |
| xterm renderer (script) | 5 %   | 4 %   | 4 %   | 7 %   | 5 %              |
| xterm parse             | 21 %  | 27 %  | 26 %  | 48 %  | 4 %              |
| GC and other script     | 4 %   | 6 %   | 2 %   | 7 %   | 2 %              |
| other native            | 8 %   | 8 %   | 8 %   | 18 %  | 7 %              |
| idle                    | 0 %   | 0 %   | 0 %   | 4 %   | 1 %              |

Over the whole traced run, not only the slow keys, the thread was idle 11.2, 2.7 and 4.9 % of the time (DOM A,
B, C), 14.1 % with WebGL and 5.5 % with output / 10.

In the traces with local changes, "other script" includes the probe's own `performance.mark` calls.

With DOM terminals the main thread ran 50 to 82 style recalculations a second (median about 4.9 ms, about
1,490 elements each) at full rate. With one tenth of the output it still ran 38 a second (median 10.7 ms): a
terminal that got any output since the last frame redraws its visible rows, so drawing does not fall with
the byte rate until terminals sit still between frames. That is also why experiment B is not a reliable fix.

## Bytes in flight

Streamer output sent by the host and not yet parsed by xterm, from the traced runs. An S-6 acknowledgement
would be later still (its timer is 100 ms), so S-6 would count somewhat more than this.

| traced run       | one PTY, peak | all PTYs, peak | all PTYs, p95 | host send to parsed, p95 |
| ---------------- | ------------- | -------------- | ------------- | ------------------------ |
| DOM A            | 227 KiB       | 1,918 KiB      | 619 KiB       | 74 ms                    |
| DOM B            | 591 KiB       | 4,654 KiB      | 3,398 KiB     | 422 ms                   |
| WebGL            | 121 KiB       | 861 KiB        | 620 KiB       | 81 ms                    |
| DOM, output / 10 | 28 KiB        | 227 KiB        | 130 KiB       | 164 ms                   |
| S-6 cap          | 512 KiB       | 8,192 KiB      |               |                          |

The echo's chunk waits behind what is already queued on the same thread, so a cap helps only if it is well
below these numbers. S-6's reserve lets echo be sent past a cap; it does not move it ahead of output already
queued.

## For whoever builds the WebGL change

- `HelperPane.vue`'s `fitHelper` calls `measureXtermCells` without the GPU terminal. A helper with a WebGL
  context then finds no DOM row to measure, falls back to the estimate and sizes 32 rows where 24 fit.
  `TerminalPane` passes the terminal; helpers must too.
- Ten helpers and the echo terminal held 11 live contexts and none was lost. Chromium caps live contexts at
  about 16, so more visible terminals than that would fall back to DOM, and hidden tabs have to give their
  context back (S-7's budget check covers this).
- With the same pane area, the WebGL grid was 70 to 71 columns by 24 rows against the DOM's 63 by 24: its
  cell is narrower.

## Not measured

- WebGL acquired and released by the real tab lifecycle, or with more than eleven contexts.
- A machine without a fast GPU, or with software GL.
- A realistic agent output pattern: the streamers print plain, unstyled lines without pause.
- Why a style recalculation costs about 5 ms for about 1,490 elements. Making DOM style cheaper is a second
  possible fix.
- What a much smaller byte cap would do, and WebGL together with a cap.
