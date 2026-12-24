export type Pointer = number;

export type DateString = string;

/**
 * Describes attributes of a node. (a.k.a file, directory)
 *
 * @see [Emscripten File System API](https://emscripten.org/docs/api_reference/Filesystem-API.html#FS.stat)
 * @category File System
 */
export interface Stat {
  dev: number;
  ino: number;
  mode: number;
  nlink: number;
  uid: number;
  gid: number;
  rdev: number;
  size: number;
  atime: DateString;
  mtime: DateString;
  ctime: DateString;
  blksize: number;
  blocks: number;
}

export interface FSFilesystemWORKERFS {}

export interface FSFilesystemMEMFS {}

export interface FSFilesystems {
  WORKERFS: FSFilesystemWORKERFS;
  MEMFS: FSFilesystemMEMFS;
}

export type FSFilesystem = FSFilesystemWORKERFS | FSFilesystemMEMFS;

export interface OptionReadFile {
  encoding: string;
}

export interface WorkerFSMountConfig {
  blobs?: {
    name: string;
    data: Blob;
  }[];
  files?: File[];
}

/**
 * An open file, from FS.open().
 */
export interface FSStream {
  fd: number;
  position: number;
}

/**
 * A file system node, as Emscripten keeps it.
 */
export interface FSInode {
  node_ops: { getattr: (node: FSInode) => Stat };
  stream_ops: {
    close?: (stream: FSStream) => void;
    write?: (
      stream: FSStream,
      buffer: Int8Array,
      offset: number,
      length: number
    ) => number;
    read?: (
      stream: FSStream,
      buffer: Int8Array,
      offset: number,
      length: number,
      position: number
    ) => number;
    llseek?: (stream: FSStream, offset: number, whence: number) => number;
  };
}

/**
 * Functions to interact with Emscripten FS library.
 *
 * @see [Emscripten File System API](https://emscripten.org/docs/api_reference/Filesystem-API.html)
 * @category File System
 */
export interface FS {
  mkdir: (path: string) => void;
  rmdir: (path: string) => void;
  rename: (oldPath: string, newPath: string) => void;
  writeFile: (
    path: string,
    data: Uint8Array | string,
    /** canOwn: the file keeps `data` instead of copying it. */
    opts?: { canOwn?: boolean }
  ) => void;
  readFile: (path: string, opts: OptionReadFile) => Uint8Array | string;
  readdir: (path: string) => string[];
  unlink: (path: string) => void;
  stat: (path: string) => Stat;
  /** mode is a numeric notation of permission, @see [Numeric Notation](https://en.wikipedia.org/wiki/File-system_permissions#Numeric_notation) */
  isFile: (mode: number) => boolean;
  /** mode is a numeric notation of permission, @see [Numeric Notation](https://en.wikipedia.org/wiki/File-system_permissions#Numeric_notation) */
  isDir: (mode: number) => boolean;
  mount: (
    fileSystemType: FSFilesystem,
    data: WorkerFSMountConfig,
    path: string
  ) => void;
  unmount: (path: string) => void;
  open: (path: string, flags: string) => FSStream;
  getStreamChecked: (fd: number) => FSStream;
  fstat: (fd: number) => Stat;
  read: (
    stream: FSStream,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position?: number
  ) => number;
  write: (
    stream: FSStream,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position?: number
  ) => number;
  close: (stream: FSStream) => void;
  mkdev: (path: string, mode: number, dev: number) => FSInode;
  lookupPath: (path: string) => { node: FSInode };
  ErrnoError: new (errno: number) => Error;
  /** Only on cores built with emsdk before 6.0.13. */
  filesystems?: FSFilesystems;
}

/**
 * Arguments passed to setLogger callback function.
 */
export interface Log {
  /** file descriptor of the log, must be `stdout` or `stderr` */
  type: string;
  message: string;
}

/**
 * Arguments passed to setProgress callback function.
 */
export interface Progress {
  /** progress of the operation, interval = [0, 1] */
  progress: number;
  /** time of transcoded media in microseconds, ex: if a video is 10 seconds long, when time is 1000000 means 1 second of the video is transcoded already. */
  time: number;
}

/**
 * FFmpeg core module, an object to interact with ffmpeg.
 */
export interface FFmpegCoreModule extends Partial<FSFilesystems> {
  /** default arguments prepend when running exec() */
  DEFAULT_ARGS: string[];
  FS: FS;

  /** return code of the ffmpeg exec, error when ret != 0 */
  ret: number;
  timeout: number;
  mainScriptUrlOrBlob: string;
  /** Pthread workers the multithread core starts; see `FFMessageLoadConfig`. */
  pthreadPoolSize?: number;

  exec: (...args: string[]) => number;
  ffprobe: (...args: string[]) => number;
  reset: () => void;
  setLogger: (logger: (log: Log) => void) => void;
  setTimeout: (timeout: number) => void;
  setAbortFlag: (flag: Int32Array | null) => void;
  setProgress: (handler: (progress: Progress) => void) => void;

  locateFile: (path: string, prefix: string) => string;
}

/**
 * The experimental JSPI core (`@project516/ffmpeg-wasm-core-jspi`), whose
 * exec() and ffprobe() return a Promise.
 */
export interface FFmpegCoreJspiModule
  extends Omit<FFmpegCoreModule, "exec" | "ffprobe"> {
  exec: (...args: string[]) => Promise<number>;
  ffprobe: (...args: string[]) => Promise<number>;
}

