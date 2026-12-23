# Big files

Use this page when a file is too large to copy into memory, or arrives in
pieces.

Mount a `File` with `WORKERFS`. FFmpeg then reads the parts it needs, without a
copy:

```ts
import { FFFSType } from '@project516/ffmpeg-wasm';

await ffmpeg.createDir('/input');
await ffmpeg.mount(FFFSType.WORKERFS, { files: [file] }, '/input');
const code = await ffmpeg.exec(['-i', `/input/${file.name}`, 'output.mp4']);
await ffmpeg.unmount('/input');
if (code !== 0) throw new Error(`FFmpeg failed with exit code ${code}`);
```

## Good to know

- **There is a size limit.** FFmpeg's memory is capped at 4 GB in every core.
  The single-thread core starts at 48 MB and grows. The multithread core starts
  at 1 GB. A file copied in with `writeFile()` also needs room in the browser's
  memory, so large files fail well before 4 GB on low-memory devices.
- **`WORKERFS` only helps with the input.** The output is held in memory unless
  you [stream it](#stream-the-output).
- **Mounting is not always faster.** Mount when the command reads part of the
  file, such as a probe or a short clip. When it reads the whole file,
  `writeFile()` is faster, and mounting saves memory.
- **`WORKERFS` is for browsers.** It reads `File` and `Blob` objects. For a web
  address, see [read part of a remote file](#read-a-remote-file).

## Use WORKERFS {#use-workerfs}

The mount is read-only, so write outputs outside it. For a `Blob` that is not a
`File`, give it a name:

```ts
await ffmpeg.mount(FFFSType.WORKERFS, { blobs: [{ name: 'input.mp4', data: blob }] }, '/input');
```

In the browser, `probe()`, and `extractFrames()` with `count` or `duration`,
mount a `File` or `Blob` for you. Other helper calls copy the whole input into
memory first, because they usually read all of it. Under Node.js, and with a
core built without `WORKERFS`, every helper copies.

## Read and write files in chunks {#read-and-write-files-in-chunks}

Write a large file as it arrives, so your page never holds it in one array:

```ts
const response = await fetch('video.mp4');
if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);

const fd = await ffmpeg.open('input.mp4', 'w');
const reader = response.body.getReader();
for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  await ffmpeg.write(fd, value);
}
await ffmpeg.close(fd);
```

This does not stream into FFmpeg. The file is still stored in memory, and
`exec()` reads it after it is complete.

- `open(path, flags)` takes Node.js-style flags (`"r"`, `"r+"`, `"w"`, `"w+"`,
  `"a"`, `"a+"`) and resolves to a file descriptor, a number that stands for the
  open file.
- `read(fd, length, position?)` resolves to up to `length` bytes, and to an
  empty array at the end of the file. Without `position` it continues from the
  last read or write. With `position` the file offset does not move.
- `write(fd, data, position?)` resolves to the number of bytes written. The
  offset moves as for `read()`. On a file opened with `"a"` or `"a+"`, every
  write first moves to the end, so a write without `position` appends. Like
  `writeFile()`, it empties `data` unless you pass `{ transfer: false }` as the
  last argument.
- `close(fd)` releases the descriptor. Using it afterwards rejects.

## Stream the output {#stream-the-output}

`createOutputStream()` is available from 0.22.0.

Read a file while FFmpeg is still writing it, for example to save it to disk or
upload it. Memory use stays low as long as you read as fast as FFmpeg writes.

```js
const stream = await ffmpeg.createOutputStream('/out.mp4');
const saveAll = async () => {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    await save(value); // a Uint8Array
  }
};

// Run both at once. If either fails, this throws.
const [code] = await Promise.all([
  ffmpeg.exec(['-i', 'input.webm', '-movflags', 'frag_keyframe+empty_moov', '/out.mp4']),
  saveAll(),
]);
if (code !== 0) throw new Error(`FFmpeg failed with exit code ${code}`);
```

- Call it before `exec()`, and do not wait for `exec()` before you read.
- It covers the next command only, and the path must not exist yet.
- FFmpeg cannot go back and change what it already wrote. MP4 and MOV need the
  `-movflags` above. WebM, MKV, MP3 and MPEG-TS work as they are. WAV does not
  stream well, because its header holds the length.
- FFmpeg does not wait for a slow reader. Unread chunks pile up in memory.
- The stream can end normally after a failed command, so check the exit code.

## Read part of a remote file {#read-a-remote-file}

`linkURL()` is available from 0.22.0.

Take a frame or a short clip from a long video on a server, without downloading
all of it:

```js
await ffmpeg.linkURL('/in.mp4', 'https://example.com/video.mp4');
const code = await ffmpeg.exec(['-ss', '60', '-i', '/in.mp4', '-frames:v', '1', 'frame.jpg']);
if (code !== 0) throw new Error(`FFmpeg failed with exit code ${code}`);
await ffmpeg.deleteFile('/in.mp4');
```

- It works in browsers only.
- The server must support `Range` requests. A server on another origin must also
  allow yours with CORS and send
  `Access-Control-Expose-Headers: Content-Range`. `linkURL()` rejects when
  something is missing.
- When the command reads the whole file, download it first. That is faster.
- If a request fails while a command runs, FFmpeg can treat it as the end of the
  file and still return `0`. Add `-xerror` to make it fail.
