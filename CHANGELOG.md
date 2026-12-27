# Changelog

All notable changes to this project are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## 0.23.1

### Changed

- dav1d is 1.6.0 (was 1.5.4). It fixes rare cases where decoding AV1 could stall.
- HarfBuzz is 15.2.0 (was 8.5.0). Every core except `core-audio` is 160 to 190 KB larger, mostly because of it.

### Fixed

- Memory bugs in the bundled zlib, FreeType and FriBidi, which a crafted file could trigger. They are now 1.4 (was 1.3.2), 2.15.0 (was 2.14.3) and 1.0.18 (was 1.0.17).

## 0.23.0

### Added

- The JSPI core can encode and decode H.264, HEVC, VP9 and AV1 with the browser's own codecs, through WebCodecs: `-c:v h264_webcodecs`, and the same for the others. This is many times faster than the encoders in the core, at lower quality for the same size. What works depends on the browser.
- The WebCodecs encoders take `-latency realtime`, the browser's low delay mode. In Firefox it is much faster for VP9 and AV1, at lower quality.
- `transcode()` takes `browserCodecs: true`, which uses those codecs where it can and the core's own ones elsewhere.
- `transcode()` takes several loaded instances, `transcode([ffmpeg, ffmpeg2], file, options)`, and encodes a part of the video on each at the same time. It needs no `SharedArrayBuffer`.

### Changed

- Encoding VP9 is up to 19 percent faster. The output is the same.
- Encoding H.264 with `libx264` takes about 17 percent less time at the default preset, and 2 to 24 percent less at others. The output is the same.
- The multithread core starts faster and uses less memory in Node.js: it starts 4 threads instead of 32, and adds more when a command needs them. In our benchmark, loading took 0.3 to 0.4 seconds less than in 0.22.0, and a short command right after it up to 0.1 seconds longer.
- Decoding takes less time: about 8 to 24 percent for H.264, 15 percent or more for VP8 and 2 to 9 percent for VP9. The output is the same, except that 4:2:2 H.264, which decoded wrong, now matches native FFmpeg.
- `transcode()` writes 8-bit 4:2:0 H.264, which every browser plays. For a 10-bit or 4:4:4 input, such as a phone's HDR video or a GIF, it used to write H.264 that Safari and many players cannot open. Set `-pix_fmt` in `args` to keep the input's format.

## 0.22.0

### Added

- `libx265` encodes transparent HEVC video, with `-pix_fmt yuva420p` or `yuva420p10le`.
- `load({ coreData, wasmData })` loads a core from a `Blob` or bytes the page already has. Browsers only.
- `exec()` and `ffprobe()` take `onLog` and `onProgress`, which get the events of that command only.
- `ffmpeg.linkURL()` adds a remote file as an input that downloads only the parts FFmpeg reads. Browsers only.
- `ffmpeg.createOutputStream()` returns a `ReadableStream` of a file while FFmpeg writes it, so the output does not have to fit in memory first.
- `@project516/ffmpeg-wasm-core-audio` is a single-thread core for audio only, built with the `audio` preset. Its download is about 6 times smaller than `@project516/ffmpeg-wasm-core`.
- The `audio` preset reads WMA, APE, WavPack, TTA, MLP, TrueHD, AC-3, E-AC-3, AIFF and MPEG-TS, and reads and writes raw 16-bit PCM.
- The `drawtext` filter. The docs described it, but the cores were built without HarfBuzz enabled in FFmpeg.

### Changed

- TypeScript knows what `readFile()` returns: a string for `"utf8"`, bytes for `"binary"`, the default. The bytes fit `new Blob([data])` without a cast.
- When FFmpeg aborts, such as on a failed assertion, the call rejects and the `FFmpeg` instance is unloaded, as after a trap. It used to resolve with a nonzero exit code and keep a core in an unknown state.
- libtheora is 1.2.0 (was 1.1.1).
- Decoding HEVC, such as phone videos, and scaling 10-bit video are faster. Motion compensation, deblocking, 10-bit SAO and the 10-bit scaler use WebAssembly SIMD.
- Resizing video is up to three times as fast. This is the scaling step alone, not a whole conversion. Rotating video is faster too.
- The cores are slightly smaller to download. The demuxers, muxers, CLI code and HarfBuzz are built for size.

