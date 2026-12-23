# Errors

Find out why a command failed.

A failed FFmpeg command does not throw. Check the exit code, and keep the log so
you can show the reason:

```js
const lines = [];
ffmpeg.on('log', ({ message }) => lines.push(message));

const code = await ffmpeg.exec(['-i', 'input.webm', 'output.mp4']);
if (code !== 0) {
  throw new Error(`FFmpeg exit code ${code}\n${lines.slice(-8).join('\n')}`);
}
```

## Good to know

- **A file system error is often a second error.** If `exec()` failed, there is
  no output, and `readFile()` rejects with `ENOENT: no such file or directory`.
  Read the log of the command before it.
- **Calls can reject with a string, not an `Error`.** Errors from the worker,
  such as file system errors, are strings. Use `String(e)`, not `e.message`.
- **The helpers throw.** `probe()`, `transcode()` and `extractFrames()` reject
  with an `Error` that holds FFmpeg's last log lines.

## Common messages

| message | what to do |
| --- | --- |
| `ffmpeg is not loaded` | Await `load()` first. Also seen after `terminate()` or a crash. |
| `worker encountered an error` | The worker script did not load. Check the network tab, and see [bundlers and hosting](/docs/getting-started/setup). |
| `failed to import ffmpeg-core.js` | `coreURL` is wrong or blocked. With Vite, use the `esm` build. |
| `is not a WebAssembly file` | `wasmURL` returns something else, often an HTML 404 page. |
| `Protocol not found` | The input is a web address. See [web and HLS inputs](/docs/getting-started/recipes#web-and-hls-inputs). |
| `Unknown encoder` | The core was built without it. See [presets](/docs/presets). |
| `No such file or directory` | A file was not written, or its name differs. |

## Recover from a core crash {#recover-from-a-core-crash}

A crash is different from a failed command. If the core traps or aborts (a
WebAssembly `RuntimeError`), the call rejects, every pending call rejects, and
the instance is unloaded. `ffmpeg.loaded` is `false`. The core's memory may be
corrupt, so start a new one. Its file system is empty.

```ts
try {
  await ffmpeg.exec(['-i', 'input.webm', 'output.mp4']);
} catch (e) {
  if (!ffmpeg.loaded) await ffmpeg.load();
}
```
