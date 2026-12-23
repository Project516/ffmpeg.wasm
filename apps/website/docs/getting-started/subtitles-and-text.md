# Subtitles and text

Burn subtitles or a caption into the picture, or add a subtitle track that the
player can turn on and off.

**The core has no fonts.** To draw any text, you must give it a font file.

```js
import { fetchFile } from '@project516/ffmpeg-wasm-util';

await ffmpeg.createDir('/fonts');
await ffmpeg.writeFile('/fonts/arial.ttf', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/arial.ttf'));
await ffmpeg.writeFile('subs.srt', '1\n00:00:00,000 --> 00:00:05,000\nHello world\n');

const code = await ffmpeg.exec([
  '-i', 'input.mp4',
  '-vf', "subtitles=subs.srt:fontsdir=/fonts:force_style='Fontname=Arial'",
  'output.mp4',
]);
if (code !== 0) throw new Error(`FFmpeg failed with exit code ${code}`);
```

## Good to know

- **A missing font is not an error.** `subtitles=subs.srt` alone returns `0`
  and draws nothing.
- **Give all three parts:** the font file in the core's file system,
  `fontsdir=` pointing at its folder, and `Fontname=` with the font's exact
  family name. The family name is stored inside the font. It is often not the
  file name.
- **`can't find selected font provider` in the log is harmless.** It means
  there are no system fonts, which is expected.
- **The font needs the characters you use.** Chinese, Japanese and Korean text
  needs a font that has them, such as a Noto Sans CJK font with
  `Fontname=Noto Sans CJK JP`. Otherwise you see empty boxes or nothing, and the
  log says `Glyph ... not found`.

## Draw text {#draw-text}

`drawtext` draws one line of text. It needs `fontfile=` with the path of a font
you wrote:

```js
await ffmpeg.writeFile('arial.ttf', await fetchFile('https://raw.githubusercontent.com/ffmpegwasm/testdata/master/arial.ttf'));

const code = await ffmpeg.exec([
  '-i', 'input.mp4',
  '-vf', "drawtext=fontfile=/arial.ttf:text='ffmpeg.wasm':x=10:y=10:fontsize=24:fontcolor=white",
  'output.mp4',
]);
```

:::note
`drawtext` is new in the next release. The 0.21.0 core does not have it.
:::

## Add a subtitle track instead

A subtitle track is stored next to the video. The player draws it, so you need
no font, and the video is not encoded again. Not every player shows it.

```js
// MP4 output needs the mov_text subtitle format.
await ffmpeg.exec(['-i', 'input.mp4', '-i', 'subs.srt', '-c', 'copy', '-c:s', 'mov_text', 'output.mp4']);

// MKV keeps the SRT as it is.
await ffmpeg.exec(['-i', 'input.mp4', '-i', 'subs.srt', '-c', 'copy', 'output.mkv']);

// Take the first subtitle track out of a file.
await ffmpeg.exec(['-i', 'output.mkv', '-map', '0:s:0', 'out.srt']);
```

The subtitle and text filters are in the `full` preset, which the published
video cores use. The `web` preset and the audio-only core do not draw text. See
[presets](/docs/presets).
