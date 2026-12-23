# Node.js

Run the same API on a server or in a script. Install a core too, because Node.js
has no CDN default:

```bash
pnpm add @project516/ffmpeg-wasm @project516/ffmpeg-wasm-util @project516/ffmpeg-wasm-core
```

```js
import { writeFile } from 'node:fs/promises';
import { FFmpeg } from '@project516/ffmpeg-wasm';
import { fetchFile } from '@project516/ffmpeg-wasm-util';

const ffmpeg = new FFmpeg();
await ffmpeg.load();

await ffmpeg.writeFile('input.webm', await fetchFile('./input.webm'));
const code = await ffmpeg.exec(['-i', 'input.webm', 'output.mp4']);
if (code !== 0) throw new Error(`FFmpeg failed with exit code ${code}`);
await writeFile('output.mp4', await ffmpeg.readFile('output.mp4'));

ffmpeg.terminate();
```

## Good to know

- **FFmpeg does not see your disk.** It has its own file system in memory.
- **`fetchFile()` reads any path you give it**, including `../secret.txt`, like
  `fs.readFile()`. Never build the path from untrusted input.
- **The package is ESM.** `import` always works. `require()` needs a Node.js
  that can `require()` ES modules, or it fails with `ERR_REQUIRE_ESM`.

For the faster [JSPI core](/docs/getting-started/cores#jspi-core), also install
`@project516/ffmpeg-wasm-core-jspi`. `load()` then uses it on a Node.js with
JSPI. The work runs in a `worker_threads` Worker.

`fetchFile()` reads a local path or a `file:` URL. `coreURL` and `wasmURL` also
accept a file system path, including a Windows path, or a `file:` URL.

## Multithread core {#multithread-core}

`load()` never picks it. Install it and pass its path:

```js
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const coreURL = require.resolve('@project516/ffmpeg-wasm-core-mt');

await ffmpeg.load({ coreURL });
```

## Known gaps {#known-gaps}

- Finding the default core uses `import.meta.resolve()`, which needs a current
  Node.js. On an older one, `load()` without `coreURL` throws.
- Finding the default core walks `node_modules`. It works with npm and pnpm, but
  not Yarn PnP. Pass `coreURL` there.
- `coreURL` cannot be a `blob:` URL, because Node.js cannot `import()` one.
  `toBlobURL()` still works for `wasmURL`.
- Node.js `import()` has no CORS or CSP limits, so never take `coreURL` from
  untrusted input.
- `classWorkerURL` only works in browsers. Node.js ignores it.
