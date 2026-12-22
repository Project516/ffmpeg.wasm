# Core presets

A preset decides which FFmpeg components and external libraries a core build
includes. The published `core`, `core-mt` and `core-jspi` packages are built
with `full`, and [`core-audio`](/docs/getting-started/installation#audio-only-core)
with `audio`. The other presets are for people who build their own core and
want a smaller download.

| preset | contents |
| --- | --- |
| `full` | Everything: x264, x265, libvpx, lame, theora, vorbis, opus, webp, freetype, fribidi, libass, zimg and dav1d, with all of FFmpeg's decoders, encoders, muxers, demuxers and filters. |
| `web` | The codecs and containers web video and audio use. Decoders for h264, hevc, vp8, vp9, av1 (libdav1d), mpeg4, mjpeg, png, gif, webp, aac, mp3, opus, vorbis, flac, alac and PCM. Encoders for h264 (x264), vp8 and vp9 (libvpx), aac, opus, mp3, vorbis, flac, png, mjpeg, gif and webp. mp4, mov, webm, matroska, ogg, mp3, flac, wav, gif and image demuxers and muxers, and the common filters (scale, crop, pad, transpose, fps, overlay, concat, volume, amix, atempo, and others). No x265, theora, subtitle rendering or `lavfi` sources. |
| `decode` | Every FFmpeg-native decoder, plus AV1 through libdav1d, and every demuxer, parser, protocol and filter that `full` has, so any input plays. The libvpx and libopus decoders are gone, and the native vp8, vp9 and opus decoders cover those formats. Only the png, mjpeg, rawvideo and PCM encoders, and the null, image2, wav, rawvideo, framecrc, framemd5, md5, crc and hash muxers. No encoder libraries. It is linked at `-O2`, because `wasm-opt -O3` crashes on it. |
| `audio` | Audio only, published as `core-audio`. Decoders for aac, mp3, opus, vorbis, flac, alac, WMA, APE, WavPack, TTA, MLP, TrueHD, AC-3, E-AC-3 and PCM, and encoders for aac, mp3, opus, vorbis, flac and PCM. Reads and writes mp4, mov, matroska, webm, ogg, opus, mp3, flac, wav, adts and raw 16-bit PCM (`-f s16le`). Also reads aiff, asf (`.wma`), ape, wv, tta, mlp, thd and MPEG-TS. Has the `concat` demuxer, and the common audio filters (resample, format, volume, amix, atempo, and others). Includes the mjpeg and png decoders and zlib so attached cover art still works. A file with cover art carries a video stream. For mp4, m4a, mov, matroska, mp3 and flac output, add `-c:v copy` to keep the cover or `-vn` to drop it, or the output fails for lack of a video encoder. ogg and webm cannot hold a cover, so use `-vn`. wav, opus and adts output leave it out on their own. `-an -c:v copy cover.jpg` saves a JPEG cover, and `cover.png` a PNG one. No video codecs beyond what cover art needs, and no encoder libraries besides lame, vorbis and opus. |
| `audio-mux` | `audio` without the encoders, encoder libraries, filters and the formats `audio` only reads: aac, mp3, opus, vorbis, flac, alac and PCM decoders for streamcopy and cover art, mp4, mov, matroska, webm, ogg, opus, mp3, flac, wav and adts containers, the `concat` demuxer, and the parsers and bitstream filters streamcopy needs. For remuxing with `-c copy` and tagging audio only. A cover art stream is copied by `-c copy`; use `-vn` to drop it, which ogg and webm output need. `-an -c:v copy cover.jpg` saves a JPEG cover, and `cover.png` a PNG one. |

The preset files are `build/presets/<name>.env`. Each sets `FFMPEG_FLAGS`
(configure flags), `FFMPEG_LIBS` (libraries to link) and, optionally,
`FFMPEG_LINK_FLAGS` (extra emcc link flags). A preset is a plain list, so
copy one to start your own; see
[Build your own core](/docs/contribution/core).

## Size

`web` is less than half the size of `full`, and `decode` about two thirds.
`audio` is much smaller than `web`, and `audio-mux` smaller still.
The multithread core is smaller than the single-thread core with the
same preset. Each `build-preset` job in the CI workflow prints the exact sizes
in its job summary, so a change that moves them shows up in a pull request.

## Build one

```bash
make prd PRESET=web          # single-thread
make prd-mt PRESET=web       # multi-thread
```

`PRESET` defaults to `full`. The library stages in the `Dockerfile` (x264,
x265 and the rest) build for every preset, and the preset only changes what
FFmpeg enables and what the core links, so the first build of a small preset
is as slow as a full one. Later builds reuse the cached library layers.

CI builds the smaller presets for the single-thread and multithread cores, checks that each core has the
codecs its preset lists and none that it leaves out, and runs a short decode
and encode, plus an AV1 decode for the video presets.

A smaller core fails on a command that needs a component it left out, for
example `Unknown encoder 'libx265'` or `Unrecognized option` for a missing
filter. Check the preset's file before filing a bug.
