<p align="center">
  <a href="#">
    <img alt="ffmpeg.wasm" width="128px" height="128px" src="https://github.com/Project516/ffmpeg.wasm/blob/master/apps/website/static/img/logo192.png"></img>
  </a>
</p>

# ffmpeg.wasm

Convert and edit video and audio in the browser or Node.js. This is a faster,
improved build of [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm),
which is FFmpeg compiled to WebAssembly.

- **Fast.** It encodes H.264 and VP9 about twice as fast as `@ffmpeg/core`
  0.13.0, measured in Node.js on 5 second 720p clips.
- **Easy.** `probe()`, `transcode()` and `extractFrames()` need no FFmpeg
  arguments.
- **Flexible.** Run any FFmpeg command, choose a small audio-only core, or build
  your own from presets.

[![CI](https://github.com/Project516/ffmpeg.wasm/actions/workflows/CI.yml/badge.svg)](https://github.com/Project516/ffmpeg.wasm/actions/workflows/CI.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)
[![npm](https://img.shields.io/npm/v/@project516/ffmpeg-wasm.svg)](https://www.npmjs.com/package/@project516/ffmpeg-wasm)

**[Try it in the playground](https://project516.dev/ffmpeg.wasm/playground)**.
Files stay in your browser. Nothing is uploaded.

## Quick start

```sh
pnpm add @project516/ffmpeg-wasm @project516/ffmpeg-wasm-util
```

```js
import { FFmpeg, transcode } from "@project516/ffmpeg-wasm";

const ffmpeg = new FFmpeg();
await ffmpeg.load();
const mp4 = await transcode(ffmpeg, file, { format: "mp4" }); // file is a File
```

Using Vite? It needs [one setting](https://project516.dev/ffmpeg.wasm/docs/getting-started/setup#vite).

## What this fork adds

- SIMD code (instructions that process several values at once) for x264, x265,
  libvpx, dav1d, libwebp and FFmpeg's scaler.
- The `probe()`, `transcode()` and `extractFrames()` helpers.
- The JSPI core by default where the runtime supports it. It is faster and
  smaller than the older Asyncify core. JSPI and Asyncify are two ways to run
  FFmpeg's threads on one thread.
- x265 in the single-thread cores, which need no `SharedArrayBuffer`, so the
  page needs no COOP and COEP headers (the two HTTP headers that enable it).
- Presets for building a smaller core.

What it costs: the wasm files are 4 to 10 percent larger to download than
`@ffmpeg/core` 0.13.0 with brotli, and the wrapper is AGPL where upstream's is
MIT.

## Migrate from @ffmpeg/ffmpeg

The API is nearly the same. Swap the packages and the imports:

```diff
- import { FFmpeg } from "@ffmpeg/ffmpeg";
- import { fetchFile, toBlobURL } from "@ffmpeg/util";
+ import { FFmpeg } from "@project516/ffmpeg-wasm";
+ import { fetchFile, toBlobURL } from "@project516/ffmpeg-wasm-util";
```

If you self-host the core, change `@ffmpeg/core` to
`@project516/ffmpeg-wasm-core` too. In the browser, `load()` fetches the core
from a CDN. In Node.js, install a core package yourself, for example
`@project516/ffmpeg-wasm-core-jspi` and `@project516/ffmpeg-wasm-core`, or
pass `coreURL`. `load()` uses the JSPI core when it is installed and the
runtime has JSPI, and the Asyncify core otherwise. See the
[migration guide](https://project516.dev/ffmpeg.wasm/docs/migration) for the
rest.

## Which core

A core is the compiled FFmpeg that the library downloads and runs.

| core | needs | compared with `core` |
| --- | --- | --- |
| `core-jspi` (default with JSPI) | a current Chrome, Firefox, Safari or Node.js | smaller wasm, faster, less memory |
| `core` (Asyncify fallback) | nothing | |
| `core-mt` | `SharedArrayBuffer` (COOP and COEP headers) | slower and more memory on short jobs, faster on long re-encodes |
| `core-audio` | nothing | audio only, much smaller wasm |

See [choose a core](https://project516.dev/ffmpeg.wasm/docs/getting-started/cores)
and the measured
[benchmark results](https://project516.dev/ffmpeg.wasm/docs/results).

## Packages

The fork publishes these packages on npm under the `@project516` scope:

- [`@project516/ffmpeg-wasm`](https://www.npmjs.com/package/@project516/ffmpeg-wasm): the `FFmpeg` class and the helpers.
- [`@project516/ffmpeg-wasm-util`](https://www.npmjs.com/package/@project516/ffmpeg-wasm-util): functions for fetching files and loading the core.
- [`@project516/ffmpeg-wasm-core`](https://www.npmjs.com/package/@project516/ffmpeg-wasm-core): the single-thread core.
- [`@project516/ffmpeg-wasm-core-mt`](https://www.npmjs.com/package/@project516/ffmpeg-wasm-core-mt): the multi-thread core.
- [`@project516/ffmpeg-wasm-core-jspi`](https://www.npmjs.com/package/@project516/ffmpeg-wasm-core-jspi): a faster single-thread core that uses JSPI, the default on a runtime with JSPI.
- [`@project516/ffmpeg-wasm-core-audio`](https://www.npmjs.com/package/@project516/ffmpeg-wasm-core-audio): a much smaller single-thread core for audio only.
- [`@project516/ffmpeg-wasm-types`](https://www.npmjs.com/package/@project516/ffmpeg-wasm-types): the TypeScript types.

They replace `@ffmpeg/ffmpeg`, `@ffmpeg/util`, `@ffmpeg/core` and `@ffmpeg/core-mt`. `@ffmpeg/ffmpeg` 0.13 has a few options this fork does not, such as NODEFS mounts and `load({ threads })`, and rejects with `Error` objects where this fork rejects with strings.

## Documentation

- [Introduction](https://project516.dev/ffmpeg.wasm/docs/overview)
- [Installation](https://project516.dev/ffmpeg.wasm/docs/getting-started/installation)
- [Convert a file](https://project516.dev/ffmpeg.wasm/docs/getting-started/usage)
- [Subtitles and text](https://project516.dev/ffmpeg.wasm/docs/getting-started/subtitles-and-text)
- [Bundlers and hosting](https://project516.dev/ffmpeg.wasm/docs/getting-started/setup)
- [Errors](https://project516.dev/ffmpeg.wasm/docs/getting-started/errors)
- [API](https://project516.dev/ffmpeg.wasm/docs/api/ffmpeg/)
- [FAQ](https://project516.dev/ffmpeg.wasm/docs/faq)
- [Build your own core](https://project516.dev/ffmpeg.wasm/docs/contribution/core)

## Develop

Setup, tests and how to send a change are in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

AGPL-3.0-or-later. The core packages embed FFmpeg built with `--enable-gpl`
and x264 and x265, which are GPL. Upstream's `@ffmpeg/core` is GPL for the
same reason. The `@project516/ffmpeg-wasm*` wrapper packages are
AGPL-3.0-or-later too. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for the
full text and for how this fits with the MIT-licensed code inherited from
upstream and the third-party libraries built into the core packages.
