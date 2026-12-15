# FATE and benchmarks

CI tests the st, mt and jspi cores against FFmpeg's own test suite (FATE) and
times them against native FFmpeg. The idea and the pass/fail/skip and
wasm/native ratio framing come from
[wasmpeg](https://github.com/wasmpeg/wasmpeg)'s `COMPAT.md` and
`CORRECTNESS.md` (LGPL-2.1-or-later).

The current numbers are on [FATE and benchmark results](./results.md). They
are refreshed at each release.

FATE and the benchmark run on pull requests and pushes that change a core or
the FATE and benchmark scripts. Pull requests use the full subset and pushes
to master the fast subset. They are not required checks, and a failing FATE
test does not fail them. The `baseline-check` job compares each run with the
committed baseline and fails on a regression, so a change that breaks a
passing test shows on the pull request.

## Compatibility (FATE)

FFmpeg ships test definitions and reference output in its source tree, under
`tests/fate/*.mak` and `tests/ref/fate/`. Each test names an ffmpeg command
and, for the tests run here, a reference `framecrc` or `framemd5` checksum.

`scripts/fate/` reads those definitions for the FFmpeg tag the cores build,
picks the tests from an allowlist of `.mak` files in
`scripts/fate/config.mjs`, runs each command inside a core under Node.js, and
diffs the result against the reference. It handles the `framecrc`,
`framemd5`, `crc`, `md5` and `md5pipe` test shapes. It is a small reader of
that convention, not a port of FFmpeg's `tests/fate-run.sh`.

Two subsets exist:

- **fast**: 40 tests that need no samples from the FATE samples mirror. Their
  inputs are synthetic files that FFmpeg's `tests/audiogen.c` and
  `tests/videogen.c` generate, compiled with the host C compiler.
- **full**: every selected test, including those that read samples from the
  FATE mirror (`fate-suite.ffmpeg.org`). Only the samples those tests
  reference are fetched.

A test that is known to fail on a core is listed with a reason in
`KNOWN_FAILURES` in `scripts/fate/config.mjs`. It is reported as skipped and
never run. A test that needs a fixture the runner cannot produce, such as a
file from the FFmpeg source tree or a multi-frame image sequence, is left
out. A selected test whose input is missing at run time is reported as
skipped with a reason, not failed.

This is not the pass rate FFmpeg reports upstream. It covers only the listed
`.mak` files and the test shapes above. Not covered yet: decoder tests that
compare against a reference with a tolerance (`CMP = oneoff` or `stddev`,
which is how most AAC, MP3, FLAC and Opus decoding is tested upstream), and
tests that need `ffprobe` or several commands in sequence.

## Performance (benchmarks)

`scripts/bench/run.mjs` runs a fixed set of transcodes on native FFmpeg and
on each core, on the same GitHub Actions runner. The input is the 1 second
H.264 clip the browser and Node tests use, so the cases are:

- H.264 to VP9 (`libvpx-vp9`)
- H.264 to H.264 with `libx264`, the default MP4 encoder
- H.264 to MPEG-4
- a `scale` filter pass
- a remux to Matroska (`-c copy`)

Each run is a fresh `node` process under `/usr/bin/time -v`, for native FFmpeg
and for the cores alike, so both sides get the same wall-clock and peak memory
measurement. Each case runs five times and the median is reported.

Most cases finish in well under a second, even natively, so process and core
startup are a large part of the time. The wasm/native ratio is still
meaningful, because both sides pay a startup cost. Do not read the absolute
times as the cost of a longer transcode.

A last case, `vp8-720p-to-mp4`, transcodes 10 seconds of 720p VP8 (Big Buck
Bunny from test-videos.co.uk, pinned by SHA-256). It takes minutes on the st
core, so it runs only on manual runs with the full subset.

Native FFmpeg is the `ffmpeg` package of the `ubuntu-latest` runner image,
not a build of the pinned FFmpeg tag. The run log records its version.

## Regression detection

`baseline/fate.json` records which tests passed, failed and were skipped,
per core and subset. `baseline/bench.json` records each core's median
wasm/native time ratio and peak memory per benchmark case.
`scripts/baseline/check.mjs` compares a run with them. It fails when:

- a FATE test that passed in the baseline fails, or a core's results are
  missing;
- a benchmark case has no successful run, or its time ratio or peak memory is
  more than 50% above the baseline.

It warns, without failing, when a passing test is skipped or not run, when a
benchmark metric is more than 20% above the baseline, and when a case or
core is not in the baseline yet. The benchmark compares the ratio to native,
not milliseconds, so a faster or slower runner moves both sides. Native
FFmpeg takes about 100 ms in these cases and the timer resolves 10 ms, so the
failure threshold is wide on purpose.

## Where the results are

- [FATE and benchmark results](./results.md): the committed baseline.
- Each workflow run: the `fate`, `benchmark` and `baseline-check` step
  summaries, and the `fate-results-*` and `bench-results` artifacts.
