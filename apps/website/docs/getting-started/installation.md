import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# Installation

ffmpeg.wasm runs FFmpeg in the browser and in Node.js. Install two packages:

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

Then load it and convert a file. `file` is a `File`, for example from
`<input type="file">`:

```js
import { FFmpeg, transcode } from '@project516/ffmpeg-wasm';

const ffmpeg = new FFmpeg();
await ffmpeg.load();
const mp4 = await transcode(ffmpeg, file, { format: 'mp4' });
```

## Good to know

- **The core is a separate download.** The core is FFmpeg compiled to
  WebAssembly (`ffmpeg-core.js` and `ffmpeg-core.wasm`). In the browser,
  `load()` fetches it from a CDN, so you do not need to install it. Node.js has
  no CDN default. See [Node.js](/docs/getting-started/nodejs).
- **You cannot import `@project516/ffmpeg-wasm` from a CDN.** It starts a web
  worker, and a page can only start workers from its own origin. Bundle it or
  host it on your server.
- **Your bundler may need one setting.** See
  [bundlers and hosting](/docs/getting-started/setup).

Next: [convert a file](/docs/getting-started/usage).
