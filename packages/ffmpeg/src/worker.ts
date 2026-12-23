/// <reference no-default-lib="true" />
/// <reference lib="esnext" />
/// <reference lib="webworker" />

import type { FFmpegCoreJspiModule, FFmpegCoreModule, FFmpegCoreModuleFactory } from "@project516/ffmpeg-wasm-types";
import type {
  FFMessageEvent,
  FFMessageLoadConfig,
  FFMessageExecData,
  FFMessageOpenData,
  FFMessageReadData,
  FFMessageWriteData,
  FFMessageCloseData,
  FFMessageWriteFileData,
  FFMessageReadFileData,
  FFMessageDeleteFileData,
  FFMessageRenameData,
  FFMessageCreateDirData,
  FFMessageListDirData,
  FFMessageDeleteDirData,
  FFMessageMountData,
  FFMessageUnmountData,
  FFMessageOutputStreamData,
  FFMessageCloseOutputStreamData,
  FFMessageLinkURLData,
  CallbackData,
  IsFirst,
  OK,
  ExitCode,
  FSNode,
  FileData,
} from "./types";
import { CORE_JSPI_URL, CORE_URL, FFMessageType } from "./const.js";
import {
  ERROR_UNKNOWN_MESSAGE_TYPE,
  ERROR_NOT_LOADED,
  ERROR_IMPORT_FAILURE,
  ERROR_POOL_SIZE,
  errorText,
  wasmLoadError,
} from "./errors.js";
import { supportsJSPI } from "./utils.js";
import { createOutputStream, failOutputStreams } from "./streams.js";
import { linkURL } from "./remote.js";

// Set by importScripts() of the UMD core, or assigned from the ESM core's
// default export.
declare global {
  var createFFmpegCore: FFmpegCoreModuleFactory | undefined;
}

interface ImportedFFmpegCoreModuleFactory {
  default: FFmpegCoreModuleFactory;
}

let ffmpeg: FFmpegCoreModule | FFmpegCoreJspiModule;
// Set while a load() is in flight or done; see load().
let loading: Promise<void> | null = null;

// Loads the core script into self.createFFmpegCore and returns its final URL.
const importCore = async (url: string): Promise<string> => {
  try {
    // when web worker type is `classic`.
    importScripts(url);
    return url;
  } catch (importScriptsError) {
    try {
      // A UMD core fails to parse as an ES module; retry any /umd/ URL under
      // /esm/.
      if (url.includes("/umd/")) url = url.replace('/umd/', '/esm/');
      // when web worker type is `module`.
      self.createFFmpegCore = (
        (await import(
          /* webpackIgnore: true */ /* @vite-ignore */ /* turbopackIgnore: true */ url
        )) as ImportedFFmpegCoreModuleFactory
      ).default;

      if (!self.createFFmpegCore) {
        throw ERROR_IMPORT_FAILURE;
      }
      return url;
    } catch (importError) {
      // Either failure can be the real one: importScripts() for a bad URL in
      // a classic worker, import() in a module worker. The caller only sees
      // the message, so it names both.
      throw new Error(
        `${ERROR_IMPORT_FAILURE.message}: importScripts(): ${
          (importScriptsError as Error).message
        }; import(): ${(importError as Error).message}`,
        { cause: importError }
      );
    }
  }
};

// The JSPI core is faster than the Asyncify core, so it is the default where
// the runtime supports it. If it fails to load (for example its release is not
// on the CDN yet), the Asyncify core loads instead.
const importDefaultCore = (): Promise<string> =>
  supportsJSPI()
    ? importCore(CORE_JSPI_URL).catch(() => importCore(CORE_URL))
    : importCore(CORE_URL);

