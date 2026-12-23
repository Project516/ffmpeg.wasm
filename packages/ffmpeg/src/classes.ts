import { FFMessageType } from "./const.js";
import {
  CallbackData,
  Callbacks,
  FSNode,
  FFMessageEventCallback,
  FFMessageLoadConfig,
  OK,
  IsFirst,
  LogEvent,
  Message,
  ProgressEvent,
  LogEventCallback,
  ProgressEventCallback,
  Bytes,
  FileData,
  FFFSType,
  FFFSMountOptions,
  FFFSPath,
} from "./types.js";
import { getMessageID, ownBuffer } from "./utils.js";
import {
  ERROR_TERMINATED,
  ERROR_NOT_LOADED,
  ERROR_WORKER,
  ERROR_CRASHED,
} from "./errors.js";

declare const __FFMPEG_WORKER_TYPE__: WorkerType;

// Set by webpack's DefinePlugin for the UMD build; falls back to "module"
// for the ESM build, which runs as-is with no bundling step.
const WORKER_TYPE: WorkerType =
  typeof __FFMPEG_WORKER_TYPE__ === "undefined" ? "module" : __FFMPEG_WORKER_TYPE__;

// webpack turns `new URL(variable, import.meta.url)` into a module lookup, and
// the UMD build has no module URL, so it resolves against the page instead.
const resolveWorkerURL = (url: string): URL => {
  const base = WORKER_TYPE === "classic" ? self.location.href : import.meta.url;
  return new URL(url, base);
};

type FFMessageOptions = {
  signal?: AbortSignal;
};

type ReadFileMethod = {
  (path: string, encoding?: "binary", options?: FFMessageOptions): Promise<Bytes>;
  (path: string, encoding: "utf8", options?: FFMessageOptions): Promise<string>;
  (path: string, encoding?: string, options?: FFMessageOptions): Promise<FileData>;
};

type CommandListeners = {
  /** Called with each log event of this command only. */
  onLog?: LogEventCallback;
  /** Called with each progress event of this command only. */
  onProgress?: ProgressEventCallback;
};

const toObjectURL = (
  data: Blob | ArrayBuffer | Uint8Array,
  type: string
): string =>
  // A Blob without a type is rejected as a script or as WebAssembly.
  URL.createObjectURL(new Blob([data as BlobPart], { type }));

type EventListenerMethod = {
  (event: "log", callback: LogEventCallback): void;
  (event: "progress", callback: ProgressEventCallback): void;
};

/**
 * Provides APIs to interact with ffmpeg web worker.
 *
 * @example
 * ```ts
 * const ffmpeg = new FFmpeg();
 * ```
 */
export class FFmpeg {
  #worker: Worker | null = null;
  // Settle callbacks by message id.
  #resolves: Callbacks = {};
  #rejects: Callbacks = {};
  #streams: Record<number, ReadableStreamDefaultController<Uint8Array>> = {};
  #listeners: Record<number, CommandListeners> = {};
  // The multithread core starts its threads from this, so it has to last.
  #coreDataURL: string | null = null;

  #logEventCallbacks: LogEventCallback[] = [];
  #progressEventCallbacks: ProgressEventCallback[] = [];

  public loaded = false;