/**
 * Factory of FFmpegCoreModule.
 */
export type FFmpegCoreModuleFactory = (
  moduleOverrides?: Partial<FFmpegCoreModule>
) => Promise<FFmpegCoreModule>;

/**
 * Media accepted by the helpers in `@project516/ffmpeg-wasm` (`probe()`,
 * `transcode()`, `extractFrames()`). A `Uint8Array` is copied, so the
 * caller's buffer stays usable. A `File`'s extension is passed on as a format
 * hint, which only matters for streams without a recognizable header.
 *
 * @category Helpers
 */
export type MediaInput = File | Blob | URL | Uint8Array;

/**
 * Options shared by the helpers.
 *
 * @category Helpers
 */
export interface HelperOptions {
  /** Rejects the helper's promise when aborted, and cancels fetching a `URL` input. The running ffmpeg command is not interrupted, use `timeout` for that. */
  signal?: AbortSignal;
  /** Milliseconds before ffmpeg stops the command. It does not cover fetching a `URL` input. Defaults to no limit. */
  timeout?: number;
}

/**
 * One stream in a {@link ProbeResult}. Values are as ffprobe prints them,
 * so numbers such as `duration` are strings. Fields vary by stream type.
 *
 * @category Helpers
 */
export interface ProbeStream {
  index: number;
  codec_type?: "video" | "audio" | "subtitle" | "data" | "attachment" | string;
  codec_name?: string;
  codec_long_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  sample_rate?: string;
  sample_fmt?: string;
  channels?: number;
  channel_layout?: string;
  time_base?: string;
  start_time?: string;
  duration?: string;
  bit_rate?: string;
  nb_frames?: string;
  tags?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * Container information in a {@link ProbeResult}, as ffprobe prints it.
 *
 * @category Helpers
 */
export interface ProbeFormat {
  filename: string;
  nb_streams: number;
  format_name: string;
  format_long_name?: string;
  start_time?: string;
  /** Seconds, as a string. */
  duration?: string;
  /** Bytes, as a string. */
  size?: string;
  bit_rate?: string;
  probe_score?: number;
  tags?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * Result of `probe()`: ffprobe's `-show_format -show_streams` JSON.
 *
 * @category Helpers
 */
export interface ProbeResult {
  format: ProbeFormat;
  streams: ProbeStream[];
}

/**
 * Options for `transcode()`.
 *
 * @category Helpers
 */
export interface TranscodeOptions extends HelperOptions {
  /** Output container, as a file extension: `mp4`, `webm`, `mp3`, `wav`, `gif`, and so on. */
  format: string;
  /** Video encoder, for example `libx264` or `libvpx-vp9`. */
  videoCodec?: string;
  /** Audio encoder, for example `aac` or `libopus`. */
  audioCodec?: string;
  /** Bits per second, or a string such as `"500k"`. */
  videoBitrate?: number | string;
  /** Bits per second, or a string such as `"128k"`. */
  audioBitrate?: number | string;
  /** Output width in pixels. When only one of `width` and `height` is given, the other keeps the aspect ratio. */
  width?: number;
  height?: number;
  /** Output frame rate. */
  fps?: number;
  /** Output audio sample rate in Hz. */
  sampleRate?: number;
  /** Output audio channel count. */
  channels?: number;
  /** Seconds to skip at the start of the input. */
  start?: number;
  /** Seconds of output to write. */
  duration?: number;
  /** Drop the video stream. */
  noVideo?: boolean;
  /** Drop the audio stream. */
  noAudio?: boolean;
  /**
   * Copy each stream that no other option changes instead of encoding it
   * again. This is far faster and loses no quality. If the output container
   * cannot hold the copied streams, everything is encoded as usual. With
   * `start`, copied video begins at the keyframe before that time. Defaults to
   * `false`.
   */
  copyStreams?: boolean;
  /**
   * Encode and decode video with the browser's own codecs where possible. This
   * is much faster, at lower quality for the same size, so set `videoBitrate`
   * too. It works on the JSPI core for H.264, HEVC, VP9 and AV1 output, in 8-bit
   * without transparency. Where the browser or core cannot do it, the codecs in
   * the core are used as usual. Defaults to `false`.
   */
  browserCodecs?: boolean;
  /** Extra ffmpeg output options, placed before the output file. */
  args?: string[];
  onProgress?: (event: Progress) => void;
}

/**
 * Options for `extractFrames()`.
 *
 * @category Helpers
 */
export interface ExtractFramesOptions extends HelperOptions {
  /** Image format. Defaults to `png`. `webp` needs a core with libwebp. */
  format?: "png" | "jpg" | "webp";
  /** Frames per second of input to keep. Defaults to every frame. */
  fps?: number;
  /**
   * Decode only keyframes, which is much faster for thumbnails. Without `fps`,
   * each keyframe is returned once. With `fps`, frames stay evenly spaced, so a
   * keyframe repeats when keyframes are further apart than that.
   */
  keyframesOnly?: boolean;
  /** Stop after this many frames. */
  count?: number;
  /** Seconds to skip at the start of the input. */
  start?: number;
  /** Seconds of input to read. */
  duration?: number;
  /** Frame width in pixels. When only one of `width` and `height` is given, the other keeps the aspect ratio. */
  width?: number;
  height?: number;
}
