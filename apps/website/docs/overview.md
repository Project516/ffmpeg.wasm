import MuiThemeProvider from "@site/src/components/common/MuiThemeProvider";
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Paper from '@mui/material/Paper';
import EmscriptenVersion from "@site/src/components/EmscriptenVersion";

# Overview

ffmpeg.wasm converts, edits and reads video and audio in the browser or in
Node.js. It is [FFmpeg](https://www.ffmpeg.org/) compiled to WebAssembly, with a
small JavaScript library around it.

```js
import { FFmpeg, transcode } from '@project516/ffmpeg-wasm';

const ffmpeg = new FFmpeg();
await ffmpeg.load();
const mp4 = await transcode(ffmpeg, file, { format: 'mp4' });
```

Start with [installation](/docs/getting-started/installation).

## Why use it

- **Files stay on the user's device.** Nothing is uploaded.
- **No media server.** The browser does the work.
- **Speed.** The cores use WebAssembly SIMD. It is still slower than native
  FFmpeg. See [performance](/docs/performance).
- **Helpers** to probe, transcode and extract frames without FFmpeg arguments.
- **A choice of [cores](/docs/getting-started/cores)**, including a small
  audio-only one, and [presets](/docs/presets) to build your own.

## How it works

![architecture](/img/ffmpegwasm-arch.png)

The **core** is FFmpeg and its libraries, compiled with
[Emscripten](https://emscripten.org/) into `ffmpeg-core.js` and
`ffmpeg-core.wasm`. It runs in a **web worker**, a background thread, so your
page stays responsive. That is why every call is asynchronous: use `await`.

FFmpeg cannot see your disk. You write input files into the core's own file
system, run a command, and read the result back.

## Packages

| Name | What it is |
| ---- | ----- |
| @project516/ffmpeg-wasm | the `FFmpeg` class and the helpers |
| @project516/ffmpeg-wasm-util | functions to fetch files and load the core |
| @project516/ffmpeg-wasm-types | TypeScript types |
| @project516/ffmpeg-wasm-core | single-thread core |
| @project516/ffmpeg-wasm-core-mt | multithread core |
| @project516/ffmpeg-wasm-core-jspi | faster single-thread core, the default where supported |
| @project516/ffmpeg-wasm-core-audio | small single-thread core for audio only |

Coming from the old 0.11.x API? See [migration](/docs/migration), or the
[0.11.x documentation](https://ffmpegwasm-0-11-x.netlify.app) and
[branch](https://github.com/ffmpegwasm/ffmpeg.wasm/tree/0.11.x).

## Libraries

The cores are built with these tools and libraries.

<MuiThemeProvider>
    <TableContainer>
      <Table sx={{ minWidth: 650 }} aria-label="simple table">
        <TableHead>
          <TableRow>
            <TableCell align="center">Name</TableCell>
            <TableCell align="center">Version</TableCell>
            <TableCell align="center">Note</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {[
            {name: "Emscripten", version: <EmscriptenVersion />, note: "Compiles C and C++ to WebAssembly."},
            {name: "FFmpeg", version: "n9.1 (multithread core), n9.1 (single-thread core)", note: "Decodes, encodes, converts and filters audio and video."},
            {name: "x264", version: "4-cores (branch)", note: "H.264 video encoder."},
            {name: "x265", version: "4.2", note: "H.265 (HEVC) video encoder."},
            {name: "libvpx", version: "v1.17.0", note: "VP8 and VP9 video."},
            {name: "lame", version: "master (branch)", note: "MP3 encoder."},
            {name: "ogg", version: "v1.3.6", note: "Ogg container."},
            {name: "theora", version: "v1.2.0", note: "Theora video."},
            {name: "opus", version: "v1.6.1", note: "Opus audio."},
            {name: "vorbis", version: "v1.3.7", note: "Vorbis audio."},
            {name: "zlib", version: "v1.3.2", note: "Compression."},
            {name: "libwebp", version: "v1.6.0", note: "WebP images."},
            {name: "freetype2", version: "VER-2-14-3 (2.14.3)", note: "Draws fonts."},
            {name: "fribidi", version: "v1.0.17", note: "Right-to-left text."},
            {name: "harfbuzz", version: "8.5.0", note: "Text shaping for complex scripts."},
            {name: "libass", version: "0.17.5", note: "Draws subtitles."},
            {name: "zimg", version: "release-3.0.6 (3.0.6)", note: "Scaling and color conversion."},
            {name: "dav1d", version: "1.5.4", note: "AV1 video decoder."}
           ].map((row) => (
            <TableRow
              key={row.name}
            >
              <TableCell component="th" scope="row">
                {row.name}
              </TableCell>
              <TableCell align="left">{row.version}</TableCell>
              <TableCell align="left">{row.note}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
</MuiThemeProvider>
