import type { FFMessageType } from "./const.js";

export type FFFSPath = string;

/**
 * ffmpeg-core loading configuration.
 */
export interface FFMessageLoadConfig {
  /**
   * `ffmpeg-core.js` URL.
   *
   * @defaultValue `CORE_JSPI_URL` on a runtime with JSPI, else `CORE_URL`.
   * Under Node.js, the installed `@project516/ffmpeg-wasm-core-jspi` or
   * `@project516/ffmpeg-wasm-core`.
   */
  coreURL?: string;
  /**
   * `ffmpeg-core.wasm` URL.
   *
   * @defaultValue `coreURL` with `.js` replaced by `.wasm`.
   */
  wasmURL?: string;
  /**
   * The content of `ffmpeg-core.js`, used instead of `coreURL`. For a page that
   * already has the file, such as an offline app, or an extension that fetches
   * it itself. Browser only: under Node.js, pass a path as `coreURL`.
   */
  coreData?: Blob | ArrayBuffer | Uint8Array;
  /**
   * The content of `ffmpeg-core.wasm`, used instead of `wasmURL`. Pass
   * `coreData` or `coreURL` of the same core with it. Browser only.
   */
  wasmData?: Blob | ArrayBuffer | Uint8Array;
  /**
   * `ffmpeg-core.worker.js` URL.
   *
   * @deprecated Multi-threaded cores built with emsdk >= 3.1.68 fold the
   * pthread worker into the main core script. Accepted for backward
   * compatibility but has no effect.
   */
  workerURL?: string;
  /**
   * `ffmpeg.worker.js` URL. `FFmpeg.load()` spawns this worker. You usually do
   * not need to change it.
   *
   * Browser only: under Node.js, `load()` always runs the bundled
   * `worker_threads` entry and ignores this option.
   *
   * @ref: https://ffmpegwasm.netlify.app/docs/overview#architecture
   * @defaultValue `./worker.js`
   */
  classWorkerURL?: string;
  /**
   * Pthread workers the multithread core starts up front. In a browser, a
   * command that needs more threads than the pool fails instead of hanging,
   * because the pool cannot grow while the core's thread is blocked. Node.js
   * adds workers when a command needs them. Peak
   * threads per command (1 s H.264 input, default `-threads`): remux 2,
   * VP9 encode 14, MPEG-4 16, scale 18, x265 19, x264 and VP9 outputs 21,
   * x265 and x264 outputs 26, three x264 outputs 28, two x265 outputs 31.
   *
   * Ignored by the single-thread and JSPI cores. Must be an integer of at
   * least 1.
   *
   * @defaultValue `32` on the multithread core, `4` under Node.js.
   */
  pthreadPoolSize?: number;
}

export interface FFMessageExecData {
  args: string[];
  timeout?: number;
  /** Int32Array on a SharedArrayBuffer; the core stops the command once its first element is non-zero. */
  abortFlag?: Int32Array;
}

export interface FFMessageOpenData {
  path: FFFSPath;
  flags: string;
}

export interface FFMessageReadData {
  fd: number;
  length: number;
  position?: number;
}

export interface FFMessageWriteData {
  fd: number;
  data: Uint8Array;
  position?: number;
}

export interface FFMessageCloseData {
  fd: number;
}

export interface FFMessageWriteFileData {
  path: FFFSPath;
  data: FileData;
}

export interface FFMessageReadFileData {
  path: FFFSPath;
  encoding: string;
}

export interface FFMessageDeleteFileData {
  path: FFFSPath;
}

export interface FFMessageRenameData {
  oldPath: FFFSPath;
  newPath: FFFSPath;
}

export interface FFMessageCreateDirData {
  path: FFFSPath;
}

export interface FFMessageListDirData {
  path: FFFSPath;
}

/**
 * @remarks
 * Only deletes empty directory.
 */
export interface FFMessageDeleteDirData {
  path: FFFSPath;
}

export enum FFFSType {
  MEMFS = "MEMFS",
  WORKERFS = "WORKERFS",
}

export type WorkerFSFileEntry =
  | File;

export interface WorkerFSBlobEntry {
  name: string;
  data: Blob;
}

export interface WorkerFSMountData {
  blobs?: WorkerFSBlobEntry[];
  files?: WorkerFSFileEntry[];
}

export type FFFSMountOptions =
  | WorkerFSMountData;

export interface FFMessageMountData {
  fsType: FFFSType;
  options: FFFSMountOptions;
  mountPoint: FFFSPath;
}

export interface FFMessageUnmountData {
  mountPoint: FFFSPath;
}

export interface FFMessageOutputStreamData {
  path: FFFSPath;
  /** Id of the STREAM messages that carry the output. */
  streamId: number;
}

export interface FFMessageCloseOutputStreamData {
  streamId: number;
}

export interface FFMessageLinkURLData {
  path: FFFSPath;
  url: string;
}

export type FFMessageData =
  | FFMessageLoadConfig
  | FFMessageExecData
  | FFMessageOpenData
  | FFMessageReadData
  | FFMessageWriteData
  | FFMessageCloseData
  | FFMessageWriteFileData
  | FFMessageReadFileData
  | FFMessageDeleteFileData
  | FFMessageRenameData
  | FFMessageCreateDirData
  | FFMessageListDirData
  | FFMessageDeleteDirData
  | FFMessageMountData
  | FFMessageUnmountData
  | FFMessageOutputStreamData
  | FFMessageCloseOutputStreamData
  | FFMessageLinkURLData;

export interface Message {
  type: FFMessageType;
  data?: FFMessageData;
}

export interface FFMessage extends Message {
  id: number;
}

export interface FFMessageEvent extends MessageEvent {
  data: FFMessage;
}

export interface LogEvent {
  type: string;
  message: string;
}

export interface ProgressEvent {
  progress: number;
  time: number;
}

export type ExitCode = number;
export type ErrorMessage = string;
/**
 * Bytes in an `ArrayBuffer`, not a `SharedArrayBuffer`, which is what
 * `new Blob([bytes])` takes. This is `Uint8Array<ArrayBuffer>` from TypeScript 5.7, and `Uint8Array` before.
 */
export type Bytes = ReturnType<typeof Uint8Array.from>;
export type FileData = Uint8Array | string;
export type IsFirst = boolean;
export type OK = boolean;

export interface FSNode {
  name: string;
  isDir: boolean;
}

export type CallbackData =
  | FileData
  | ExitCode
  | ErrorMessage
  | LogEvent
  | ProgressEvent
  | IsFirst
  | OK // eslint-disable-line
  | Error
  | FSNode[]
  | undefined;

export interface Callbacks {
  [id: number | string]: (data: CallbackData) => void;
}

export type LogEventCallback = (event: LogEvent) => void;
export type ProgressEventCallback = (event: ProgressEvent) => void;

export interface FFMessageEventCallback {
  data: {
    id: number;
    type: FFMessageType;
    data: CallbackData;
  };
}
