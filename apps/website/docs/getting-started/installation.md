import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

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
