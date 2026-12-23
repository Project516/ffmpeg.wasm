# Progress and cancelling

Show how far a command is, and stop one that takes too long.

```js
ffmpeg.on('progress', ({ progress, time }) => {
  console.log(`${Math.round(progress * 100)} %, ${time / 1000000} s done`);
});
const code = await ffmpeg.exec(['-i', 'input.webm', 'output.mp4']);
```

## Good to know

- **Progress is experimental.** It may not work for some commands, such as
  joining videos or converting images.
- `progress` stays between 0 and 1. It stays 0 for an input with no known
  duration until the command ends.
- **Aborting does not always stop FFmpeg.** See [abort](#abort).

## Progress {#progress}

`time` is the position in the output, in microseconds. Use
`ffmpeg.off('progress', callback)` to stop listening. For FFmpeg's text output,
listen to `log` the same way:

```js
ffmpeg.on('log', ({ message }) => console.log(message));
```

`on()` hears every command. To follow one command, pass `onLog` or `onProgress`
to its `exec()` or `ffprobe()` call. Both are available from 0.22.0.

```js
await ffmpeg.exec(['-i', 'input.webm', 'output.mp4'], -1, {
  onProgress: ({ progress }) => { bar.value = progress; },
});
```

FFmpeg writes its banner, progress and warnings to `stderr`, like the native
`ffmpeg` program, so most log messages have the type `stderr`. A few outputs,
such as `ffprobe` results printed without `-o`, go to `stdout`.

### Download progress

The core is large, so you may want a bar while it downloads. `toBlobURL()`
downloads a file, reports progress, and returns a local `blob:` URL:

```js
import { toBlobURL } from '@project516/ffmpeg-wasm-util';

const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core@0.22.0/dist/umd';
const onDownload = ({ url, received, total }) => {
  console.log(url, total > 0 ? `${Math.round((received / total) * 100)} %` : `${received} bytes`);
};

await ffmpeg.load({
  coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript', true, onDownload),
  wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm', true, onDownload),
});
```

`total` is `-1` when the server compresses the response or sends no
`Content-Length`. CDNs usually compress, so handle that case. Vite users need
`dist/esm` in `baseURL`. See [bundlers and hosting](/docs/getting-started/setup#vite).
A blob URL also costs something: see
[load the core from its URL](/docs/getting-started/setup#load-the-core-from-its-url).

## Timeout {#timeout}

The second argument of `exec()` is a time limit in milliseconds:

```js
const code = await ffmpeg.exec(['-i', 'input.webm', 'output.mp4'], 60000);
// 1 when the time limit stopped it. Some other failures also return 1.
```

A stopped command can leave a partial output file. Delete it or ignore it.

## Abort {#abort}

Pass an `AbortSignal` to stop from a button:

```ts
const controller = new AbortController();
const running = ffmpeg.exec(['-i', 'input.webm', 'output.mp4'], -1, { signal: controller.signal });
controller.abort();
await running.catch((e) => e.name); // "AbortError"
```

The promise always rejects with an `AbortError`. Whether FFmpeg itself stops
depends on `SharedArrayBuffer`, a kind of memory that the page and the worker
share:

- **Available** (Node.js, or a [cross-origin isolated](/docs/getting-started/cores#cross-origin-isolation)
  page): the command stops, and the worker is free for the next call.
- **Not available** (for example the single-thread core on an ordinary page):
  the command keeps running, and later calls wait for it. To stop it, call
  `ffmpeg.terminate()`, then `load()` again. That also deletes the files in the
  core's file system.

`ffprobe()` accepts `timeout` and `signal` too. They stop a running probe from
0.22.0.