### Fixed

- Node.js no longer warns that the module type of `ffmpeg-core.js` is not specified, once for every thread.
- Encoding 4:4:4 video with `libtheora` crashed the core.
- `ffprobe()` stops at its timeout, and when its signal aborts if `SharedArrayBuffer` is available, as `exec()` does. Without it, an abort only rejects the promise.
- When a thread of the multithread core crashes, the call rejects with a `RuntimeError` and the instance is unloaded. It rejected with a `TypeError` and stayed loaded.
- Many `exec()` calls in a row on the multithread core no longer run out of threads.
- `load()` of the multithread core on a page that is not cross-origin isolated rejects instead of waiting forever.
- A command after one with `-vstats` or `-vstats_file` crashed the core.
- A command no longer writes to the `-progress` file of an earlier command that failed.
- `ffprobe -version` and its banner say `ffprobe`.
- `-max_alloc`, `-cpuflags` and `-cpucount` no longer apply to later commands. After a small `-max_alloc`, every later command failed with `Out of memory`.
- An ES module core loads when webpack bundles the worker, and with the UMD build. It failed with `Cannot find module`.
- A number in the `exec()` arguments is converted to a string. It became an empty argument.
- `fetchFile()`, `toBlobURL()` and `downloadWithProgress()` reject on an HTTP error status instead of returning the error page.
- A call with a signal that is already aborted rejects without running.
- `writeFile()` and `write()` no longer empty the rest of a buffer when given a view of part of it, and accept a small Node.js `Buffer`. The helpers accept one too.
- File system errors name the cause, such as `ENOENT: no such file or directory`, instead of `[object Object]`.
- The examples write FFmpeg logs with `textContent`. `innerHTML` let a media file's metadata inject HTML into the page.

## 0.21.0

### Added

- `transcode({ copyStreams: true })` copies the selected video and audio streams that no other option changes instead of encoding them again, and falls back to encoding when the output container cannot hold them.
- `extractFrames({ keyframesOnly: true })` decodes only keyframes, which makes thumbnails much faster. The `web` preset includes the `noise` bitstream filter for it.

### Changed

- The cores are built with Emscripten 7.0.5.
- x264, libvpx and FFmpeg use SIMD, with the same output as before. H.264 encoding is about 2 times faster, VP9 encoding about 3 times, VP8 encoding and decoding about 1.8 times, and VP9 decoding about 1.5 times. Decoding and scaling together are about 1.4 times faster. 10-bit H.264 encoding does not change.
- AV1 decoding uses SIMD for 8-bit video and is 1.4 to 4 times faster, depending on the clip.
- libwebp, libopus and x265 use SIMD. Lossy WebP encoding is about 1.4 to 1.8 times faster, x265 about 1.3 times and libopus about 1.1 times. libopus output is no longer bit-identical to earlier releases.
- In the browser, `probe()`, and `extractFrames()` with `count` or `duration`, read only the parts of a `File` or `Blob` they need instead of copying it into memory. A custom core needs `WORKERFS` for this, as the published cores have.
- `writeFile()` no longer copies the data inside the worker, so it is faster for large files and needs half the memory.
- Writing a large output file is faster. Copying the streams of a 200 MB file into a new container takes about half the time.
- `extractFrames()` encodes PNG frames about three times faster. The files are about 1 percent larger.
- The cores are about 2 to 3 percent larger to download.

### Fixed

- `NOTICE` lists dav1d.
- The single-thread and JSPI cores logged `pthread-fiber: stalled` about once a second during fast commands. These periodic reports now need `-loglevel debug`. A thread stuck on a lock is still reported at any level.
- `zscale` works on the JSPI core. It failed with `trying to suspend JS frames`.

## 0.20.0

### Breaking changes

- Unused exports are removed:
  - `FFFSType.NODEFS`, `NODERAWFS`, `IDBFS` and `PROXYFS`. `mount()` never supported them and resolved to `false`. Use `MEMFS` or `WORKERFS`.
  - `FFMessageType.DOWNLOAD`, which no worker handled.
  - `MIME_TYPE_JAVASCRIPT` and `MIME_TYPE_WASM`.
  - `StringPointer`, `StringArrayPointer` and `ReadFileOptions` in `@project516/ffmpeg-wasm-types`. Use `OptionReadFile`.
  - `NULL` and `SIZE_I32` on the core module.

