import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';
import coreSizes from '@site/src/data/core-sizes.json';

# Installation

:::note
ffmpeg.wasm supports running in the browser and in Node.js, see
[Usage](/docs/getting-started/usage#nodejs) and [FAQ](/docs/faq) for more
details.
:::

## Package managers

Install ffmpeg.wasm using a package manager:

<Tabs>
<TabItem value="pnpm" label="pnpm" default>

```bash
pnpm add @project516/ffmpeg-wasm @project516/ffmpeg-wasm-util
```

</TabItem>
<TabItem value="npm" label="npm">

```bash
npm install @project516/ffmpeg-wasm @project516/ffmpeg-wasm-util
```

</TabItem>
<TabItem value="yarn" label="yarn">

```bash
yarn add @project516/ffmpeg-wasm @project516/ffmpeg-wasm-util
```

</TabItem>
</Tabs>

:::info
`@project516/ffmpeg-wasm` spawns a web worker, so you cannot import it from a CDN such as
jsdelivr. Download it and host it on your server.
:::

:::note
In the browser, `load()` fetches the core from a CDN by default, so `@project516/ffmpeg-wasm-core` does not need to be installed. In Node.js there is no CDN default. Install `@project516/ffmpeg-wasm-core` (or `@project516/ffmpeg-wasm-core-mt` for the multithread core) yourself, or pass `coreURL` to `load()`. See [Usage](/docs/getting-started/usage#nodejs).
:::

:::note
`@project516/ffmpeg-wasm-core-jspi` is a faster single-thread core that uses JSPI. `load()` uses it by default on a runtime with JSPI. See [Usage](/docs/getting-started/usage#jspi-core).
:::

## Audio-only core

If you only work with audio, `@project516/ffmpeg-wasm-core-audio` is a
single-thread core built with the [`audio` preset](/docs/presets). Its wasm
file is {(coreSizes["core-audio"]["ffmpeg-core.wasm"] / 1e6).toFixed(1)} MB
before compression, against {(coreSizes.core["ffmpeg-core.wasm"] / 1e6).toFixed(1)} MB
for `@project516/ffmpeg-wasm-core`. It needs no `SharedArrayBuffer`.

`load()` never picks it by itself. Install it and pass its files:

```bash
pnpm add @project516/ffmpeg-wasm-core-audio
```

```js
// Vite. With another bundler, use its way to get the URL of a file.
import coreURL from "@project516/ffmpeg-wasm-core-audio?url";
import wasmURL from "@project516/ffmpeg-wasm-core-audio/wasm?url";

await ffmpeg.load({ coreURL, wasmURL });
```

In Node.js, pass the path from
`require.resolve('@project516/ffmpeg-wasm-core-audio')` as `coreURL`.

It has no video encoders. For a file with cover art, add `-vn` to drop the
cover. To keep it in mp3, flac, m4a, mp4, mov or Matroska output, add
`-c:v copy` instead. Ogg and WebM output needs `-vn`. The
[`audio` preset](/docs/presets) lists the formats it reads and writes.
