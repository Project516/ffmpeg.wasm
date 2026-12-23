# Build your own core

Building a core needs Docker with Buildx and `make`. Run the targets from
the repository root:

| target | core |
| --- | --- |
| `make prd` | single-thread |
| `make prd-mt` | multithread |
| `make prd-jspi` | single-thread with JSPI |
| `make prd-audio` | single-thread with the `audio` preset |
| `make dev`, `make dev-mt`, `make dev-jspi` | the same, unoptimized and with function names for profiling |

The first build compiles FFmpeg and every library and can take an hour. Later
builds reuse the cached layers. The output is in `packages/core/dist`,
`packages/core-mt/dist`, `packages/core-jspi/dist` or `packages/core-audio/dist`.

## A smaller core

Pick a [preset](/docs/presets) with `PRESET`, for example
`make prd PRESET=web`. To make your own, copy a file in `build/presets/`,
edit it, and build with `PRESET=<file name without .env>`:

1. Start from `--disable-everything` in `FFMPEG_FLAGS` and enable only what
   you use, for example `--enable-decoder=h264`, `--enable-encoder=libx264`,
   `--enable-muxer=mp4`. An external library needs both its `--enable-lib...`
   flag and the encoder or decoder that uses it.
2. Add the `-l...` flag of every enabled library to `FFMPEG_LIBS`. An
   `undefined reference` error at link time names a library you dropped from
   the list while a component still needs it.
3. Run `make prd PRESET=<name>` and check `packages/core/dist/`.

The library stages in the `Dockerfile` build for every preset. To skip one,
remove its builder stage and its `COPY --from=...` line in `ffmpeg-base`.
[Issue #866](https://github.com/ffmpegwasm/ffmpeg.wasm/issues/866) in the
original project shows a minimal build of about 5 MB.
