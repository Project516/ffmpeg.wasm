<p align="center">
  <a href="#">
    <img alt="ffmpeg.wasm" width="128px" height="128px" src="https://github.com/Project516/ffmpeg.wasm/blob/master/apps/website/static/img/logo192.png"></img>
  </a>
</p>

# ffmpeg.wasm

FFmpeg compiled to WebAssembly, for browsers and Node.js. This is a
maintained fork of [ffmpegwasm/ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm),
which is no longer maintained.

[![CI](https://github.com/Project516/ffmpeg.wasm/actions/workflows/CI.yml/badge.svg)](https://github.com/Project516/ffmpeg.wasm/actions/workflows/CI.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)
[![npm](https://img.shields.io/npm/v/@project516/ffmpeg-wasm.svg)](https://www.npmjs.com/package/@project516/ffmpeg-wasm)

**[Try it in the playground](https://project516.dev/ffmpeg.wasm/playground)**.
Files stay in your browser. Nothing is uploaded.

What the fork adds:

- Current FFmpeg releases. Upstream stopped at FFmpeg 5.1.
- A single-thread core that runs the current FFmpeg CLI without
  `SharedArrayBuffer`, so the page needs no COOP and COEP headers.
- A JSPI core, loaded by default where the browser supports JSPI. It is
  faster and smaller than the Asyncify single-thread core.
- FFmpeg's own FATE test suite runs in CI on the single-thread and
  multithread cores, and a benchmark runs against all three cores.

## Migrate from @ffmpeg/ffmpeg

The API is the same. Swap the packages and the imports:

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

| core | needs | wasm size | H.264 to VP9, 1 sec clip | peak memory |
| --- | --- | --- | --- | --- |
| `core-jspi` (default with JSPI) | JSPI: Chrome 137+, Firefox 153+, Safari 27+ | 32.9 MB | 260 ms | 173 MB |
| `core` (Asyncify fallback) | nothing | 40.4 MB | 320 ms | 215 MB |
| `core-mt` | `SharedArrayBuffer` (COOP and COEP headers) | 33.3 MB | 770 ms | 644 MB |

Times are medians from one CI benchmark run in Node.js, not a browser. On a long
re-encode the multithread core wins: 10 seconds of 720p VP8 to MP4 takes
17.6 sec on `core-mt` and 41.2 sec on `core-jspi`. See
[benchmark results](https://project516.dev/ffmpeg.wasm/docs/results) and
[performance](https://project516.dev/ffmpeg.wasm/docs/performance).

## Install

```sh
pnpm add @project516/ffmpeg-wasm @project516/ffmpeg-wasm-util
```

The fork publishes these packages on npm under the `@project516` scope:

- [`@project516/ffmpeg-wasm`](https://www.npmjs.com/package/@project516/ffmpeg-wasm): the `FFmpeg` class and the helpers.
- [`@project516/ffmpeg-wasm-util`](https://www.npmjs.com/package/@project516/ffmpeg-wasm-util): functions for fetching files and loading the core.
- [`@project516/ffmpeg-wasm-core`](https://www.npmjs.com/package/@project516/ffmpeg-wasm-core): the single-thread core.
- [`@project516/ffmpeg-wasm-core-mt`](https://www.npmjs.com/package/@project516/ffmpeg-wasm-core-mt): the multi-thread core.
- [`@project516/ffmpeg-wasm-core-jspi`](https://www.npmjs.com/package/@project516/ffmpeg-wasm-core-jspi): a faster single-thread core that uses JSPI, the default on a runtime with JSPI.
- [`@project516/ffmpeg-wasm-types`](https://www.npmjs.com/package/@project516/ffmpeg-wasm-types): the TypeScript types.

The packages are drop-in replacements for `@ffmpeg/ffmpeg`, `@ffmpeg/util`, `@ffmpeg/core`, and `@ffmpeg/core-mt`: change the import paths and keep the same API.

## Documentation

- [Introduction](https://project516.dev/ffmpeg.wasm/docs/overview)
- [Getting
    Started](https://project516.dev/ffmpeg.wasm/docs/getting-started/installation)
- [API](https://project516.dev/ffmpeg.wasm/docs/api/ffmpeg/)
- [FAQ](https://project516.dev/ffmpeg.wasm/docs/faq)
- [Contribution](https://project516.dev/ffmpeg.wasm/docs/contribution/core)

## License

AGPL-3.0-or-later. The core packages embed FFmpeg built with `--enable-gpl`
and x264 and x265, which are GPL. Upstream's `@ffmpeg/core` is GPL for the
same reason. The `@project516/ffmpeg-wasm*` wrapper packages are
AGPL-3.0-or-later too. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for the
full text and for how this fits with the MIT-licensed code inherited from
upstream and the third-party libraries built into the core packages.
