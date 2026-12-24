# Performance

ffmpeg.wasm is slower than native FFmpeg, even with the multithread core.
Encoding is several times slower. Decoding and remuxing (changing the container
without encoding) are closer. Start with the change that saves the most:

```js
// Change only the container. Nothing is encoded again.
const mkv = await transcode(ffmpeg, file, { format: 'mkv', copyStreams: true });
```

## Make it faster {#make-it-faster}

- **Do not encode when only the container changes.** Use `-c copy`, or
  [`copyStreams: true`](/docs/getting-started/usage#copy-instead-of-encoding).
  Two seconds of 720p video took 54 ms to copy in one test. Encoding it takes
  seconds.
- **Use the browser's video codecs.** The JSPI core can encode and decode with
  [WebCodecs](/docs/getting-started/cores#webcodecs), at lower quality for the
  same size. In `transcode()`, set
  [`browserCodecs: true`](/docs/getting-started/usage#browser-codecs).
- **Encode parts at the same time.** `transcode()` can
  [split a video over several instances](/docs/getting-started/usage#encode-in-parts),
  on any page.
- **Pick a faster encoder setting:** `-preset ultrafast` for x264, or
  `-deadline realtime -cpu-used 8` for VP9. In one test, that made VP9 encoding
  about 10 times faster at nearly the same quality, with files 30 to 65 percent
  larger. `-deadline realtime` alone was 5 to 6 times faster.
- **For thumbnails, decode only keyframes** with `keyframesOnly: true`. Thirty
  images from a 5 minute video took 0.4 seconds instead of 28.
- **Re-encoding a long video? Try the multithread core.** It runs FFmpeg's
  steps and encoders in parallel, at the cost of more memory and CPU. It is
  slower on short jobs. See [choose a core](/docs/getting-started/cores).
- **For big inputs that you only read in part,** [mount the file](/docs/getting-started/big-files).
- **Load less.** Use the
  [audio-only core](/docs/getting-started/cores#audio-only-core), or build a
  smaller core with a [preset](/docs/presets).

## Measurements

The CI benchmark times a few fixed conversions in Node.js on a GitHub Actions
runner, so browser results differ. The numbers are on
[FATE and benchmark results](./results.md), and
[FATE and benchmarks](./fate-and-benchmarks.md) explains how they are measured.

The `vp8-720p-to-mp4` case is the closest to real work: `ffmpeg -i input.webm
output.mp4` on 10 seconds of 720p VP8. The other cases use a 1 second clip, so
startup is a large part of their time.
