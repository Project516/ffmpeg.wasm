import coreSizes from "@site/src/data/core-sizes.json";

# Usage

Learn the basics of using ffmpeg.wasm.

:::note
Read [Overview](/docs/overview) first.
:::

The examples download ffmpeg-core when you press the load button. The
single-thread core is about {Math.round(coreSizes.core["ffmpeg-core.wasm"] / 1e6)} MB and the multi-thread core about
{Math.round(coreSizes["core-mt"]["ffmpeg-core.wasm"] / 1e6)} MB, before the CDN compresses them.

## Transcode webm to mp4 video

:::caution
If you are a [vite](https://vitejs.dev/) user, use `esm` in **baseURL** instead of `umd`:

~~https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core@0.21.0/dist/umd~~ => https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core@0.21.0/dist/esm
:::

```jsx live
// import { FFmpeg } from '@project516/ffmpeg-wasm';
// import { fetchFile } from '@project516/ffmpeg-wasm-util';
function() {
    const [loaded, setLoaded] = useState(false);
    const ffmpegRef = useRef(new FFmpeg());
    const videoRef = useRef(null);
    const messageRef = useRef(null);

    const load = async () => {
        const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core@0.21.0/dist/umd'
        const ffmpeg = ffmpegRef.current;
        ffmpeg.on('log', ({ message }) => {
            messageRef.current.textContent = message;
            console.log(message);
        });
        // jsDelivr sends CORS headers, so the core loads from its URL
        // directly, and the browser can reuse the compiled wasm next visit.
        await ffmpeg.load({
            coreURL: `${baseURL}/ffmpeg-core.js`,
            wasmURL: `${baseURL}/ffmpeg-core.wasm`,
        });
        setLoaded(true);
    }

    const transcode = async () => {
        const ffmpeg = ffmpegRef.current;
        await ffmpeg.writeFile('input.webm', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/Big_Buck_Bunny_180_10s.webm'));
        await ffmpeg.exec(['-i', 'input.webm', 'output.mp4']);
        const data = await ffmpeg.readFile('output.mp4');
        videoRef.current.src =
            URL.createObjectURL(new Blob([data.buffer], {type: 'video/mp4'}));
    }

    return (loaded
        ? (
            <>
                <video ref={videoRef} controls></video><br/>
                <button onClick={transcode}>Transcode webm to mp4</button>
                <p ref={messageRef}></p>
                <p>Open Developer Tools (Ctrl+Shift+I) to View Logs</p>
            </>
        )
        : (
            <button onClick={load}>Load ffmpeg-core</button>
        )
    );
}
```

:::tip
Load the core from its URL. The browser can then reuse the compiled wasm on
later visits, and the page does not re-read the 32 to 40 MB core into a new
blob on every load, which `toBlobURL()` does. A host on another origin must
send CORS headers either way, as jsDelivr does, since `toBlobURL()` fetches
the files too. Use `toBlobURL()` only for the multithread core below.
:::

## Transcode webm to mp4 video (multi-thread)

:::caution
The multithread core needs `SharedArrayBuffer`, which needs the page to be
cross-origin isolated. Serve the page with the headers
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` (or `credentialless`). See MDN's
[SharedArrayBuffer security requirements](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer#security_requirements)
for details.
:::

:::caution
Under Vite and other bundlers that use the ESM build, serve the `core-mt`
files from your page's own origin and pass that URL as `coreURL`. The ESM
multithread core starts its threads from its own URL, which a `blob:` URL
cannot resolve, and a page cannot start workers from another origin.
:::

```jsx live
// import { FFmpeg } from '@project516/ffmpeg-wasm';
// import { fetchFile, toBlobURL } from '@project516/ffmpeg-wasm-util';
function() {
    const [loaded, setLoaded] = useState(false);
    const ffmpegRef = useRef(new FFmpeg());
    const videoRef = useRef(null);
    const messageRef = useRef(null);

    const load = async () => {
        const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core-mt@0.21.0/dist/umd'
        const ffmpeg = ffmpegRef.current;
        ffmpeg.on('log', ({ message }) => {
            messageRef.current.textContent = message;
            console.log(message);
        });
        // The multithread core starts its threads from coreURL, and a page
        // can only start workers from its own origin, so it loads through
        // a same-origin blob: URL.
        await ffmpeg.load({
            coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
            wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
        });
        setLoaded(true);
    }

    const transcode = async () => {
        const ffmpeg = ffmpegRef.current;
        await ffmpeg.writeFile('input.webm', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/Big_Buck_Bunny_180_10s.webm'));
        await ffmpeg.exec(['-i', 'input.webm', 'output.mp4']);
        const data = await ffmpeg.readFile('output.mp4');
        videoRef.current.src =
            URL.createObjectURL(new Blob([data.buffer], {type: 'video/mp4'}));
    }

    return (loaded
        ? (
            <>
                <video ref={videoRef} controls></video><br/>
                <button onClick={transcode}>Transcode webm to mp4</button>
                <p ref={messageRef}></p>
                <p>Open Developer Tools (Ctrl+Shift+I) to View Logs</p>
            </>
        )
        : (
            <button onClick={load}>Load ffmpeg-core</button>
        )
    );
}
```

### Thread pool size

The multithread core starts 32 threads when it loads, which takes time and
memory. If your commands need fewer, pass `pthreadPoolSize` to `load()`:

```js
await ffmpeg.load({ coreURL, wasmURL, pthreadPoolSize: 8 });
```

A command that needs more threads than the pool has fails instead of hanging.
Peak threads per command, for a 1-second H.264 input with the default
`-threads`: remux 2, VP9 encode 14, MPEG-4 16, scale 18, x265 19, x264 and VP9
outputs 21, x265 and x264 outputs 26, three x264 outputs 28, two x265 outputs
31. A pool of 8 loaded in about half the time and memory of 32 in our
measurements. The other cores ignore the option.

## Transcode video with timeout

```jsx live
// import { FFmpeg } from '@project516/ffmpeg-wasm';
// import { fetchFile } from '@project516/ffmpeg-wasm-util';
function() {
    const [loaded, setLoaded] = useState(false);
    const ffmpegRef = useRef(new FFmpeg());
    const videoRef = useRef(null);
    const messageRef = useRef(null);

    const load = async () => {
        const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core@0.21.0/dist/umd'
        const ffmpeg = ffmpegRef.current;
        ffmpeg.on('log', ({ message }) => {
            messageRef.current.textContent = message;
            console.log(message);
        });
        // jsDelivr sends CORS headers, so the core loads from its URL
        // directly, and the browser can reuse the compiled wasm next visit.
        await ffmpeg.load({
            coreURL: `${baseURL}/ffmpeg-core.js`,
            wasmURL: `${baseURL}/ffmpeg-core.wasm`,
        });
        setLoaded(true);
    }

    const transcode = async () => {
        const ffmpeg = ffmpegRef.current;
        await ffmpeg.writeFile('input.webm', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/Big_Buck_Bunny_180_10s.webm'));
        // The exec should stop after 1 second.
        await ffmpeg.exec(['-i', 'input.webm', 'output.mp4'], 1000);
        const data = await ffmpeg.readFile('output.mp4');
        videoRef.current.src =
            URL.createObjectURL(new Blob([data.buffer], {type: 'video/mp4'}));
    }

    return (loaded
        ? (
            <>
                <video ref={videoRef} controls></video><br/>
                <button onClick={transcode}>Transcode webm to mp4</button>
                <p ref={messageRef}></p>
                <p>Open Developer Tools (Ctrl+Shift+I) to View Logs</p>
            </>
        )
        : (
            <button onClick={load}>Load ffmpeg-core</button>
        )
    );
}
```

## Transcode video with progress (experimental)

:::danger
`progress` is experimental and might not work for some commands, such as
concatenating video files or converting image files. `progress` stays between 0 and 1, and stays 0 for an input with no known
duration until the command ends.
:::

```jsx live
// import { FFmpeg } from '@project516/ffmpeg-wasm';
// import { fetchFile } from '@project516/ffmpeg-wasm-util';
function() {
    const [loaded, setLoaded] = useState(false);
    const ffmpegRef = useRef(new FFmpeg());
    const videoRef = useRef(null);
    const messageRef = useRef(null);

    const load = async () => {
        const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core@0.21.0/dist/umd'
        const ffmpeg = ffmpegRef.current;
        // Listen to progress event instead of log.
        ffmpeg.on('progress', ({ progress, time }) => {
            messageRef.current.textContent = `${progress * 100} % (transcoded time: ${time / 1000000} s)`;
        });
        // jsDelivr sends CORS headers, so the core loads from its URL
        // directly, and the browser can reuse the compiled wasm next visit.
        await ffmpeg.load({
            coreURL: `${baseURL}/ffmpeg-core.js`,
            wasmURL: `${baseURL}/ffmpeg-core.wasm`,
        });
        setLoaded(true);
    }

    const transcode = async () => {
        const ffmpeg = ffmpegRef.current;
        await ffmpeg.writeFile('input.webm', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/Big_Buck_Bunny_180_10s.webm'));
        await ffmpeg.exec(['-i', 'input.webm', 'output.mp4']);
        const data = await ffmpeg.readFile('output.mp4');
        videoRef.current.src =
            URL.createObjectURL(new Blob([data.buffer], {type: 'video/mp4'}));
    }

    return (loaded
        ? (
            <>
                <video ref={videoRef} controls></video><br/>
                <button onClick={transcode}>Transcode webm to mp4</button>
                <p ref={messageRef}></p>
            </>
        )
        : (
            <button onClick={load}>Load ffmpeg-core</button>
        )
    );
}
```

## Split video into segments of equal duration

```jsx live
// import { FFmpeg } from '@project516/ffmpeg-wasm';
// import { fetchFile } from '@project516/ffmpeg-wasm-util';
function() {
    const [loaded, setLoaded] = useState(false);
    const ffmpegRef = useRef(new FFmpeg());
    const videoRef = useRef(null);
    const messageRef = useRef(null);

    const load = async () => {
        const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core@0.21.0/dist/umd'
        const ffmpeg = ffmpegRef.current;
        ffmpeg.on('log', ({ message }) => {
            messageRef.current.textContent = message;
            console.log(message);
        });
        // jsDelivr sends CORS headers, so the core loads from its URL
        // directly, and the browser can reuse the compiled wasm next visit.
        await ffmpeg.load({
            coreURL: `${baseURL}/ffmpeg-core.js`,
            wasmURL: `${baseURL}/ffmpeg-core.wasm`,
        });
        setLoaded(true);
    }

    const transcode = async () => {
        const ffmpeg = ffmpegRef.current;
        await ffmpeg.writeFile('input.webm', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/Big_Buck_Bunny_180_10s.webm'));
        await ffmpeg.exec([
            '-i',
            'input.webm',
            '-f',
            'segment',
            '-segment_time',
            '3',
            '-g',
            '9',
            '-sc_threshold',
            '0',
            '-force_key_frames',
            'expr:gte(t,n_forced*9)',
            '-reset_timestamps',
            '1',
            '-map',
            '0',
            'output_%d.mp4'
        ]);
        const data = await ffmpeg.readFile('output_1.mp4');
        videoRef.current.src =
            URL.createObjectURL(new Blob([data.buffer], {type: 'video/mp4'}));
    }

    return (loaded
        ? (
            <>
                <video ref={videoRef} controls></video><br/>
                <button onClick={transcode}>Split video to segments of 3 sec. and plays 2nd segment</button>
                <p ref={messageRef}></p>
                <p>Open Developer Tools (Ctrl+Shift+I) to View Logs</p>
            </>
        )
        : (
            <button onClick={load}>Load ffmpeg-core</button>
        )
    );
}
```

## Display Text on the video

```jsx live
// import { FFmpeg } from '@project516/ffmpeg-wasm';
// import { fetchFile } from '@project516/ffmpeg-wasm-util';
function() {
    const [loaded, setLoaded] = useState(false);
    const ffmpegRef = useRef(new FFmpeg());
    const videoRef = useRef(null);
    const messageRef = useRef(null);

    const load = async () => {
        const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core@0.21.0/dist/umd'
        const ffmpeg = ffmpegRef.current;
        ffmpeg.on('log', ({ message }) => {
            messageRef.current.textContent = message;
            console.log(message);
        });
        // jsDelivr sends CORS headers, so the core loads from its URL
        // directly, and the browser can reuse the compiled wasm next visit.
        await ffmpeg.load({
            coreURL: `${baseURL}/ffmpeg-core.js`,
            wasmURL: `${baseURL}/ffmpeg-core.wasm`,
        });
        setLoaded(true);
    }

    const transcode = async () => {
        const ffmpeg = ffmpegRef.current;
        await ffmpeg.writeFile('input.webm', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/Big_Buck_Bunny_180_10s.webm'));
        await ffmpeg.writeFile('arial.ttf', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/arial.ttf'));
        await ffmpeg.exec([
            '-i',
            'input.webm',
            '-vf',
            'drawtext=fontfile=/arial.ttf:text=\'ffmpeg.wasm\':x=10:y=10:fontsize=24:fontcolor=white',
            'output.mp4',
        ]);
        const data = await ffmpeg.readFile('output.mp4');
        videoRef.current.src =
            URL.createObjectURL(new Blob([data.buffer], {type: 'video/mp4'}));
    }

    return (loaded
        ? (
            <>
                <video ref={videoRef} controls></video><br/>
                <button onClick={transcode}>Transcode webm to mp4 with text</button>
                <p ref={messageRef}></p>
                <p>Open Developer Tools (Ctrl+Shift+I) to View Logs</p>
            </>
        )
        : (
            <button onClick={load}>Load ffmpeg-core</button>
        )
    );
}
```

## Interlace 2 Videos

```jsx live
// import { FFmpeg } from '@project516/ffmpeg-wasm';
// import { fetchFile } from '@project516/ffmpeg-wasm-util';
function() {
    const [loaded, setLoaded] = useState(false);
    const ffmpegRef = useRef(new FFmpeg());
    const videoRef = useRef(null);
    const messageRef = useRef(null);

    const load = async () => {
        const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core@0.21.0/dist/umd'
        const ffmpeg = ffmpegRef.current;
        ffmpeg.on('log', ({ message }) => {
            messageRef.current.textContent = message;
            console.log(message);
        });
        // jsDelivr sends CORS headers, so the core loads from its URL
        // directly, and the browser can reuse the compiled wasm next visit.
        await ffmpeg.load({
            coreURL: `${baseURL}/ffmpeg-core.js`,
            wasmURL: `${baseURL}/ffmpeg-core.wasm`,
        });
        setLoaded(true);
    }

    const transcode = async () => {
        const ffmpeg = ffmpegRef.current;
        await ffmpeg.writeFile('input.webm', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/Big_Buck_Bunny_180_10s.webm'));
        await ffmpeg.writeFile('reversed.webm', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/Big_Buck_Bunny_180_10s_reversed.webm'));
        await ffmpeg.exec([
            '-i',
            'input.webm',
            '-i',
            'reversed.webm',
            '-filter_complex',
            '[0:v][1:v]blend=all_expr=\'A*(if(eq(0,N/2),1,T))+B*(if(eq(0,N/2),T,1))\'',
            'output.mp4',
        ]);
        const data = await ffmpeg.readFile('output.mp4');
        videoRef.current.src =
            URL.createObjectURL(new Blob([data.buffer], {type: 'video/mp4'}));
    }

    return (loaded
        ? (
            <>
                <video ref={videoRef} controls></video><br/>
                <button onClick={transcode}>Interlace two webm video to mp4</button>
                <p ref={messageRef}></p>
                <p>Open Developer Tools (Ctrl+Shift+I) to View Logs</p>
            </>
        )
        : (
            <button onClick={load}>Load ffmpeg-core</button>
        )
    );
}
```

## Use WORKERFS

`mount()` exposes a `File` or `Blob` to ffmpeg without copying it into memory.
The mount is read-only, so write outputs outside it.

```ts
import { FFFSType } from '@project516/ffmpeg-wasm';

await ffmpeg.createDir('/input');
await ffmpeg.mount(FFFSType.WORKERFS, { files: [file] }, '/input');
await ffmpeg.exec(['-i', `/input/${file.name}`, 'output.mp4']);
await ffmpeg.unmount('/input');
```

Use `{ blobs: [{ name: 'input.mp4', data: blob }] }` for a `Blob` that is not
a `File`.

## Abort exec() with signal

Aborting rejects the promise with an `AbortError`. Where `SharedArrayBuffer`
is available, on a cross-origin isolated page or in Node.js, it also stops the
running `exec()` command, the way `timeout` does, so the worker is free for the
next call. The command's own exit code is `1`, but the promise has already
rejected, so you do not see it. Without `SharedArrayBuffer`, such as the
single-thread core on a page that is not cross-origin isolated, the command
keeps running in the worker, and later calls wait for it to finish. `ffprobe()`
accepts a signal but, like its `timeout`, does not stop a running command.

```ts
const controller = new AbortController();
const running = ffmpeg.exec(args, -1, { signal: controller.signal });
controller.abort();
await running.catch((e) => e.name); // "AbortError"
```

## Recover from a core crash

If the core traps (a wasm `RuntimeError`) during a call, that call rejects
with the error, every pending call rejects, and the instance is unloaded.
`ffmpeg.loaded` is `false` and later calls reject with a "not loaded" error.
The core's memory may be corrupt after a trap, so call `load()` to start a
new one. An `abort()` inside FFmpeg during `exec()` or `ffprobe()` is not
treated as a trap. The call resolves with a nonzero exit code and the core
stays loaded.

```ts
try {
  await ffmpeg.exec(args);
} catch (e) {
  if (!ffmpeg.loaded) await ffmpeg.load();
}
```

## Read and write files in chunks

`open()`, `read()`, `write()` and `close()` work on a file descriptor, so a
large file can be written as it arrives instead of held in one array.

```ts
const fd = await ffmpeg.open("input.mp4", "w");
for await (const chunk of response.body) await ffmpeg.write(fd, chunk);
await ffmpeg.close(fd);
await ffmpeg.exec(["-i", "input.mp4", "output.mp4"]);
```

- `open(path, flags)` takes Node.js-style flags (`"r"`, `"r+"`, `"w"`, `"w+"`,
  `"a"`, `"a+"`) and resolves to the file descriptor.
- `read(fd, length, position?)` resolves to up to `length` bytes, empty at the
  end of the file. Without `position` it continues from the last read or write.
  With `position` the file offset does not move.
- `write(fd, data, position?)` resolves to the number of bytes written. The
  offset moves the same way as for `read()`, except that on a descriptor
  opened with `"a"` or `"a+"` every write first moves it to the end of the
  file, so a write without `position` appends. Like
  `writeFile()`, it transfers `data` and leaves it empty unless you pass
  `{ transfer: false }` as the last argument.
- `close(fd)` releases the descriptor. Using it afterwards rejects.

The data still lives in the in-memory file system, and `exec()` reads its
input from there. This does not stream input into ffmpeg.

## Helpers: probe, transcode and extract frames

`probe()`, `transcode()` and `extractFrames()` cover common jobs without the
`writeFile()`, `exec()` and `readFile()` steps. Each takes a loaded `FFmpeg`
and a `File`, `Blob`, `URL` or `Uint8Array`. It puts the input into a
private directory of the virtual file system, runs ffmpeg, and removes
everything it created, including when ffmpeg fails. They work with both cores
and under Node.js. The existing `exec()` and file system calls are unchanged.

In the browser, `probe()`, and `extractFrames()` with `count` or `duration`,
mount a `File` or `Blob` input with [`WORKERFS`](#use-workerfs), so ffmpeg
reads only the parts it needs and large files are quick. Other calls copy the
whole input into memory first, because they usually read all of it and a
mounted file is slower to read from start to end. Under Node.js, and with a
core built without `WORKERFS`, every helper copies.

```js
import { FFmpeg, probe, transcode, extractFrames } from '@project516/ffmpeg-wasm';

const ffmpeg = new FFmpeg();
await ffmpeg.load();

// ffprobe's -show_format -show_streams JSON.
const info = await probe(ffmpeg, file);
const video = info.streams.find((s) => s.codec_type === 'video');
console.log(info.format.duration, video.width, video.height);

// The converted file's bytes. `format` is the output file extension.
const webm = await transcode(ffmpeg, file, {
  format: 'webm',
  videoCodec: 'libvpx-vp9',
  width: 640, // height follows the aspect ratio
  onProgress: ({ progress }) => console.log(progress),
});

// Only the container changes, so nothing is encoded again.
const mkv = await transcode(ffmpeg, file, { format: 'mkv', copyStreams: true });

// Encoded images, in order. They are held in memory, so limit long videos.
const frames = await extractFrames(ffmpeg, file, { fps: 1, width: 320 });
const url = URL.createObjectURL(new Blob([frames[0]], { type: 'image/png' }));
```

`copyStreams` makes `transcode()` copy every stream that no other option
changes, which takes a small fraction of the time and loses no quality. When
the new container cannot hold the streams, such as H.264 in WebM, it encodes
them as usual. A `start` time then moves back to the keyframe before it.

A helper rejects with ffmpeg's last log lines when the command fails.
Options beyond the ones shown go in `args` for `transcode()`, and every
helper accepts `timeout` and `signal` like `exec()`. A `Uint8Array` input is
copied, because `writeFile()` hands its buffer to the worker. To keep your own
`Uint8Array` intact, call `writeFile(path, data, { transfer: false })`, which
copies it instead.

Calling `load()` on an already loaded `FFmpeg` keeps the loaded core and
resolves `false`. Call `terminate()` first to load a different core.

A `file:` URL input needs a current Node.js.

`extractFrames()` writes `png`, `jpg` or `webp` images. `webp` needs a core
built with libwebp, which the default core has.

For a thumbnail strip, `keyframesOnly: true` decodes only keyframes, which is
much faster because the other frames are never decoded:

```js
const thumbnails = await extractFrames(ffmpeg, file, {
  keyframesOnly: true,
  width: 160,
});
```

- How far apart the images are depends on how the video was encoded, often
  several seconds.
- With `fps`, the images are evenly spaced instead. A keyframe repeats when
  keyframes are further apart than `1 / fps`, and the list ends near the last
  keyframe.
- With `start`, the first image is the first keyframe at or after it, so the
  list is empty when there is none.

## JSPI core

:::note
When you call `load()` without `coreURL`, `@project516/ffmpeg-wasm` loads
`@project516/ffmpeg-wasm-core-jspi` if the runtime has JSPI, and
`@project516/ffmpeg-wasm-core` if it does not or the JSPI core fails to load.
Under Node.js it picks the JSPI core only when that package is installed. To keep the Asyncify core, pass its
`coreURL`. This core is newer than the others; see its
[known issues](#jspi-core-known-issues).
:::

The Asyncify single-thread core, `@project516/ffmpeg-wasm-core`, switches
between FFmpeg's threads with Asyncify, which rewrites the wasm code. The JSPI core does the same job with
[JavaScript Promise Integration](https://github.com/WebAssembly/js-promise-integration),
a feature of the browser and Node.js. It runs the same FFmpeg and the same
thread scheduler, so it needs no `SharedArrayBuffer`. Its wasm
file is about {Math.round((1 - coreSizes["core-jspi"]["ffmpeg-core.wasm"] / coreSizes.core["ffmpeg-core.wasm"]) * 100)}% smaller than the Asyncify core's
({(coreSizes["core-jspi"]["ffmpeg-core.wasm"] / 1e6).toFixed(1)} MB against {(coreSizes.core["ffmpeg-core.wasm"] / 1e6).toFixed(1)} MB, before compression), and the CI
benchmark cases ran faster and used less memory.

It needs a runtime with JSPI: a current Chrome, Firefox or Safari, or a
current Node.js. An older Node.js may need `--experimental-wasm-jspi`. On any
other runtime the core fails to load.

To load it from your own copy instead of the CDN, point `coreURL` and
`wasmURL` at it. `FFmpeg` works the same as with the other cores:

```ts
const baseURL = "https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core-jspi@0.21.0/dist/umd";
await ffmpeg.load({
  coreURL: `${baseURL}/ffmpeg-core.js`,
  wasmURL: `${baseURL}/ffmpeg-core.wasm`,
});
```

Under Node.js, pass the path from `require.resolve('@project516/ffmpeg-wasm-core-jspi')`
as `coreURL`, as for [the multithread core](#multithread-core).

If you call the core directly without `FFmpeg`, `exec()` and `ffprobe()`
return a Promise instead of a number, so `await` them.

### JSPI core: known issues

- Only a runtime with JSPI can load it. The JSPI check only runs when you
  leave out `coreURL`, so a `coreURL` that points at this core fails on any
  other runtime.
- `exec()` and `ffprobe()` on the core return a Promise, and the core throws
  if you start a command while another runs. `FFmpeg` queues commands, so
  it is only a problem when you drive the core yourself.
- Some Node.js versions can hang at `process.exit()` after a command has finished, with
  any core. V8 can deadlock at shutdown when a background compile job is
  waiting for a garbage collection, which was about 2% of short runs on a
  busy CI runner. Let the process end on its own (`process.exitCode = 0`)
  instead of calling `process.exit()`.
- Abort and `timeout` work, in Node.js and in Chromium, Firefox and WebKit
  tests, and they behave as on the other cores. FFmpeg checks for them in its
  transcode loop, so a command stuck inside one decoder call, or before the
  loop starts, does not stop. `ffprobe()` does not stop. An abort needs
  `SharedArrayBuffer`, as on the other cores.
- When all threads wait for I/O the scheduler spins on the clock instead of
  waiting on a timer, so it can use a full CPU core while idle. The Asyncify
  core does the same.
- The scheduler does not update the engine's stack limits when it switches
  threads. The core is built without stack overflow checks, so nothing reads
  them, but a thread that overflows its stack is not detected.
- It has only been tested on short clips in CI, the wrapper test suites and
  FFmpeg's FATE tests. It has had no long-running or large-file testing, and
  no memory-leak testing over many commands.
- It is not on the Playground.

## Node.js

`@project516/ffmpeg-wasm` runs the same code in Node.js, using a
`worker_threads` Worker instead of a browser Worker. In the browser,
`load()` fetches the core from a CDN by default; in Node.js there is no
CDN default, so install `@project516/ffmpeg-wasm-core` yourself (and
`@project516/ffmpeg-wasm-core-jspi` too for the [JSPI core](#jspi-core) on a
runtime with JSPI):

```bash
pnpm add @project516/ffmpeg-wasm-core
```

With that installed, `load()` resolves it from `node_modules`
automatically, so `coreURL` is only needed to pick a custom build.

```js
import { FFmpeg } from '@project516/ffmpeg-wasm';
import { fetchFile } from '@project516/ffmpeg-wasm-util';

const ffmpeg = new FFmpeg();
await ffmpeg.load();

await ffmpeg.writeFile('input.webm', await fetchFile('./input.webm'));
await ffmpeg.exec(['-i', 'input.webm', 'output.mp4']);
const data = await ffmpeg.readFile('output.mp4');

await ffmpeg.terminate();
```

`fetchFile` reads a local path or a `file:` URL directly in Node.js instead
of going through `fetch()`. Under Node.js, `coreURL` and `wasmURL` also accept
a filesystem path, including a Windows path, or a `file:` URL.

### Multithread core

`@project516/ffmpeg-wasm-core-mt` has no default resolution; install it and
pass its `ffmpeg-core.js` path as `coreURL`:

```js
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const coreURL = require.resolve('@project516/ffmpeg-wasm-core-mt');

const ffmpeg = new FFmpeg();
await ffmpeg.load({ coreURL });
```

### Known gaps

- `@project516/ffmpeg-wasm`'s Node.js entry is ESM. `import` always works.
  `require()` only works on a Node.js version with synchronous
  `require(esm)` support; on an older one it fails with `ERR_REQUIRE_ESM`.
- `load()`'s default core resolution uses `import.meta.resolve()`, which
  needs a current Node.js. On an older one, `load()` without a `coreURL`
  throws.
- `classWorkerURL` is a browser-only option. `load()` always runs the
  bundled `worker_threads` entry under Node.js and ignores it.
- The default `coreURL` resolution relies on Node's ordinary
  `node_modules` directory walk, so it works under npm's hoisted layout
  and pnpm. It does not work under Yarn PnP, which only resolves a
  package's own declared dependencies; pass `coreURL` explicitly there.
- `coreURL` is caller-supplied configuration, the same as it is in the
  browser. Node's `import()` has no browser-style CORS/CSP restriction on
  what it loads, so treat `coreURL` like any other application-controlled
  path passed to `import()`, not like untrusted user input.
- `coreURL` cannot be a `blob:` URL under Node.js, because Node's ESM loader
  cannot `import()` one, unlike `fetch()`. Pass a `file://` path or
  package specifier instead. `toBlobURL()` still works for `wasmURL`.
- `fetchFile()` reads any path it is given, including one that resolves
  outside the current working directory, such as `../secret.txt`, the same
  as `fs.readFile()` does. It does not sandbox to the working directory;
  do not pass it a path built from untrusted input.
