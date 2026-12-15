# FATE and benchmark baseline

`baseline/fate.json` and `baseline/bench.json` hold the results CI compares
each run with. `apps/website/docs/results.md` is generated from them, and the
`js` job fails if the two disagree. CI never updates the baseline.

## Update the baseline

Update it at each release, and when a change fixes tests, adds tests to the
allowlist, changes the FFmpeg tag, or moves a benchmark on purpose.

1. Run CI by hand once per subset, so both baselines refresh. Runs of one
   workflow on one ref cancel each other, so start the second after the first
   finishes.

   ```sh
   gh workflow run CI --ref <branch> -f subset=fast
   gh workflow run CI --ref <branch> -f subset=full
   ```

2. Write the baseline and regenerate the results page. The script downloads
   the `fate-results-*` and `bench-results` artifacts with `gh`, or reads a
   directory that already holds them.

   ```sh
   node scripts/baseline/update.mjs <fast-run-id> <full-run-id>
   ```

3. Commit `baseline/` and `apps/website/docs/results.md` in a pull request.

The 720p benchmark case runs only on a full-subset dispatch. Refresh from a
full-subset run, or the case drops out of `baseline/bench.json`.

## Run it locally

The scripts need built cores in `packages/core*/dist`, from `make prd` or
downloaded from a CI run. They fetch FFmpeg's test definitions from GitHub,
and the full subset also fetches samples from the FATE mirror over rsync.
`<tag>` is `FFMPEG_VERSION_ST` in the `Dockerfile`.

```sh
node scripts/fate/fetch-defs.mjs --tag <tag>
node scripts/fate/select.mjs --tag <tag> --subset fast --out manifest.json
node scripts/fate/fetch-samples.mjs --manifest manifest.json --tag <tag>
node scripts/fate/run.mjs --core packages/core --label st --manifest manifest.json --out results.json

node scripts/bench/run.mjs --native --out bench-native.json
node scripts/bench/run.mjs --core packages/core --label st --out bench-st.json
node scripts/bench/report.mjs --native bench-native.json --core bench-st.json --out bench-report.json --markdown-out bench-report.md

node scripts/baseline/check.mjs --fate results.json --bench bench-report.json
```

The jspi core needs a Node.js with JSPI on, or the
`--experimental-wasm-jspi` flag.