### Changed

- The single-thread (Asyncify) core is smaller, from leaving more codec libraries out of Asyncify instrumentation.
- The cores are built with Emscripten 7.0.4.

## 0.19.0

### Changed

- Both cores build FFmpeg 9.1 (was 9.0.2). The wasm files are about 1.4 percent larger than in 0.18.0.
- The cores are built with Emscripten 7.0.0.

## 0.18.0

### Added

- `load({ pthreadPoolSize })` sets how many threads the multithread core
  starts when it loads. The default stays 32. A smaller pool loads faster and
  uses less memory, and a command that needs more threads than the pool fails.

### Changed

- `load()` without `coreURL` loads the JSPI core where the runtime has JSPI
  (Chrome 137+, Firefox 153+, Safari 27+, Node.js 24+), and the Asyncify core
  elsewhere, or when the JSPI core fails to load. Under Node.js it does so
  when `@project516/ffmpeg-wasm-core-jspi` is installed. The JSPI core runs the
  same FFmpeg faster, with a smaller wasm file and less memory. Pass the
  Asyncify core's `coreURL` to keep it.
- Under Node.js, the cores pass the wasm file to `WebAssembly.instantiate`
  without copying it first, which takes about 50 ms off loading a core.
- x264 encodes on the single-thread (Asyncify) core take about a third less
  time. Asyncify no longer instruments x264, which never switches threads in
  this core.

## 0.17.1

### Changed

- The cores are built with Emscripten 6.0.13, which removed `FS.filesystems`.
  The cores now export `MEMFS` and `WORKERFS` on the module, and
  `FS.filesystems` is optional in `@project516/ffmpeg-wasm-types`. `mount()`
  works with cores built before and after this change. Code that reads
  `FS.filesystems` from a core directly should read `MEMFS` and `WORKERFS`
  from the module instead.

### Fixed

- Vite can bundle `@project516/ffmpeg-wasm`. The ESM build passed the
  worker type as a variable, and Vite's build fails with "Expected worker
  options type property to be a literal value."

## 0.17.0

### Added

