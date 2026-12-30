# E-S-4 · Harnu's adapter of the parity benchmark

## CHANGELOG.md

Nothing: a benchmark script and its test, with no change a person using the app can see.

## docs/harnu-features.md

Nothing: no verb, answer or gate changes in this slice.

## docs/user/

Nothing: the benchmark is a developer tool run from the repository.

## docs/reports/memory-parity/

R13 (`chars.readPage`) is `not compared` when ai-memory had to read the page a second time: its
read asks for up to 64,000 characters, far more than Harnu's next window. Both numbers are printed
and neither counts for or against.

A run stops, with no result, when a start text takes 600 ms or more, or when a session is missing
from the index after the next start. Run it on a quiet machine.

The judged numbers come from 3,600 pages. A smaller run says nothing about the verdict: on the same
code, past sessions answered 6 of 20 plain questions at 500 pages and 2 of 20 at 3,600.
