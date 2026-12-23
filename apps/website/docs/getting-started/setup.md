# Bundlers and hosting

Set up ffmpeg.wasm in your project, and host the files yourself if you need to.

Two things have to load: the **worker**, a background script from
`@project516/ffmpeg-wasm`, and the **core**, FFmpeg compiled to WebAssembly.
The worker must come from your own site. The core may come from a CDN, which is
the default.

```js
const ffmpeg = new FFmpeg();
await ffmpeg.load();
```

## Good to know

- Vite needs one setting, or the worker does not load.
- A plain `<script>` page must host the worker files itself.
- A browser extension may not use the CDN default.

## Vite {#vite}

Tell Vite not to pre-bundle the packages:

```js
// vite.config.js
import { defineConfig } from 'vite';

export default defineConfig({
  optimizeDeps: {
    exclude: ['@project516/ffmpeg-wasm', '@project516/ffmpeg-wasm-util'],
  },
});
```

This applies to React, Vue, SvelteKit and other Vite projects. See the
[example apps](/docs/getting-started/examples).

If you pass your own `coreURL`, use the `esm` build of the core, in
`dist/esm`. A `umd` URL that you pass through `toBlobURL()` fails with Vite.

## webpack and Next.js {#webpack-and-nextjs}

webpack finds and bundles the worker itself. The Next.js example app needs no
config. FFmpeg runs in the browser, so use it from a client component
(`'use client'`). The example also turns off server rendering with
`next/dynamic`.

## Angular {#angular}

Angular does not bundle workers from `node_modules`. Copy the worker files in
`angular.json`, under your build `assets`:

```json
{
  "glob": "*.js",
  "input": "node_modules/@project516/ffmpeg-wasm/dist/esm",
  "output": "ffmpeg"
}
```

Then point `load()` at the copy:

```js
await ffmpeg.load({
  classWorkerURL: new URL('ffmpeg/worker.js', document.baseURI).href,
});
```

## Plain script tags {#script-tags}

Without a bundler, the packages set two global names: `FFmpegWASM` and
`FFmpegUtil`. Copy these files to your site:

- from `node_modules/@project516/ffmpeg-wasm/dist/umd`: `ffmpeg.js` and the
  numbered file next to it, such as `43.ffmpeg.js`. That is the worker. Keep
  both in the same folder. The number can change between releases.
- from `node_modules/@project516/ffmpeg-wasm-util/dist/umd`: `index.js`, here
  renamed to `util.js`.

```html
<input type="file" id="picker" />
<script src="/ffmpeg/ffmpeg.js"></script>
<script src="/ffmpeg/util.js"></script>
<script>
  const { FFmpeg } = FFmpegWASM;
  const { fetchFile } = FFmpegUtil;
  const ffmpeg = new FFmpeg();

  document.getElementById('picker').onchange = async ({ target }) => {
    await ffmpeg.load();
    await ffmpeg.writeFile('input', await fetchFile(target.files[0]));
    const code = await ffmpeg.exec(['-i', 'input', 'output.mp4']);
    if (code !== 0) return console.error('FFmpeg failed', code);
    const data = await ffmpeg.readFile('output.mp4');
    console.log(data.length, 'bytes');
  };
</script>
```

The [vanilla example](https://github.com/Project516/ffmpeg.wasm/tree/master/apps/vanilla-app)
is a complete project.

## Host the core yourself {#self-host}

Copy `ffmpeg-core.js` and `ffmpeg-core.wasm` from the core package's `dist/umd`
folder (for script tags) or `dist/esm` folder (for bundlers) to your site, and
pass their URLs:

```js
await ffmpeg.load({
  coreURL: '/core/ffmpeg-core.js',
  wasmURL: '/core/ffmpeg-core.wasm',
});
```

The core packages are `@project516/ffmpeg-wasm-core`, `-core-jspi`, `-core-mt`
and `-core-audio`. See [choose a core](/docs/getting-started/cores). Passing
`coreURL` turns off the automatic choice between the JSPI and Asyncify cores.

### Load the core from its URL {#load-the-core-from-its-url}

Pass a normal URL when you can. The browser can then reuse the compiled wasm on
later visits. `toBlobURL()` makes the page read the 32 to 40 MB core into a new
blob on every load. A core on another origin needs CORS headers in both cases,
and jsDelivr sends them. You need `toBlobURL()` for the
[multithread core](/docs/getting-started/cores#multithread-core) from a CDN.

### Load a core you already have {#load-from-data}

An offline app or a browser extension may already hold the core's two files as a
`Blob` or bytes. Pass them to `load()` (available from 0.22.0):

```js
await ffmpeg.load({ coreData, wasmData });
```

Use the files of the build your bundler needs, as for a URL: `dist/esm` with
Vite, `dist/umd` with a script tag. In Node.js, pass a path as `coreURL` instead.

## Browser extensions (Manifest V3) {#browser-extensions}

:::caution
This section comes from the browser platform's rules. We have not tested
ffmpeg.wasm in an extension.
:::

- **Remote code is not allowed**, so the CDN default cannot be used. Ship the
  worker and core files inside the extension, and pass
  `chrome.runtime.getURL(...)` as `coreURL` and `wasmURL`.
  [Chrome's rule](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code).
- **WebAssembly needs permission.** Add `'wasm-unsafe-eval'` to the
  `extension_pages` entry of
  [`content_security_policy`](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy).
- **A service worker cannot start a worker.** Run ffmpeg.wasm in an extension
  page instead. In Chrome, the background service worker can create an
  [offscreen document](https://developer.chrome.com/docs/extensions/reference/api/offscreen)
  with the `WORKERS` reason.

## Browser support {#browser-support}

The cores use WebAssembly SIMD. The default core is picked by whether the
browser has JSPI. See the
[WebAssembly feature table](https://webassembly.org/features/) for which
browsers have each one. The multithread core also needs
[cross-origin isolation](/docs/getting-started/cores#cross-origin-isolation).
