/// <reference no-default-lib="true" />
/// <reference lib="esnext" />
/// <reference lib="webworker" />

import type { FFmpegCoreModuleFactory } from "@project516/ffmpeg-wasm-types";
import type { FFMessageEvent, FFMessageLoadConfig } from "./types";
import { CORE_JSPI_URL, CORE_URL } from "./const.js";
import { ERROR_IMPORT_FAILURE, wasmLoadError } from "./errors.js";
import { supportsJSPI } from "./utils.js";
import { handleMessage, type CreateCore, type Post } from "./commands.js";

// Set by importScripts() of the UMD core, or assigned from the ESM core's
// default export.
declare global {
  var createFFmpegCore: FFmpegCoreModuleFactory | undefined;
}

interface ImportedFFmpegCoreModuleFactory {
  default: FFmpegCoreModuleFactory;
}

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

const createCore: CreateCore = async ({
  coreURL: _coreURL,
  wasmURL: _wasmURL,
  pthreadPoolSize,
}: FFMessageLoadConfig) => {
  const coreURL = _coreURL ? await importCore(_coreURL) : await importDefaultCore();
  const wasmURL = _wasmURL ? _wasmURL : coreURL.replace(/.js$/g, ".wasm");

  const createFFmpegCore = self.createFFmpegCore;
  if (!createFFmpegCore) throw ERROR_IMPORT_FAILURE;
  try {
    return await createFFmpegCore({
      // Fix `Overload resolution failed.` when using multi-threaded ffmpeg-core.
      // Encoded wasmURL in the URL as a hack to fix locateFile issue.
      mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL }))}`,
      pthreadPoolSize,
    });
  } catch (e) {
    throw wasmLoadError(wasmURL, e);
  }
};

const post: Post = (message, transfer = []) =>
  self.postMessage(message, transfer);

self.onmessage = ({ data }: FFMessageEvent): Promise<void> =>
  handleMessage(data, createCore, post);
