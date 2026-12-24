import coreSizes from "@site/src/data/core-sizes.json";

# Choose a core

The core is FFmpeg compiled to WebAssembly. There are four. In the browser you
can start without choosing: `load()` picks a single-thread core for you.

```js
await ffmpeg.load(); // the JSPI core where supported, else the Asyncify core
```

| core package | needs | use it for |
| --- | --- | --- |
| `@project516/ffmpeg-wasm-core-jspi` | a browser or Node.js with JSPI | the default |
| `@project516/ffmpeg-wasm-core` | nothing special | the fallback |
| `@project516/ffmpeg-wasm-core-mt` | a cross-origin isolated page | encoding longer videos |
| `@project516/ffmpeg-wasm-core-audio` | nothing special | audio only, small download |

## Good to know

- **More threads are not always faster.** The multithread core starts its
  threads and reserves 1 GB of memory before it does any work. On a short job,
  a single-thread core is faster.
- **The multithread core does not work on an ordinary page.** It needs two HTTP
  headers. See [cross-origin isolation](#cross-origin-isolation).
- All cores use WebAssembly SIMD, instructions that process several values at
  once. An old browser without it cannot run them. See
  [browser support](/docs/getting-started/setup#browser-support).

For remuxing (`-c copy`), probing, short clips, low-memory devices and pages
that are not cross-origin isolated, use a single-thread core. See
[benchmark results](/docs/results) for the numbers.

## JSPI core {#jspi-core}

FFmpeg is written to use threads. A single-thread core has to switch between
them on one thread. JSPI
([JavaScript Promise Integration](https://github.com/WebAssembly/js-promise-integration))
is a browser and Node.js feature that can do this. Asyncify is the older way: it
rewrites the WebAssembly code, which makes it larger and slower.

Both cores run the same FFmpeg and need no `SharedArrayBuffer`. The JSPI core's
wasm file is about {Math.round((1 - coreSizes["core-jspi"]["ffmpeg-core.wasm"] / coreSizes.core["ffmpeg-core.wasm"]) * 100)}% smaller
({(coreSizes["core-jspi"]["ffmpeg-core.wasm"] / 1e6).toFixed(1)} MB against {(coreSizes.core["ffmpeg-core.wasm"] / 1e6).toFixed(1)} MB, before compression), and the CI
benchmark cases ran faster and used less memory.

`load()` without `coreURL` uses the JSPI core when the runtime has JSPI, and the
Asyncify core when it does not or the JSPI core fails to load. Under Node.js the
JSPI package must also be installed. To keep the Asyncify core, pass its
`coreURL`.

A current Chrome, Firefox, Safari or Node.js has JSPI. An older Node.js may need
`--experimental-wasm-jspi`. On any other runtime the JSPI core fails to load. To
host it yourself:

```ts
const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core-jspi@0.23.0/dist/umd'; // or your copy
await ffmpeg.load({
  coreURL: `${baseURL}/ffmpeg-core.js`,
  wasmURL: `${baseURL}/ffmpeg-core.wasm`,
});
```

### JSPI core: known issues {#jspi-core-known-issues}

This core is newer than the others.

- `load()` only checks for JSPI when you leave out `coreURL`. A `coreURL` that
  points at this core fails on a runtime without JSPI.
- If you use the core directly, without `FFmpeg`, `exec()` and `ffprobe()`
  return a Promise, and the core throws if you start a command while another
  runs. `FFmpeg` queues commands for you.
- Some Node.js versions can hang at `process.exit()` after a command has
  finished, with any core. It happened in about 2% of short runs on a busy CI
  runner. Set `process.exitCode = 0` and let the process end on its own.
- Abort and `timeout` work, tested in Node.js, Chromium, Firefox and WebKit.
  FFmpeg checks for them between steps, so a command stuck inside one decoder
  call, or before transcoding starts, does not stop. An abort needs
  `SharedArrayBuffer`, as on the other cores.
- While all of FFmpeg's threads wait for input or output, it can use a full CPU
  core. The Asyncify core does the same.
- A thread that overflows its stack is not detected.
- It has only been tested on short clips in CI, the wrapper tests and FFmpeg's
  FATE tests. It has had no long-running, large-file or memory-leak testing.
- It is not on the Playground.

### Browser codecs (WebCodecs) {#webcodecs}

The JSPI core can encode and decode video with the codecs built into the
browser, through [WebCodecs](https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API).
They are much faster than the encoders in the core. Filters, audio and
containers work as before. Available from 0.23.0.

```js
await ffmpeg.exec([
  '-c:v', 'h264_webcodecs', '-i', 'input.mp4', // decode in the browser
  '-vf', 'scale=1280:720',
  '-c:v', 'h264_webcodecs', '-b:v', '3M', 'output.mp4', // encode in the browser
]);
```

The names are `h264_webcodecs`, `hevc_webcodecs`, `vp9_webcodecs` and
`av1_webcodecs`. `-c:v` before `-i` picks the decoder, and after it the
encoder. You can use either one without the other. FFmpeg never picks these by
itself.

- **Quality is lower.** At the same size, a browser encoder looks worse than
  `libx264`. Use it when speed matters more, and raise `-b:v` to make up for
  it.
- **`-latency realtime`** after an encoder asks the browser for its low delay
  mode. The default is `quality`. In Firefox it is much faster for VP9 and AV1,
  at lower quality, and slower for H.264.
- **Set the bit rate with `-b:v`.** Without it, one is chosen from the size and
  frame rate. `-crf` and `-preset` do nothing.
- **Support differs between browsers and machines.** HEVC in particular is
  often missing. The command then fails at the start, and the log names what to
  use instead.
- **Input is 8-bit 4:2:0.** FFmpeg converts other pixel formats for you, and
  transparency is lost.
- **Speed and pictures depend on the browser.** The gain is far larger in some
  than in others. Firefox decodes to RGB, so the decoder's frames differ a
  little from the built-in decoder's, and it cannot decode 10-bit video.
- **A browser decoder is stricter than FFmpeg's.** It ends the command on a
  damaged file, and on some cuts that start at a keyframe other than an IDR
  picture. Leave out the `-c:v` before `-i` for those. `transcode()` with
  [`browserCodecs`](/docs/getting-started/usage#browser-codecs) does that by
  itself.
- **The decoder runs in a worker** made from a `blob:` URL. Where a page's
  Content Security Policy forbids that, it decodes on the core's own thread,
  which is slower.
- **Node.js has no WebCodecs,** and the other cores do not have these codecs.

## Multithread core {#multithread-core}

Use it to re-encode longer video on a machine with spare cores and memory. It
must load through a same-origin URL, because it starts workers from that URL.
`toBlobURL()` makes one:

```js
import { toBlobURL } from '@project516/ffmpeg-wasm-util';

const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core-mt@0.23.0/dist/umd';
await ffmpeg.load({
  coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
  wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
});
```

:::caution
With Vite and other bundlers that use the `esm` build, a `blob:` URL does not
work. Copy the `core-mt` files to your own site and pass that URL as `coreURL`.
:::

### Cross-origin isolation {#cross-origin-isolation}

The multithread core needs `SharedArrayBuffer`, memory shared between threads.
Browsers only allow it on a cross-origin isolated page. Your server must send
two headers, called COOP and COEP:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

`credentialless` also works for the second one in some browsers. With these
headers, files from other sites load only if those sites allow it. See
[MDN](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer#security_requirements).

### Try it

```jsx live
// import { FFmpeg } from '@project516/ffmpeg-wasm';
// import { fetchFile, toBlobURL } from '@project516/ffmpeg-wasm-util';
function() {
    const [loaded, setLoaded] = useState(false);
    const ffmpegRef = useRef(new FFmpeg());
    const videoRef = useRef(null);
    const messageRef = useRef(null);

    const load = async () => {
        const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core-mt@0.23.0/dist/umd'
        const ffmpeg = ffmpegRef.current;
        ffmpeg.on('log', ({ message }) => {
            messageRef.current.textContent = message;
            console.log(message);
        });
        await ffmpeg.load({
            coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
            wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
        });
        setLoaded(true);
    }

    const transcode = async () => {
        const ffmpeg = ffmpegRef.current;
        await ffmpeg.writeFile('input.webm', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/Big_Buck_Bunny_180_10s.webm'));
        const code = await ffmpeg.exec(['-i', 'input.webm', 'output.mp4']);
        if (code !== 0) {
            messageRef.current.textContent = `FFmpeg failed with exit code ${code}`;
            return;
        }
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

### Thread pool size {#thread-pool-size}

In a browser, the multithread core starts 32 threads when it loads, which takes
time and memory. If your commands need fewer, pass `pthreadPoolSize`. The other
cores ignore it.

```js
await ffmpeg.load({ coreURL, wasmURL, pthreadPoolSize: 8 });
```

In a browser, a command that needs more threads than the pool has fails instead
of hanging. Node.js starts 4 threads and adds more when a command needs them, so
`pthreadPoolSize` only sets how many start with `load()`. FFmpeg sees at most 4
CPU cores.

Peak threads per command, for a 1 second H.264 input with the default
`-threads`:

| command | threads |
| --- | --- |
| remux | 2 |
| VP9 encode | 14 |
| MPEG-4 encode | 16 |
| scale | 18 |
| x265 encode | 19 |
| x264 and VP9 outputs | 21 |
| x265 and x264 outputs | 26 |
| three x264 outputs | 28 |
| two x265 outputs | 31 |

## Audio-only core {#audio-only-core}

:::note
`@project516/ffmpeg-wasm-core-audio` is available from 0.22.0.
:::

If you only work with audio, `@project516/ffmpeg-wasm-core-audio` downloads far
less. Its wasm file is
{(coreSizes["core-audio"]["ffmpeg-core.wasm"] / 1e6).toFixed(1)} MB before
compression, against {(coreSizes.core["ffmpeg-core.wasm"] / 1e6).toFixed(1)} MB
for `@project516/ffmpeg-wasm-core`. `load()` never picks it by itself. Install
it and pass its files:

```bash
pnpm add @project516/ffmpeg-wasm-core-audio
```

```js
// Vite. With another bundler, use its way to get the URL of a file.
import coreURL from '@project516/ffmpeg-wasm-core-audio?url';
import wasmURL from '@project516/ffmpeg-wasm-core-audio/wasm?url';

await ffmpeg.load({ coreURL, wasmURL });
```

In Node.js, pass the path from
`require.resolve('@project516/ffmpeg-wasm-core-audio')` as `coreURL`.

It has no video encoders. An audio file with cover art has a video stream for
the picture. Add `-vn` to drop the cover. To keep it in mp3, flac, m4a, mp4,
mov or Matroska output, add `-c:v copy` instead, or the command fails. Ogg and
WebM output needs `-vn`. The [`audio` preset](/docs/presets) lists the formats
it reads and writes.
