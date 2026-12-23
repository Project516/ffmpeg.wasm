# FAQ

Short answers, with links to the full ones.

### Why does readFile() fail after exec()?

FFmpeg probably failed. `exec()` resolves with a nonzero exit code instead of
throwing, so there is no output file. See [errors](/docs/getting-started/errors).

### Why are my subtitles missing?

The core has no fonts. See
[subtitles and text](/docs/getting-started/subtitles-and-text).

### Can it open an http or HLS address?

No. Download the files and write them first. See
[web and HLS inputs](/docs/getting-started/recipes#web-and-hls-inputs).

### Does ffmpeg.wasm support Node.js?

Yes. See [Node.js](/docs/getting-started/nodejs). From 0.12.0 until this fork
added it back, there was no Node.js support. Upgrade if you are on such a release.

### Why is it slower than native FFmpeg?

Native FFmpeg uses hand-written assembly for each processor, which cannot run as
WebAssembly. See [make it faster](/docs/performance#make-it-faster).

### Is RTSP supported?

No. Browsers give WebAssembly no raw network sockets, so RTSP and RTMP cannot
work. Fetch the input in JavaScript, or use WebRTC or MediaRecorder for live
streams.

### Can it decode AV1?

Yes, from 0.17.0, through libdav1d, which the `full`, `web` and `decode`
[presets](/docs/presets) include. There is no AV1 encoder.

### What is the maximum size of an input file?

FFmpeg's memory is capped at 4 GB, and low-memory devices fail well before that.
See [big files](/docs/getting-started/big-files).

### Why are all log messages of type `stderr`?

FFmpeg writes its log to stderr, like the native program. See
[progress and cancelling](/docs/getting-started/progress-and-cancelling#progress).

### Why do raw frames differ slightly from native FFmpeg?

Native FFmpeg uses assembly code for scaling and color conversion that rounds a
little differently, so pixel values can be off by one. For output closer to
native, add `-sws_flags accurate_rnd+bitexact`.

### How do I decode a WebM video with transparency?

Put `-c:v libvpx-vp9` before the input. See
[transparent video](/docs/getting-started/recipes#transparent-video).

### What is the license of ffmpeg.wasm?

The whole project is AGPL-3.0-or-later, including
[`@project516/ffmpeg-wasm`](https://github.com/Project516/ffmpeg.wasm/tree/master/packages/ffmpeg),
the wrapper, and the
[core packages](https://github.com/Project516/ffmpeg.wasm/tree/master/packages/core).
The cores also contain FFmpeg built with `--enable-gpl` and GPL libraries (x264
and x265). The
[NOTICE](https://github.com/Project516/ffmpeg.wasm/blob/master/NOTICE) file
lists every bundled library and its license.

### How can I build my own core?

See [Build your own core](/docs/contribution/core).
