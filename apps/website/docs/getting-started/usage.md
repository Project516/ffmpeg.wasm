import coreSizes from "@site/src/data/core-sizes.json";

# Convert a file

Change a video or audio file to another format, in the browser. You give
ffmpeg.wasm a file, run an FFmpeg command, and read the result back.

```js
import { FFmpeg } from '@project516/ffmpeg-wasm';
import { fetchFile } from '@project516/ffmpeg-wasm-util';

const ffmpeg = new FFmpeg();
ffmpeg.on('log', ({ message }) => console.log(message));
await ffmpeg.load();

// The File a user picked, for example.
const [file] = document.querySelector('input[type=file]').files;
await ffmpeg.writeFile('input.webm', await fetchFile(file));
const code = await ffmpeg.exec(['-i', 'input.webm', 'output.mp4']);
if (code !== 0) throw new Error(`FFmpeg failed with exit code ${code}`);
const data = await ffmpeg.readFile('output.mp4');
const url = URL.createObjectURL(new Blob([data], { type: 'video/mp4' }));
```

## Good to know

- **`exec()` does not throw when FFmpeg fails.** It resolves with a nonzero
  exit code. If you skip the check, the next `readFile()` fails with a file
  system error that hides the real cause. The cause is in the log. See
  [errors](/docs/getting-started/errors).
- **ffmpeg.wasm has its own file system, in memory.** FFmpeg cannot see your
  disk. Write inputs with `writeFile()` and read outputs with `readFile()`.
- **`writeFile()` empties your `Uint8Array`.** It hands the bytes to the
  worker without a copy. Pass `{ transfer: false }` to keep them:
  `writeFile(path, data, { transfer: false })`.
- **It is a big download.** The single-thread core is about
  {Math.round(coreSizes.core["ffmpeg-core.wasm"] / 1e6)} MB and the multithread core about
  {Math.round(coreSizes["core-mt"]["ffmpeg-core.wasm"] / 1e6)} MB, before the CDN compresses them.
- **One instance runs one command at a time.** Later calls wait. To work on two
  files at once, create two `FFmpeg` instances and load both. Each one has its
  own worker, files and memory.
- Calling `load()` again keeps the loaded core and resolves `false`. Call
  `terminate()` first to load a different core.

## Transcode webm to mp4 video {#transcode-webm-to-mp4-video}

Try it here. Press the button to download the core, then convert a short clip.

```jsx live
// import { FFmpeg } from '@project516/ffmpeg-wasm';
// import { fetchFile } from '@project516/ffmpeg-wasm-util';
function() {
    const [loaded, setLoaded] = useState(false);
    const ffmpegRef = useRef(new FFmpeg());
    const videoRef = useRef(null);
    const messageRef = useRef(null);

    const load = async () => {
        const baseURL = 'https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core@0.23.0/dist/umd'
        const ffmpeg = ffmpegRef.current;
        ffmpeg.on('log', ({ message }) => console.log(message));
        ffmpeg.on('progress', ({ progress }) => {
            messageRef.current.textContent = `${Math.round(progress * 100)} %`;
        });
        await ffmpeg.load({
            coreURL: `${baseURL}/ffmpeg-core.js`,
            wasmURL: `${baseURL}/ffmpeg-core.wasm`,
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
                <p>Open Developer Tools (Ctrl+Shift+I) to view logs</p>
            </>
        )
        : (
            <button onClick={load}>Load ffmpeg-core</button>
        )
    );
}
```

## Helpers: probe, transcode and extract frames {#helpers-probe-transcode-and-extract-frames}

Three helpers cover common jobs without FFmpeg arguments or file system calls.
Each takes a loaded `FFmpeg` and a `File`, `Blob`, `URL` or `Uint8Array`.

```js
import { FFmpeg, probe, transcode, extractFrames } from '@project516/ffmpeg-wasm';

const ffmpeg = new FFmpeg();
await ffmpeg.load();

// Read the duration and size. This is ffprobe's -show_format -show_streams JSON.
const info = await probe(ffmpeg, file);
const video = info.streams.find((s) => s.codec_type === 'video');
console.log(info.format.duration, video?.width, video?.height);

// The converted file's bytes. `format` is the output file extension.
const webm = await transcode(ffmpeg, file, {
  format: 'webm',
  videoCodec: 'libvpx-vp9',
  width: 640, // height follows the aspect ratio
  onProgress: ({ progress }) => console.log(progress),
});

// Only the container changes, so nothing is encoded again.
const mkv = await transcode(ffmpeg, file, { format: 'mkv', copyStreams: true });

// Images, in order.
const frames = await extractFrames(ffmpeg, file, { fps: 1, width: 320 });
const url = URL.createObjectURL(new Blob([frames[0]], { type: 'image/png' }));
```

What to know:

- A helper throws an `Error` with FFmpeg's last log lines when the command
  fails. You do not check an exit code.
- A helper removes the files it created, also when FFmpeg fails.
- Put other FFmpeg options in `args` for `transcode()`. Every helper accepts
  `timeout` and `signal`, like `exec()`. For `probe()` they stop the command from
  0.22.0.
- `transcode()` writes 8-bit 4:2:0 H.264 from 0.23.0, because many players take
  nothing else. HDR video loses some precision. Set `-pix_fmt` in `args` to
  choose another format.
- A `Uint8Array` input is copied, so yours stays intact.
- A `file:` URL input needs a current Node.js.

### Copy instead of encoding