const doLoad = async ({
  coreURL: _coreURL,
  wasmURL: _wasmURL,
  pthreadPoolSize,
}: FFMessageLoadConfig): Promise<void> => {
  if (
    pthreadPoolSize !== undefined &&
    !(Number.isInteger(pthreadPoolSize) && pthreadPoolSize >= 1)
  ) {
    throw ERROR_POOL_SIZE;
  }
  const coreURL = _coreURL ? await importCore(_coreURL) : await importDefaultCore();
  const wasmURL = _wasmURL ? _wasmURL : coreURL.replace(/.js$/g, ".wasm");

  const createFFmpegCore = self.createFFmpegCore;
  if (!createFFmpegCore) throw ERROR_IMPORT_FAILURE;
  try {
    ffmpeg = await createFFmpegCore({
      // Fix `Overload resolution failed.` when using multi-threaded ffmpeg-core.
      // Encoded wasmURL in the URL as a hack to fix locateFile issue.
      mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL }))}`,
      pthreadPoolSize,
    });
  } catch (e) {
    throw wasmLoadError(wasmURL, e);
  }
  ffmpeg.setLogger((data) =>
    self.postMessage({ id: commandId, type: FFMessageType.LOG, data })
  );
  ffmpeg.setProgress((data) =>
    self.postMessage({
      id: commandId,
      type: FFMessageType.PROGRESS,
      data,
    })
  );
};

// Only the call that starts the load reports true. Later calls wait for it
// and report false, so a second load() never creates a second core. A failed
// load clears the slot so the next call can retry.
const load = async (config: FFMessageLoadConfig): Promise<IsFirst> => {
  if (loading) {
    await loading;
    return false;
  }
  loading = doLoad(config);
  try {
    await loading;
  } catch (e) {
    loading = null;
    throw e;
  }
  return true;
};

// The JSPI core returns a Promise from exec() and ffprobe(), and throws if a
// command starts while another runs.
let lastCommand: Promise<unknown> = Promise.resolve();
// Tags log and progress events, so that they reach the call they belong to.
let commandId: number | undefined;
const queueCommand = <T>(run: () => Promise<T>): Promise<T> => {
  const next = lastCommand.then(run, run);
  lastCommand = next.catch(() => {});
  return next;
};

const exec = (
  id: number,
  { args, timeout = -1, abortFlag }: FFMessageExecData
): Promise<ExitCode> =>
  queueCommand(async () => {
    commandId = id;
    ffmpeg.setTimeout(timeout);
    if (abortFlag) ffmpeg.setAbortFlag(abortFlag);
    try {
      await ffmpeg.exec(...args);
      return ffmpeg.ret;
    } finally {
      failOutputStreams();
      ffmpeg.reset();
    }
  });

const ffprobe = (
  id: number,
  { args, timeout = -1, abortFlag }: FFMessageExecData
): Promise<ExitCode> =>
  queueCommand(async () => {
    commandId = id;
    ffmpeg.setTimeout(timeout);
    if (abortFlag) ffmpeg.setAbortFlag(abortFlag);
    try {
      await ffmpeg.ffprobe(...args);
      return ffmpeg.ret;
    } finally {
      failOutputStreams();
      ffmpeg.reset();
    }
  });

const writeFile = ({ path, data }: FFMessageWriteFileData): OK => {
  // postMessage() moved or cloned the buffer, so it belongs to this worker and
  // the file can keep it. Memory in a SharedArrayBuffer has to be copied: the
  // caller can still write to it.
  const canOwn = data instanceof Uint8Array && data.buffer instanceof ArrayBuffer;
  ffmpeg.FS.writeFile(path, data, { canOwn });
  return true;
};

const open = ({ path, flags }: FFMessageOpenData): number =>
  ffmpeg.FS.open(path, flags).fd;

const read = ({ fd, length, position }: FFMessageReadData): Uint8Array => {
  const stream = ffmpeg.FS.getStreamChecked(fd);
  // Allocate no more than the file holds, whatever length asks for.
  const left = ffmpeg.FS.fstat(fd).size - (position ?? stream.position);
  const buffer = new Uint8Array(Math.max(0, Math.min(length, left)));
  const count = ffmpeg.FS.read(stream, buffer, 0, buffer.length, position);
  return count === buffer.length ? buffer : buffer.slice(0, count);
};

const write = ({ fd, data, position }: FFMessageWriteData): number =>
  ffmpeg.FS.write(
    ffmpeg.FS.getStreamChecked(fd),
    data,
    0,
    data.length,
    position
  );

const close = ({ fd }: FFMessageCloseData): OK => {
  ffmpeg.FS.close(ffmpeg.FS.getStreamChecked(fd));
  return true;
};

const readFile = ({ path, encoding }: FFMessageReadFileData): FileData =>
  ffmpeg.FS.readFile(path, { encoding });

const deleteFile = ({ path }: FFMessageDeleteFileData): OK => {
  ffmpeg.FS.unlink(path);
  return true;
};

const rename = ({ oldPath, newPath }: FFMessageRenameData): OK => {
  ffmpeg.FS.rename(oldPath, newPath);
  return true;
};

const createDir = ({ path }: FFMessageCreateDirData): OK => {
  ffmpeg.FS.mkdir(path);
  return true;
};

const listDir = ({ path }: FFMessageListDirData): FSNode[] => {
  const names = ffmpeg.FS.readdir(path);
  const nodes: FSNode[] = [];
  for (const name of names) {
    const stat = ffmpeg.FS.stat(`${path}/${name}`);
    const isDir = ffmpeg.FS.isDir(stat.mode);
    nodes.push({ name, isDir });
  }
  return nodes;
};

const deleteDir = ({ path }: FFMessageDeleteDirData): OK => {
  ffmpeg.FS.rmdir(path);
  return true;
};

const mount = ({ fsType, options, mountPoint }: FFMessageMountData): OK => {
  const name = fsType as string;
  if (name !== "MEMFS" && name !== "WORKERFS") return false;
  // Cores built with emsdk before 6.0.13 only have FS.filesystems.
  const fs = ffmpeg[name] ?? ffmpeg.FS.filesystems?.[name];
  if (!fs) return false;
  ffmpeg.FS.mount(fs, options, mountPoint);
  return true;
};

const unmount = ({ mountPoint }: FFMessageUnmountData): OK => {
  ffmpeg.FS.unmount(mountPoint);
  return true;
};

self.onmessage = async ({
  data: { id, type, data: _data },
}: FFMessageEvent): Promise<void> => {
  const trans = [];
  let data: CallbackData;
  try {
    if (type !== FFMessageType.LOAD && !ffmpeg) throw ERROR_NOT_LOADED;

    // KEEP THIS SWITCH IN SYNC WITH worker-node-entry.mts's: both must
    // handle the same set of FFMessageType cases.
    switch (type) {
      case FFMessageType.LOAD:
        data = await load(_data as FFMessageLoadConfig);
        break;
      case FFMessageType.EXEC:
        data = await exec(id, _data as FFMessageExecData);
        break;
      case FFMessageType.FFPROBE:
        data = await ffprobe(id, _data as FFMessageExecData);
        break;
      case FFMessageType.OPEN:
        data = open(_data as FFMessageOpenData);
        break;
      case FFMessageType.READ:
        data = read(_data as FFMessageReadData);
        break;
      case FFMessageType.WRITE:
        data = write(_data as FFMessageWriteData);
        break;
      case FFMessageType.CLOSE:
        data = close(_data as FFMessageCloseData);
        break;
      case FFMessageType.WRITE_FILE:
        data = writeFile(_data as FFMessageWriteFileData);
        break;
      case FFMessageType.READ_FILE:
        data = readFile(_data as FFMessageReadFileData);
        break;
      case FFMessageType.DELETE_FILE:
        data = deleteFile(_data as FFMessageDeleteFileData);
        break;
      case FFMessageType.RENAME:
        data = rename(_data as FFMessageRenameData);
        break;
      case FFMessageType.CREATE_DIR:
        data = createDir(_data as FFMessageCreateDirData);
        break;
      case FFMessageType.LIST_DIR:
        data = listDir(_data as FFMessageListDirData);
        break;
      case FFMessageType.DELETE_DIR:
        data = deleteDir(_data as FFMessageDeleteDirData);
        break;
      case FFMessageType.MOUNT:
        data = mount(_data as FFMessageMountData);
        break;
      case FFMessageType.UNMOUNT:
        data = unmount(_data as FFMessageUnmountData);
        break;
      case FFMessageType.CREATE_OUTPUT_STREAM:
        data = createOutputStream(ffmpeg, _data as FFMessageOutputStreamData, (message, transfer) => self.postMessage(message, transfer));
        break;
      case FFMessageType.CLOSE_OUTPUT_STREAM:
        data = failOutputStreams((_data as FFMessageCloseOutputStreamData).streamId);
        break;
      case FFMessageType.LINK_URL:
        data = await linkURL(ffmpeg, _data as FFMessageLinkURLData);
        break;
      default:
        throw ERROR_UNKNOWN_MESSAGE_TYPE;
    }
  } catch (e) {
    self.postMessage({
      id,
      type: FFMessageType.ERROR,
      data: errorText(e),
    });
    return;
  }
  if (data instanceof Uint8Array) {
    trans.push(data.buffer);
  }
  self.postMessage({ id, type, data }, trans);
};
