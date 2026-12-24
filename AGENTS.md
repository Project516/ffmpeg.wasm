# ffmpeg.wasm

FFmpeg compiled to WebAssembly, plus a small TypeScript wrapper
(`@project516/ffmpeg-wasm`, `@project516/ffmpeg-wasm-util`) that runs it in
browsers and Node.js. An independent fork of `ffmpegwasm/ffmpeg.wasm`, which is
active again. Port its fixes one at a time, because the two cores share little
code.

## What we keep

- Stay close to upstream FFmpeg releases. Do not fork behavior unless a wasm
  runtime forces it.
- Small downloads and low memory use over feature breadth.
- The single-thread cores must keep working without `SharedArrayBuffer`.
- No breaking API changes without a major version bump.
- Simple code over clever code.

## Terminology

- **core**: the Emscripten build of FFmpeg, `ffmpeg-core.js` and
  `ffmpeg-core.wasm`, published as `packages/core*`.
- **st, mt, jspi**: the single-thread core (threads on Asyncify fibers), the
  multithread core (real pthreads, needs `SharedArrayBuffer`), and the
  single-thread core that switches threads with JSPI.
- **fftools**: FFmpeg's own CLI sources, patched at build time.
- **preset**: a file in `build/presets` that picks which FFmpeg components and
  libraries a core includes.
- **bind**: the JS glue in `src/bind` linked into the core.

## Ways to hurt yourself

1. **Building a core on a small machine.** A first core build compiles FFmpeg
   and every library in Docker and takes about an hour. Let CI build it: push
   the branch.
2. **Breaking a fiber's stack.** The st and jspi cores run FFmpeg's threads on
   hand-made stacks. Read [cores.md](docs/internals/cores.md) and the comments
   in `src/pthread-fiber/pthread_fiber.c` before you change the shim.
3. **Adding a top-level path without telling CI.** The `changes` job in
   `.github/workflows/CI.yml` skips jobs a change cannot affect. A path its
   lists do not match counts as core and runs every job. Add new paths to
   `JS_PATHS`, `FATE_PATHS` or `DOCS_PATHS`.

## Verifying

- `pnpm install`, `pnpm build`, `pnpm lint`. `pnpm lint` runs ESLint and
  `scripts/lint.mjs`.
- Tests that need no core: `pnpm run test:node:helpers:args` and
  `node --test scripts/baseline/compare.test.mjs`.
- Everything else needs built cores, so CI runs it. Browser pages run in
  Playwright with `pnpm run test:browser:playwright <chromium|firefox|webkit>
  <isolated|plain|jspi>`.
- CI's `fate` and `benchmark` jobs compare each run with `baseline/`. See
  [fate-baseline.md](docs/operations/fate-baseline.md).
- A core that hangs in native code never returns to JS. See
  [debugging-hangs.md](docs/operations/debugging-hangs.md).

## Pull requests

- PRs target `master` and squash merge. Conventional commit titles.
- The body follows
  [.github/pull_request_template.md](.github/pull_request_template.md).
- Required checks: `js`, `build-core`, `build-core-mt` and `tests`. A skipped
  required check counts as passing.
- project516-review-bot reviews every push, and its CHANGES_REQUESTED blocks
  merging. Reply on its threads with evidence. It concedes or pushes back, and
  lifts its own CHANGES_REQUESTED once every thread is settled.
- If review-bot fails to review a head, or keeps making claims that are
  verifiably false, a Sonnet subagent reviews the PR, and its findings are
  fixed or answered on the PR.
- CodeRabbit is usually rate limited. When it does request changes, that also
  blocks: resolve its threads once fixed and ask it to approve.
- Do not arm auto-merge. Merge once CI is green and the review is settled.
- Releases: [releasing.md](docs/operations/releasing.md).

## Documentation

Most code changes need no doc change. Agents can read the code.

- `docs/internals/` holds decisions and their reasons, constraints that span
  components, and traps that are hard to find in the source. If reading the
  code answers the question, leave it out.
- `docs/operations/` holds maintainer runbooks: releasing, the FATE baseline,
  debugging.
- `apps/website/docs/` is the user documentation site. Write for someone
  using the packages: what a feature does, how to start, and what is
  surprising. Name source paths only on the pages about building a core
  and how the results are produced.
- Do not copy version numbers or limits that change with releases. Write "a
  current Chrome or Node.js" in user docs, and name the file that sets the
  value (`engines` in `package.json`, a pin in the `Dockerfile`) in developer
  docs.
- Do not enumerate fields, flags or files, narrate control flow, or append
  change summaries. When a decision changes, rewrite or remove the text.
- A local reason goes in a short comment next to the code.

## Plans and work artifacts

- Do not commit plans, research notes or agent scratch files.
- Track pending work in a GitHub issue. A merged PR is the implementation
  record.

## Where code lives

- `packages/ffmpeg`: the `FFmpeg` class, its worker, and the helpers in
  `src/helpers.ts` (`probe`, `transcode`, `extractFrames`).
- `packages/util`: helpers such as `fetchFile` and `toBlobURL`.
- `packages/types`: shared TypeScript types, including the helpers' options.
- `packages/core`, `packages/core-mt`, `packages/core-jspi`,
  `packages/core-audio`: package shells for the built cores. The Docker build
  fills `dist/`.
- `Dockerfile`, `Makefile`, `build/`: the core build. `build/*.sh` builds one
  library each, `build/patches/n9` patches FFmpeg, `build/presets` holds the
  presets. `make prd`, `make prd-mt`, `make prd-jspi`, each with
  `PRESET=<name>`, and `make prd-audio`.
- `src/pthread-fiber`: the cooperative pthread shim the st and jspi cores
  link. `src/bind`: JS glue passed to emcc.
- `src/webcodecs`: the JSPI core's codecs that use the browser's WebCodecs,
  hooked in by `build/patches/n9/wasm-webcodecs.patch`. See
  [cores.md](docs/internals/cores.md).
- `src/msa`: MIPS MSA intrinsics on WebAssembly SIMD. See
  [simd.md](docs/internals/simd.md).
- `src/vpx-wasm`: WebAssembly SIMD kernels for libvpx's VP9 encoder, copied
  over libvpx's NEON files by `build/libvpx.sh`.
- `src/x264-wasm`: WebAssembly SIMD kernels for x264, hooked in by
  `build/patches/x264`.
- `src/dav1d-wasm`: WebAssembly SIMD kernels for dav1d, hooked in by
  `build/patches/dav1d`.
- `src/hevc-wasm`: WebAssembly SIMD kernels for FFmpeg's HEVC decoder, hooked
  in by `build/patches/n9/wasm-hevc.patch`.
- `src/mc-wasm`: WebAssembly SIMD motion compensation for FFmpeg's H.264, VP8
  and VP9 decoders, hooked in by `build/patches/n9/wasm-mc.patch`.
- `tests/`: browser and Node tests against built cores.
- `scripts/fate`, `scripts/bench`, `scripts/baseline`: FATE tests and
  benchmarks against the cores, and the comparison with `baseline/`.
  `apps/website/docs/results.md` is generated from `baseline/`.
- `apps/website`: the documentation site and Playground. The other `apps/`
  are standalone examples, outside the pnpm workspace.