A video file is a container (`mp4`, `mkv`) that holds encoded streams (H.264
video, AAC audio). `copyStreams: true` moves the streams to the new container
without encoding them again. It takes a small fraction of the time and loses no
quality.

It covers the video and audio streams FFmpeg selects, one of each unless `args`
has `-map` options. FFmpeg decides whether to keep a subtitle stream. Streams
that another option changes are encoded. `transcode()` also encodes when the
container cannot hold the streams, such as H.264 in WebM. With `start`, the cut
moves back to the keyframe before it. A keyframe is a frame stored as a full
picture.

### Use the browser's codecs {#browser-codecs}

`browserCodecs: true` encodes and decodes the video with the codecs built into
the browser, which is many times faster (available from 0.23.0):

```js
const mp4 = await transcode(ffmpeg, file, {
  format: 'mp4',
  browserCodecs: true,
  videoBitrate: '4M',
});
```

- **Quality is lower for the same size,** so set `videoBitrate`. `-crf` and
  `-preset` in `args` only apply when the core's own encoder is used.
- It works for `mp4`, `m4v`, `mov`, `mkv` and `webm` output, or with
  `videoCodec` set to an H.264, HEVC, VP9 or AV1 encoder. The output is 8-bit,
  without transparency.
- **It falls back to the codecs in the core** when the browser lacks one, and on
  every core other than the JSPI core. `onProgress` can then start again from
  the beginning.

[Browser codecs](/docs/getting-started/cores#webcodecs) has the details.

### Encode parts at the same time {#encode-in-parts}

Pass `transcode()` several loaded instances, and each encodes a part of the
video at the same time (available from 0.23.0). It works on an ordinary page,
without the headers the multithread core needs.

```js
const pool = await Promise.all(
  Array.from({ length: 4 }, async () => {
    const ffmpeg = new FFmpeg();
    await ffmpeg.load();
    return ffmpeg;
  })
);
const mp4 = await transcode(pool, file, { format: 'mp4', height: 720 });
```

- **Use as many instances as the device has real CPU cores,** or fewer. Each one
  needs its own memory.
- **On a phone, start with two.** In one test on an iPhone, a 10 second 1080p
  video took 16.3 seconds with one instance, 11.1 with two and 9.8 with four.
  The page stopped while running six.
- The video is cut at keyframes. A video with few of them, or one shorter than
  about 4 seconds, is converted by the first instance alone.
- So is one with `fps`, `start`, `duration` or `copyStreams` for the video, and
  with `args` other than common encoder options such as `-crf` and `-preset`.
- It is for H.264, HEVC, VP9 and AV1 output in `mp4`, `m4v`, `mov`, `mkv` or
  `webm`. With `browserCodecs: true`, the browser's codecs are tried first, on
  the first instance.
- With `videoBitrate`, each part gets that bit rate, however complex it is.

### Extract frames

`extractFrames()` writes `png`, `jpg` or `webp` images. `webp` needs a core
built with libwebp, which the default core has. The images are held in memory,
so limit long videos.

For a thumbnail strip, decode only the keyframes. It is much faster:

```js
const thumbnails = await extractFrames(ffmpeg, file, {
  keyframesOnly: true,
  width: 160,
});
```

- How far apart the images are depends on how the video was encoded, often
  several seconds.
- With `fps`, the images are evenly spaced. A keyframe repeats when keyframes
  are further apart than `1 / fps`, and the list ends near the last keyframe.
- With `start`, the first image is the first keyframe at or after it. The list
  is empty when there is none.

## More tasks

- <span id="transcode-webm-to-mp4-video-multi-thread"></span>[Use the multithread core](/docs/getting-started/cores#multithread-core)
- <span id="thread-pool-size"></span>[Set its thread pool size](/docs/getting-started/cores#thread-pool-size)
- <span id="transcode-video-with-timeout"></span>[Stop a command after a time limit](/docs/getting-started/progress-and-cancelling#timeout)
- <span id="transcode-video-with-progress-experimental"></span>[Show progress](/docs/getting-started/progress-and-cancelling#progress)
- <span id="abort-exec-with-signal"></span>[Cancel a command](/docs/getting-started/progress-and-cancelling#abort)
- <span id="recover-from-a-core-crash"></span>[Recover from a crash](/docs/getting-started/errors#recover-from-a-core-crash)
- <span id="use-workerfs"></span>[Open a big file without copying it](/docs/getting-started/big-files#use-workerfs)
- <span id="read-and-write-files-in-chunks"></span>[Read and write files in chunks](/docs/getting-started/big-files#read-and-write-files-in-chunks)
- <span id="display-text-on-the-video"></span>[Draw text on the video](/docs/getting-started/subtitles-and-text#draw-text)
- <span id="split-video-into-segments-of-equal-duration"></span>[Split a video into equal parts](/docs/getting-started/recipes#split-into-segments)
- <span id="interlace-2-videos"></span>[Interlace two videos](/docs/getting-started/recipes#interlace-two-videos)
- <span id="jspi-core"></span>[Use the JSPI core](/docs/getting-started/cores#jspi-core)
- <span id="jspi-core-known-issues"></span>[Known issues of the JSPI core](/docs/getting-started/cores#jspi-core-known-issues)
- <span id="nodejs"></span>[Run it in Node.js](/docs/getting-started/nodejs)
- <span id="multithread-core"></span>[Use the multithread core in Node.js](/docs/getting-started/nodejs#multithread-core)
- <span id="known-gaps"></span>[What Node.js cannot do](/docs/getting-started/nodejs#known-gaps)
