# Recipes

Commands for common jobs. Each one expects a loaded `ffmpeg` with the input
already written. `exec()` returns an exit code, so
[check it](/docs/getting-started/errors).

```js
const code = await ffmpeg.exec(['-i', 'input.mp4', '-vn', 'audio.mp3']); // audio only
if (code !== 0) throw new Error(`FFmpeg failed with exit code ${code}`);
```

## Join files {#join-files}

Write a text file that lists the inputs in order, then use the concat demuxer:

```js
await ffmpeg.writeFile('list.txt', "file 'part1.mp4'\nfile 'part2.mp4'\n");
const code = await ffmpeg.exec(['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', 'joined.mp4']);
```

`-c copy` is fast, but the files must use the same codecs, size and frame rate.
If they differ, encode them with the concat filter. Each input here needs one
video and one audio stream, and the videos need the same size:

```js
await ffmpeg.exec([
  '-i', 'part1.mp4', '-i', 'part2.mp4',
  '-filter_complex', '[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[v][a]',
  '-map', '[v]', '-map', '[a]',
  'joined.mp4',
]);
```

## Split into segments {#split-into-segments}

This makes `output_0.mp4`, `output_1.mp4` and so on, each about 3 seconds:

```js
const code = await ffmpeg.exec([
  '-i', 'input.webm',
  '-f', 'segment',
  '-segment_time', '3',
  '-force_key_frames', 'expr:gte(t,n_forced*3)',
  '-reset_timestamps', '1',
  '-map', '0',
  'output_%d.mp4',
]);
```

A cut can only happen at a keyframe, so `-force_key_frames` adds one every 3
seconds. Use `listDir('.')` to find the files.

## Web and HLS inputs {#web-and-hls-inputs}

**The core has no network protocols.** `-i https://...` fails with
`Protocol not found`, and so do HLS streams by address. Download in JavaScript,
then write the files.

For HLS, a playlist (`.m3u8`) lists small video files called segments. Fetch the
playlist and every segment:

```js
import { fetchFile } from '@project516/ffmpeg-wasm-util';

const playlistURL = 'https://example.com/video/index.m3u8';
const text = new TextDecoder().decode(await fetchFile(playlistURL));

const lines = text.split(/\r?\n/);
let count = 0;
for (let i = 0; i < lines.length; i++) {
  if (lines[i] === '' || lines[i].startsWith('#')) continue;
  const name = `segment${count++}.ts`;
  await ffmpeg.writeFile(name, await fetchFile(new URL(lines[i], playlistURL)));
  lines[i] = name;
}
await ffmpeg.writeFile('local.m3u8', lines.join('\n'));
const code = await ffmpeg.exec(['-i', 'local.m3u8', '-c', 'copy', 'output.mp4']);
```

This handles a simple playlist of `.ts` segments. A master playlist points to
other playlists, so pick one of those first. Lines such as `#EXT-X-KEY` and
`#EXT-X-MAP` name more files, which this code does not fetch. The server must
allow your page to fetch it (CORS).

RTSP, RTMP and other live protocols cannot work, because browsers give
WebAssembly no raw network sockets. For live streams, use WebRTC or
MediaRecorder.

## Transparent video {#transparent-video}

To write a WebM with transparency, ask VP9 for a pixel format with alpha:

```js
await ffmpeg.exec(['-i', 'input.mov', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', 'output.webm']);
```

To read one, name the decoder **before** the input. FFmpeg's built-in VP8 and
VP9 decoders drop the transparency:

```js
await ffmpeg.exec(['-c:v', 'libvpx-vp9', '-i', 'input.webm', 'frame_%d.png']);
```

For a VP8 file, use `libvpx`. The published video cores include both.

Safari does not show the transparency of a WebM. For Safari, write HEVC instead
(available from 0.22.0):

```js
await ffmpeg.exec([
  '-i', 'input.mov', '-c:v', 'libx265', '-pix_fmt', 'yuva420p', '-tag:v', 'hvc1', 'output.mp4',
]);
```

FFmpeg reads the transparency of an HEVC file without an extra option.

## Interlace two videos {#interlace-two-videos}

This mixes two videos of the same size, line by line:

```js
const code = await ffmpeg.exec([
  '-i', 'input.webm',
  '-i', 'reversed.webm',
  '-filter_complex', "[0:v][1:v]blend=all_expr='A*(if(eq(0,N/2),1,T))+B*(if(eq(0,N/2),T,1))'",
  'output.mp4',
]);
```