- An experimental single-thread core that switches threads with JSPI instead
  of Asyncify, as the optional package `@project516/ffmpeg-wasm-core-jspi`
  (build it with `make prd-jspi`). It runs the same pthread shim, and needs
  Chrome 137+, Firefox 153+, Safari 27+ or Node.js 24+. `exec()` and
  `ffprobe()` on the core return Promises, and the worker now awaits them, so
  `FFmpeg` works with every core. Its CI jobs are not required checks (based
  on upstream ffmpegwasm/ffmpeg.wasm#987).
- Aborting the `AbortSignal` passed to `exec()` now stops the running command
  where `SharedArrayBuffer` is available (cross-origin isolated pages, and
  Node.js), so the worker is free for the next call. It ends like a timeout
  (exit code `1`) and the promise still rejects with `AbortError`. Without
  `SharedArrayBuffer` the abort only rejects the promise, as before. `ffprobe()`
  does not stop (backport of upstream ffmpegwasm/ffmpeg.wasm#978).
- `open()`, `read()`, `write()` and `close()` read and write a file in chunks
  through a file descriptor (backport of upstream ffmpegwasm/ffmpeg.wasm#984).
  `write()` transfers its `Uint8Array` unless `{ transfer: false }`.
- The cores and the `web` and `decode` presets decode AV1 through libdav1d
  1.5.4.

### Changed

- Both cores can grow their wasm memory up to 4 GB, up from 2 GB for the
  multi-thread core and the Emscripten default for the single-thread core.
- The multi-thread core caps the core count FFmpeg sees at 4, uses a 2 MB
  default thread stack, and fails a command that needs more threads than the
  pool has instead of hanging.
- FFmpeg is built with `--disable-network`, SDL is no longer linked, and the
  single-thread core drops the stack overflow check.
- LAME is built with `NDEBUG`, so a failed assert no longer aborts the module.
- x264's `slicetype_slice_cost` has the signature its thread pool calls it
  with.

### Fixed

- `load({ classWorkerURL })` works from the UMD build. It resolves the URL
  against the page instead of failing with `Cannot find module`.
- When the core traps during a call (a wasm `RuntimeError`, such as
  `unreachable` or an out-of-bounds access), that call rejects with the
  error, pending calls reject, and the `FFmpeg` instance is unloaded
  (`loaded` is `false`) instead of running more commands on a broken core.
  Call `load()` to start a new one (backport of upstream
  ffmpegwasm/ffmpeg.wasm#979).
- An error zimg reports by throwing (such as `-vf zscale=w=3:h=-1`) makes
  `exec()` return a nonzero code instead of aborting the core (upstream
  ffmpegwasm/ffmpeg.wasm#971).
- The core's `setTimeout()` no longer replaces the global `setTimeout` inside
  the core, which Emscripten's own timers (`poll()` and async callbacks) use.
- The core reads the `wasmURL` hash only when locating the `.wasm` file, and
  loads when `mainScriptUrlOrBlob` has no hash.
- `-loglevel quiet` and `-report` in one `exec()` no longer silence logging in
  the next one, and `-hide_banner` no longer carries over.
- A later `ffprobe()` no longer inherits `-show_entries` from an earlier one,
  and ffprobe returns an error instead of aborting when it cannot open a
  stream's decoder.
- Progress is reported with `-nostats`, stays within 0 and 1, and is 0 for
  inputs with no known duration until the run ends.

## 0.16.0

### Added

- `writeFile(path, data, { transfer: false })` copies a `Uint8Array` to the
  worker instead of transferring it, so the caller's array is not emptied.
  The default is unchanged.
- Under Node.js, `coreURL` and `wasmURL` accept filesystem paths, including
  Windows paths, as well as `file:` URLs.

### Fixed

- The core ends the argv array it passes to ffmpeg and ffprobe with `NULL`.
  0.15.0 could crash on a command whose last argument is an option without a
  value.
- A second `load()` on a loaded `FFmpeg` no longer creates a second core and
  leaks the first. It keeps the loaded core and resolves `false`.
- `load()` names the `wasmURL` in its error when the response is not a
  WebAssembly file.
- `mount()` returns `false` for names such as `__proto__` or `constructor`
  instead of treating them as filesystems.
- `on()` and `off()` work when the `FFmpeg` instance is wrapped in a Proxy,
  such as Vue's `reactive()`.
- `fetchFile()` reads a `Blob` or `File` in Node.js, where `FileReader` does
  not exist.
- The dynamic core import carries `turbopackIgnore`, so Turbopack leaves it
  to run at load time.

## 0.15.0

### Added

- `@project516/ffmpeg-wasm` has three helpers that wrap `writeFile()`,
  `exec()` and `readFile()`: `probe()` returns ffprobe's format and stream
  JSON, `transcode()` returns the converted file's bytes, and `extractFrames()`
  returns encoded png, jpg or webp frames in order. They take a `File`, `Blob`,
  `URL` or `Uint8Array`, remove every file they wrote, including on failure,
  and reject with ffmpeg's last log lines. The types are in
  `@project516/ffmpeg-wasm-types`.
- Codec presets for building smaller cores yourself: `make prd PRESET=web`
  builds a single-thread core that is 4.87 MB gzipped instead of 13.48 MB, and
  `decode` builds one with every decoder and no encoder libraries. The
  published packages keep the `full` preset, so they are unchanged. See
  `apps/website/docs/presets.md`.
- The FATE allowlist grows from 11 to 37 test files. The full subset is 1059
  tests per core, with 1055 passing and four known skips. The CI
  `baseline-check` job compares each run against a committed baseline of FATE
  results and benchmark ratios and fails on a regression. It is not a required
  check.

### Changed

- The timeout tests pass `-re` so the clip cannot finish before the timeout on
  the single-thread core.

## 0.14.0

### Changed

- Both cores now build FFmpeg 9.0.2 (the single-thread core was on 5.1.10).
  The single-thread core runs FFmpeg's threaded scheduler on a cooperative
  pthread shim built on Emscripten fibers, so it still does not need
  `SharedArrayBuffer`. Remuxing and merging with `-c copy`, audio extraction
  to mp3, m4a and opus, and `ffprobe` JSON output are covered by tests on both
  cores.
- The `FFmpeg` class runs the core in a worker thread under Node.js.
- License: the project is now AGPL-3.0-or-later (previously MIT for the JS
  packages and GPL-2.0-or-later for the cores). See NOTICE at the repository
  root for how this fits with the MIT code inherited from upstream and the
  third-party libraries built into the core packages.

### Added

- FFmpeg's own FATE suite and benchmarks run in CI against both cores.

## 0.13.1

### Breaking changes

- Every package is renamed with an `ffmpeg-wasm` prefix:

  | 0.13.0 | 0.13.1 |
  | --- | --- |
  | `@project516/ffmpeg` | `@project516/ffmpeg-wasm` |
  | `@project516/util` | `@project516/ffmpeg-wasm-util` |
  | `@project516/core` | `@project516/ffmpeg-wasm-core` |
  | `@project516/core-mt` | `@project516/ffmpeg-wasm-core-mt` |
  | `@project516/types` | `@project516/ffmpeg-wasm-types` |

  The 0.13.0 packages under the old names are unpublished. The default core
  URL now points at `@project516/ffmpeg-wasm-core` on jsDelivr. The code is
  otherwise the same as 0.13.0.

## 0.13.0

First release of the fork under the `@project516` npm scope.

### Breaking changes

- Packages move from `@ffmpeg/*` to `@project516/*`: `@project516/ffmpeg`,
  `@project516/util`, `@project516/core`, `@project516/core-mt`, and
  `@project516/types`.
- The default core URL in `@project516/ffmpeg` now points at
  `@project516/core` on jsDelivr instead of `@ffmpeg/core`.
- `@project516/core-mt` no longer ships `ffmpeg-core.worker.js` and drops its
  `./worker` export. Current Emscripten builds the pthread worker into
  `ffmpeg-core.js` instead of emitting it separately.
- `load()`'s `workerURL` option is deprecated: it is still accepted so
  existing calls do not break, but it has no effect.

### Fixed

- A worker that fails to load or crashes now rejects every pending call
  instead of hanging, and is terminated so a later `load()` can recover.
- When the core fails to load, the error names both the `importScripts()`
  and the `import()` failure instead of a generic message.
- Abort listeners are removed once a message settles, instead of
  accumulating.
- The UMD build starts a classic worker and the ESM build a module worker,
  so each build loads the core the way its worker type supports.
- `exec()` and `ffprobe()` now free their argv allocation and restore the
  wasm stack pointer in a `finally` block, fixing a memory leak across
  repeated calls.
- The core-mt build's wasm memory can now grow up to 2 GB instead of a fixed,
  non-growable 1 GB, so a single high-resolution frame no longer runs out of
  memory.
- Compressed downloads report an unknown total instead of throwing
  `ERROR_INCOMPLETED_DOWNLOAD`, since `Content-Length` reflects the
  compressed size while the body is decompressed on the fly.
- `@project516/util`'s UMD bundle is now built from the ESM output, fixing
  stray `require()` calls that broke the bundle.
- A dead base64 branch in `fetchFile` that never matched a real data URL is
  removed; `fetch()` already handles `data:` URLs.

### Changed

- Repo tooling moves to a pnpm workspace with its own CI and Dependabot
  setup.

### Build

- emsdk 3.1.40 to 6.0.10.
- FFmpeg n5.1.4 to n5.1.10.
- Third-party library versions: x265 4.2, libvpx 1.17.0, opus 1.6.1, vorbis
  1.3.7, zlib 1.3.2, libwebp 1.6.0, freetype 2.14.3, fribidi 1.0.17, harfbuzz
  8.5.0, libass 0.17.5, zimg 3.0.6, ogg 1.3.6. x264 and lame stay pinned to
  their existing mirrors; see PR #5 for why.

### Credits

Several fixes in this release port work from upstream `ffmpegwasm/ffmpeg.wasm`
contributors: Ben Younes, Daniel Barta, Mrmaxmeier, and 落日归山海.
