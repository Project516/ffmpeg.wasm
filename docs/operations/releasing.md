# Releasing

All six packages share one version.

1. Open a PR that sets the new version in:
   - `version` in every `packages/*/package.json`;
   - `CORE_VERSION` in `packages/ffmpeg/src/const.ts` and in
     `apps/website/src/components/Playground/const.ts`;
   - the CDN URLs under `apps/website/docs`;
   - the asset versions in `apps/vanilla-app/download-assets.js`.

   In `CHANGELOG.md`, rename `## Unreleased` to `## <version>`. If the emsdk
   pin in the `Dockerfile` changed, run
   `node scripts/check-doc-versions.mjs --fix` to add the Emscripten line.
2. On that PR, start a full-subset CI run and wait for it:
   `gh workflow run CI.yml --ref <branch> -f subset=full`. With its run id,
   run `node scripts/update-core-sizes.mjs <version> --run <run-id>` and
   refresh the baseline as in [fate-baseline.md](fate-baseline.md). Commit
   `apps/website/src/data/core-sizes.json`, `baseline/` and
   `apps/website/docs/results.md` to the same PR. The `js` job fails until
   `core-sizes.json` is for the new version.
3. After it merges, tag the merge commit and push the tag:
   `git tag v<version> <sha> && git push origin v<version>`.

The tag runs `.github/workflows/release.yml`. It runs CI, publishes every
package to npm with provenance, creates the GitHub release, and deploys the
website. Merging the release PR does not deploy the website, because it loads
the new cores from npm.

Publishing uses npm trusted publishing, so there is no npm token: each package
on npmjs.com trusts `release.yml` in this repository.
