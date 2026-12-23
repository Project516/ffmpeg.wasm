export const ERROR_UNKNOWN_MESSAGE_TYPE = new Error("unknown message type");
export const ERROR_NOT_LOADED = new Error(
  "ffmpeg is not loaded, call `await ffmpeg.load()` first"
);
export const ERROR_TERMINATED = new Error("called FFmpeg.terminate()");
export const ERROR_CRASHED = new Error(
  "ffmpeg-core crashed, call `await ffmpeg.load()` to start a new one"
);
export const ERROR_IMPORT_FAILURE = new Error(
  "failed to import ffmpeg-core.js"
);
// The core loops `while (pthreadPoolSize--)`, which never ends for a fraction or a negative size.
export const ERROR_POOL_SIZE = new Error(
  "pthreadPoolSize must be an integer of at least 1"
);
export const ERROR_WORKER = new Error(
  "worker encountered an error, this is most likely caused by the worker script failing to load (CORP, network error, 404, etc.)"
);

// The core does not say which URL it fetched. Matches the bad-header error
// of V8 ("magic word"), SpiderMonkey ("magic number") and JSC ("\0asm").
export const wasmLoadError = (wasmURL: string, e: unknown): unknown =>
  /magic (word|number)|\\0asm/i.test(String(e))
    ? new Error(`${wasmURL} is not a WebAssembly file (${String(e)})`, {
        cause: e,
      })
    : e;

// Emscripten's FS throws objects that carry only a WASI errno.
const ERRNO: Record<number, string> = {
  2: "EACCES: permission denied",
  8: "EBADF: bad file descriptor",
  10: "EBUSY: resource busy",
  20: "EEXIST: file exists",
  28: "EINVAL: invalid argument",
  31: "EISDIR: is a directory",
  44: "ENOENT: no such file or directory",
  51: "ENOSPC: no space left",
  54: "ENOTDIR: not a directory",
  55: "ENOTEMPTY: directory not empty",
  63: "EPERM: operation not permitted",
};

/** The text a worker sends back for a failed call. */
export const errorText = (e: unknown): string => {
  const errno = (e as { errno?: unknown } | null)?.errno;
  return typeof errno === "number"
    ? `ErrnoError: ${ERRNO[errno] ?? `errno ${errno}`}`
    : String(e);
};