  #registerHandlers = () => {
    if (this.#worker) {
      this.#worker.onmessage = ({
        data: { id, type, data },
      }: FFMessageEventCallback) => {
        switch (type) {
          case FFMessageType.LOAD:
            this.loaded = true;
            this.#resolves[id](data);
            break;
          case FFMessageType.MOUNT:
          case FFMessageType.UNMOUNT:
          case FFMessageType.EXEC:
          case FFMessageType.FFPROBE:
          case FFMessageType.OPEN:
          case FFMessageType.READ:
          case FFMessageType.WRITE:
          case FFMessageType.CLOSE:
          case FFMessageType.WRITE_FILE:
          case FFMessageType.READ_FILE:
          case FFMessageType.DELETE_FILE:
          case FFMessageType.RENAME:
          case FFMessageType.CREATE_DIR:
          case FFMessageType.LIST_DIR:
          case FFMessageType.DELETE_DIR:
          case FFMessageType.CREATE_OUTPUT_STREAM:
          case FFMessageType.CLOSE_OUTPUT_STREAM:
          case FFMessageType.LINK_URL:
            this.#resolves[id](data);
            break;
          // A chunk, then null at the end or a string if the command failed.
          case FFMessageType.STREAM: {
            const controller = this.#streams[id];
            if (data instanceof Uint8Array) {
              controller?.enqueue(data);
              return;
            }
            delete this.#streams[id];
            if (data) controller?.error(new Error(data as string));
            else controller?.close();
            return;
          }
          case FFMessageType.LOG:
            this.#logEventCallbacks.forEach((f) => f(data as LogEvent));
            this.#listeners[id]?.onLog?.(data as LogEvent);
            return;
          case FFMessageType.PROGRESS:
            this.#progressEventCallbacks.forEach((f) =>
              f(data as ProgressEvent)
            );
            this.#listeners[id]?.onProgress?.(data as ProgressEvent);
            return;
          case FFMessageType.ERROR:
            this.#rejects[id](data);
            delete this.#resolves[id];
            delete this.#rejects[id];
            // A trap or abort leaves the core's memory in an unknown state.
            if (typeof data === "string" && /^RuntimeError\b/.test(data)) {
              this.#terminate(ERROR_CRASHED);
            }
            return;
        }
        delete this.#resolves[id];
        delete this.#rejects[id];
      };
      this.#worker.onerror = (event) => {
        const rejects = { ...this.#rejects };
        this.#rejects = {};
        this.#resolves = {};
        this.#worker?.terminate();
        this.#worker = null;
        this.loaded = false;
        // message is empty when the script failed to load (ERROR_WORKER covers
        // that) but has the real detail when the worker threw.
        const detail = event?.message;
        const error = detail ?
          new Error(`${ERROR_WORKER.message}: ${detail}`) :
          ERROR_WORKER;
        for (const reject of Object.values(rejects)) {
          reject(error);
        }
        this.#failStreams(error);
      };
    }
  };

  #failStreams = (error: Error): void => {
    for (const controller of Object.values(this.#streams)) {
      controller.error(error);
    }
    this.#streams = {};
  };

  #send = (
    { type, data }: Message,
    trans: Transferable[] = [],
    signal?: AbortSignal,
    listeners?: CommandListeners
  ): Promise<CallbackData> => {
    if (!this.#worker) {
      return Promise.reject(ERROR_NOT_LOADED);
    }

    return new Promise((resolve, reject) => {
      const id = getMessageID();
      const onAbort = () => {
        delete this.#listeners[id];
        reject(new DOMException(`Message # ${id} was aborted`, "AbortError"));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      this.#worker?.postMessage({ id, type, data }, trans);
      if (listeners) this.#listeners[id] = listeners;

      // Drop the abort listener on settle so a long-lived signal does not keep it.
      this.#resolves[id] = (data) => {
        delete this.#listeners[id];
        signal?.removeEventListener("abort", onAbort);
        resolve(data);
      };
      this.#rejects[id] = (data) => {
        delete this.#listeners[id];
        signal?.removeEventListener("abort", onAbort);
        // Worker errors arrive as strings, and callers catch them as is.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        reject(data);
      };

      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };

  /**
   * Listen to log or progress events from `ffmpeg.exec()`.
   *
   * @example
   * ```ts
   * ffmpeg.on("log", ({ type, message }) => {
   *   // ...
   * })
   * ```
   *
   * @example
   * ```ts
   * ffmpeg.on("progress", ({ progress, time }) => {
   *   // ...
   * })
   * ```
   *
   * @remarks
   * - log includes output to stdout and stderr.
   * - The progress events are accurate only when the length of
   * input and output video/audio file are the same.
   *
   * @category FFmpeg
   */
  // Arrow fields reach the #private fields when called through a Proxy such
  // as Vue's reactive(); prototype methods would throw a TypeError.
  public on: EventListenerMethod = (event, callback) => {
    if (event === "log") {
      this.#logEventCallbacks.push(callback as LogEventCallback);
    } else if (event === "progress") {
      this.#progressEventCallbacks.push(callback as ProgressEventCallback);
    }
  };

  /**
   * Unlisten to log or progress events from `ffmpeg.exec()`.
   *
   * @category FFmpeg
   */
  public off: EventListenerMethod = (event, callback) => {
    if (event === "log") {
      this.#logEventCallbacks = this.#logEventCallbacks.filter(
        (f) => f !== callback
      );
    } else if (event === "progress") {
      this.#progressEventCallbacks = this.#progressEventCallbacks.filter(
        (f) => f !== callback
      );
    }
  };

  /**
   * Loads ffmpeg-core inside web worker. It is required to call this method first
   * as it initializes WebAssembly and other essential variables.
   *
   * Calling it again on a loaded instance keeps the loaded core and resolves
   * `false`. Call `terminate()` first to load a different core.
   *
   * @category FFmpeg
   * @returns `true` if ffmpeg core is loaded for the first time.
   */
  public load = (
    { classWorkerURL, coreData, wasmData, ...config }: FFMessageLoadConfig = {},
    { signal }: FFMessageOptions = {}
  ): Promise<IsFirst> => {
    if (!this.#worker) {
      this.#worker = classWorkerURL ?
        new Worker(resolveWorkerURL(classWorkerURL), {
          type: WORKER_TYPE,
        }) :
        // Duplicated so bundlers find and bundle worker.js. Vite needs a
        // literal type; webpack turns it into a classic worker for UMD.
        new Worker(new URL("./worker.js", import.meta.url), {
          type: "module",
        });
      this.#registerHandlers();
    }
    if (coreData && !this.#coreDataURL) {
      this.#coreDataURL = toObjectURL(coreData, "text/javascript");
    }
    if (coreData) config.coreURL = this.#coreDataURL!;
    const wasmDataURL = wasmData && toObjectURL(wasmData, "application/wasm");
    if (wasmDataURL) config.wasmURL = wasmDataURL;
    return (
      this.#send(
        {
          type: FFMessageType.LOAD,
          data: config,
        },
        undefined,
        signal
      ) as Promise<IsFirst>
    ).finally(() => {
      if (wasmDataURL) URL.revokeObjectURL(wasmDataURL);
    });
  };

  #run = (
    type: typeof FFMessageType.EXEC | typeof FFMessageType.FFPROBE,
    args: string[],
    timeout: number,
    { signal, ...listeners }: FFMessageOptions & CommandListeners
  ): Promise<number> => {
    // The worker is busy running the command, so the signal reaches it through
    // shared memory the core polls. Without SharedArrayBuffer (pages that are
    // not cross-origin isolated) an abort only rejects the promise.
    const canShare =
      typeof SharedArrayBuffer !== "undefined" &&
      (globalThis.crossOriginIsolated ?? true);
    const abortFlag =
      signal && canShare ? new Int32Array(new SharedArrayBuffer(4)) : undefined;
    const stop = () => {
      if (abortFlag) Atomics.store(abortFlag, 0, 1);
    };
    signal?.addEventListener("abort", stop, { once: true });
    return (
      this.#send(
        {
          type,
          data: { args, timeout, abortFlag },
        },
        undefined,
        signal,
        listeners
      ) as Promise<number>
    ).finally(() => signal?.removeEventListener("abort", stop));
  };

  /**
   * Execute ffmpeg command.
   *
   * @remarks
   * To avoid common I/O issues, ["-nostdin", "-y"] are prepended to the args
   * by default.
   *
   * @example
   * ```ts
   * const ffmpeg = new FFmpeg();
   * await ffmpeg.load();
   * await ffmpeg.writeFile("video.avi", ...);
   * // ffmpeg -i video.avi video.mp4
   * await ffmpeg.exec(["-i", "video.avi", "video.mp4"]);
   * const data = ffmpeg.readFile("video.mp4");
   * ```
   *
   * @remarks
   * When `signal` aborts, the promise rejects with an `AbortError`. If
   * `SharedArrayBuffer` is available (cross-origin isolated pages, always on
   * Node.js) the running command also stops, the way a timeout stops it, and
   * the worker is free for the next call. Otherwise the command keeps running
   * in the worker and later calls wait for it to finish.
   *
   * `onLog` and `onProgress` get the events of this command only. Listeners
   * added with on() get the events of every command.
   *
   * @returns `0` if no error, `!= 0` if timeout (1) or error.
   * @category FFmpeg
   */
  public exec = (
    /** ffmpeg command line args */
    args: string[],
    /**
     * milliseconds to wait before stopping the command execution.
     *
     * @defaultValue -1
     */
    timeout = -1,
    options: FFMessageOptions & CommandListeners = {}
  ): Promise<number> => this.#run(FFMessageType.EXEC, args, timeout, options);

  /**
   * Execute ffprobe command.
   *
   * @example
   * ```ts
   * const ffmpeg = new FFmpeg();
   * await ffmpeg.load();
   * await ffmpeg.writeFile("video.avi", ...);
   * // Getting duration of a video in seconds: ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 video.avi -o output.txt
   * await ffmpeg.ffprobe(["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", "video.avi", "-o", "output.txt"]);
   * const data = ffmpeg.readFile("output.txt");
   * ```
   *
   * @remarks
   * The options work as in exec().
   *
   * @returns `0` if no error, `!= 0` if timeout (1) or error.
   * @category FFmpeg
   */
  public ffprobe = (
    /** ffprobe command line args */
    args: string[],
    /**
     * milliseconds to wait before stopping the command execution.
     *
     * @defaultValue -1
     */
    timeout = -1,
    options: FFMessageOptions & CommandListeners = {}
  ): Promise<number> =>
    this.#run(FFMessageType.FFPROBE, args, timeout, options);

  /**
   * Stream what the next command writes to `path`, while it runs. Call it
   * before exec(), and consume the stream without waiting for exec() to end.
   *
   * @example
   * ```ts
   * const stream = await ffmpeg.createOutputStream("/out.mp4");
   * const read = async () => {
   *   for await (const chunk of stream) append(chunk);
   * };
   * const [code] = await Promise.all([
   *   ffmpeg.exec(["-i", "in.mp4",
   *     "-movflags", "frag_keyframe+empty_moov", "/out.mp4"]),
   *   read(),
   * ]);
   * if (code !== 0) throw new Error("ffmpeg failed");
   * ```
   *
   * @remarks
   * The output cannot seek, so the format has to allow that. MP4 and MOV need
   * the `-movflags` above.
   *
   * There is no backpressure: chunks queue in memory while the reader is slow.
   *
   * The stream closes when FFmpeg closes the file, which it also does after
   * some failures, so check the exit code. It errors if the command ends
   * without opening and closing `path`. Cancelling it drops the output and
   * does not stop the command.
   *
   * `path` must not exist. It is removed when the stream ends.
   *
   * @category File System
   */
  public createOutputStream = async (
    path: string
  ): Promise<ReadableStream<Uint8Array>> => {
    const streamId = getMessageID();
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#streams[streamId] = controller;
      },
      cancel: () => {
        delete this.#streams[streamId];
        // Not awaited: the worker answers only after a running command ends.
        this.#send({
          type: FFMessageType.CLOSE_OUTPUT_STREAM,
          data: { streamId },
        }).catch(() => {});
      },
    });
    try {
      await this.#send({
        type: FFMessageType.CREATE_OUTPUT_STREAM,
        data: { path, streamId },
      });
    } catch (e) {
      delete this.#streams[streamId];
      throw e;
    }
    return stream;
  };

  /**
   * Add a read-only file that fetches the bytes of `url` as FFmpeg reads
   * them, so a command that needs part of a file downloads only that part.
   *
   * @example
   * ```ts
   * await ffmpeg.linkURL("/in.mp4", "https://example.com/video.mp4");
   * await ffmpeg.exec(["-ss", "60", "-i", "/in.mp4", "-frames:v", "1", "a.jpg"]);
   * await ffmpeg.deleteFile("/in.mp4");
   * ```
   *
   * @remarks
   * Browsers only. The server has to answer `Range` requests, and a
   * cross-origin one also has to send
   * `Access-Control-Expose-Headers: Content-Range`.
   *
   * A request that fails during a command is a read error to FFmpeg, which
   * can still exit with `0` and a shorter output. Pass `-xerror` to make it
   * fail.
   *
   * @category File System
   */
  public linkURL = async (
    path: string,
    url: string | URL,
    { signal }: FFMessageOptions = {}
  ): Promise<OK> =>
    this.#send(
      {
        type: FFMessageType.LINK_URL,
        // Relative to the page, not to the worker script.
        data: { path, url: new URL(url, globalThis.location?.href).href },
      },
      undefined,
      signal
    ) as Promise<OK>;

  /**
   * Terminate all ongoing API calls and terminate web worker.
   * `FFmpeg.load()` must be called again before calling any other APIs.
   *
   * @category FFmpeg
   */
  public terminate = (): void => this.#terminate(ERROR_TERMINATED);

  #terminate = (error: Error): void => {
    const ids = Object.keys(this.#rejects);
    for (const id of ids) {
      this.#rejects[id](error);
      delete this.#rejects[id];
      delete this.#resolves[id];
    }
    this.#failStreams(error);
    if (this.#coreDataURL) URL.revokeObjectURL(this.#coreDataURL);
    this.#coreDataURL = null;

    if (this.#worker) {
      this.#worker.terminate();
      this.#worker = null;
      this.loaded = false;
    }
  };

  /**
   * Write data to ffmpeg.wasm.
   *
   * @example
   * ```ts
   * const ffmpeg = new FFmpeg();
   * await ffmpeg.load();
   * await ffmpeg.writeFile("video.avi", await fetchFile("../video.avi"));
   * await ffmpeg.writeFile("text.txt", "hello world");
   * ```
   *
   * @remarks
   * A `Uint8Array` is transferred to the worker without a copy, which leaves
   * it empty in the caller. Pass `{ transfer: false }` to copy it instead. A
   * view of part of a buffer is always copied.
   *
   * @category File System
   */
  public writeFile = (
    path: string,
    data: FileData,
    { signal, transfer = true }: FFMessageOptions & { transfer?: boolean } = {}
  ): Promise<OK> => {
    const trans: Transferable[] = [];
    if (transfer && data instanceof Uint8Array) {
      data = ownBuffer(data);
      trans.push(data.buffer);
    }
    return this.#send(
      {
        type: FFMessageType.WRITE_FILE,
        data: { path, data },
      },
      trans,
      signal
    ) as Promise<OK>;
  };

  /**
   * Open a file to read or write it in chunks. `flags` are Node.js-style:
   * "r", "r+", "w", "w+", "a", "a+". Resolves to a file descriptor for
   * read(), write() and close().
   *
   * @example
   * ```ts
   * const fd = await ffmpeg.open("input.mp4", "w");
   * for await (const chunk of response.body) await ffmpeg.write(fd, chunk);
   * await ffmpeg.close(fd);
   * ```
   *
   * @remarks
   * This writes into the in-memory file system. `exec()` still reads its
   * input from there once the file is complete.
   *
   * @category File System
   */
  public open = (
    path: string,
    flags: string,
    { signal }: FFMessageOptions = {}
  ): Promise<number> =>
    this.#send(
      { type: FFMessageType.OPEN, data: { path, flags } },
      undefined,
      signal
    ) as Promise<number>;

  /**
   * Read up to `length` bytes from `position`, or from where the last read or
   * write ended. Resolves to the bytes read: fewer than `length`, and empty
   * at the end of the file. A read at `position` does not move the file
   * offset.
   *
   * @category File System
   */
  public read = (
    fd: number,
    length: number,
    position?: number,
    { signal }: FFMessageOptions = {}
  ): Promise<Bytes> =>
    this.#send(
      { type: FFMessageType.READ, data: { fd, length, position } },
      undefined,
      signal
    ) as Promise<Bytes>;

  /**
   * Write `data` at `position`, or where the last read or write ended.
   * Resolves to the number of bytes written. A write at `position` does not
   * advance the file offset by the bytes written. On a descriptor opened
   * with "a" or "a+", every write first moves the offset to the end of the
   * file, so a write without `position` appends.
   *
   * @remarks
   * Like writeFile(), `data` is transferred to the worker, which leaves it
   * empty in the caller. Pass `{ transfer: false }` to copy it instead.
   *
   * @category File System
   */
  public write = (
    fd: number,
    data: Uint8Array,
    position?: number,
    { signal, transfer = true }: FFMessageOptions & { transfer?: boolean } = {}
  ): Promise<number> => {
    if (transfer) data = ownBuffer(data);
    return this.#send(
      { type: FFMessageType.WRITE, data: { fd, data, position } },
      transfer ? [data.buffer] : [],
      signal
    ) as Promise<number>;
  };

  /**
   * Close a file opened with open(). The descriptor is invalid afterwards.
   *
   * @category File System
   */
  public close = (
    fd: number,
    { signal }: FFMessageOptions = {}
  ): Promise<OK> =>
    this.#send(
      { type: FFMessageType.CLOSE, data: { fd } },
      undefined,
      signal
    ) as Promise<OK>;

  public mount = (fsType: FFFSType, options: FFFSMountOptions, mountPoint: FFFSPath, ): Promise<OK> => {
    const trans: Transferable[] = [];
    return this.#send(
      {
        type: FFMessageType.MOUNT,
        data: { fsType, options, mountPoint },
      },
      trans
    ) as Promise<OK>;
  };

  public unmount = (mountPoint: FFFSPath): Promise<OK> => {
    const trans: Transferable[] = [];
    return this.#send(
      {
        type: FFMessageType.UNMOUNT,
        data: { mountPoint },
      },
      trans
    ) as Promise<OK>;
  };

  /**
   * Read data from ffmpeg.wasm. The second argument is the encoding:
   * - `"binary"`, the default: resolves to a `Uint8Array`.
   * - `"utf8"`: resolves to a string.
   *
   * @example
   * ```ts
   * const ffmpeg = new FFmpeg();
   * await ffmpeg.load();
   * const data = await ffmpeg.readFile("video.mp4");
   * const text = await ffmpeg.readFile("subtitles.srt", "utf8");
   * ```
   *
   * @category File System
   */
  public readFile: ReadFileMethod = (
    path: string,
    encoding = "binary",
    { signal }: FFMessageOptions = {}
  ) =>
    this.#send(
      {
        type: FFMessageType.READ_FILE,
        data: { path, encoding },
      },
      undefined,
      signal
      // The overloads say which of the two an encoding gives.
    ) as Promise<never>;

  /**
   * Delete a file.
   *
   * @category File System
   */
  public deleteFile = (
    path: string,
    { signal }: FFMessageOptions = {}
  ): Promise<OK> =>
    this.#send(
      {
        type: FFMessageType.DELETE_FILE,
        data: { path },
      },
      undefined,
      signal
    ) as Promise<OK>;

  /**
   * Rename a file or directory.
   *
   * @category File System
   */
  public rename = (
    oldPath: string,
    newPath: string,
    { signal }: FFMessageOptions = {}
  ): Promise<OK> =>
    this.#send(
      {
        type: FFMessageType.RENAME,
        data: { oldPath, newPath },
      },
      undefined,
      signal
    ) as Promise<OK>;

  /**
   * Create a directory.
   *
   * @category File System
   */
  public createDir = (
    path: string,
    { signal }: FFMessageOptions = {}
  ): Promise<OK> =>
    this.#send(
      {
        type: FFMessageType.CREATE_DIR,
        data: { path },
      },
      undefined,
      signal
    ) as Promise<OK>;

  /**
   * List directory contents.
   *
   * @category File System
   */
  public listDir = (
    path: string,
    { signal }: FFMessageOptions = {}
  ): Promise<FSNode[]> =>
    this.#send(
      {
        type: FFMessageType.LIST_DIR,
        data: { path },
      },
      undefined,
      signal
    ) as Promise<FSNode[]>;

  /**
   * Delete an empty directory.
   *
   * @category File System
   */
  public deleteDir = (
    path: string,
    { signal }: FFMessageOptions = {}
  ): Promise<OK> =>
    this.#send(
      {
        type: FFMessageType.DELETE_DIR,
        data: { path },
      },
      undefined,
      signal
    ) as Promise<OK>;
}
