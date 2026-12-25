// Node.js worker_threads entry point, run by node.mts's Worker adapter instead
// of the browser's worker.js. worker.ts belongs to webpack's browser worker
// chunk (see node.mts), so only the message handling in commands.ts is shared.
import { parentPort } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import type { FFmpegCoreModuleFactory } from "@project516/ffmpeg-wasm-types";
import type { FFMessage, FFMessageLoadConfig } from "./types.js";
import { wasmLoadError } from "./errors.js";
import { supportsJSPI } from "./utils.js";
import { handleMessage, type CreateCore, type Post } from "./commands.js";

if (!parentPort) {
  throw new Error(
    "ffmpeg.wasm's Node worker entry must run inside a worker_threads Worker"
  );
}

// Cores resolve from the consuming project's node_modules, not this package.
// The JSPI core is faster, so it wins when installed and the runtime has JSPI.
const defaultCoreURL = (): string => {
  if (supportsJSPI()) {
    try {
      return import.meta.resolve("@project516/ffmpeg-wasm-core-jspi");
    } catch {
      // Not installed: fall back to the Asyncify core below.
    }
  }
  try {
    return import.meta.resolve("@project516/ffmpeg-wasm-core");
  } catch (e) {
    // Unlike the browser, there is no CDN default and the core is not a
    // dependency of this package. Replace the raw ERR_MODULE_NOT_FOUND.
    throw new Error(
      "load() needs @project516/ffmpeg-wasm-core installed to resolve " +
        "the default coreURL under Node.js. Run `pnpm add " +
        "@project516/ffmpeg-wasm-core` (or `-core-mt` for the " +
        "multithread core), or pass coreURL explicitly.",
      { cause: e }
    );
  }
};

// Two or more scheme characters, so a Windows drive path like C:\x is a path
// and not a "c:" URL.
const toURL = (location: string): string =>
  /^[a-z][a-z0-9+.-]+:/i.test(location)
    ? location
    : pathToFileURL(location).href;

const createCore: CreateCore = async (config) => {
  const {
    coreURL: _coreURL,
    wasmURL: _wasmURL,
    pthreadPoolSize,
  }: FFMessageLoadConfig = config ?? {};
  const coreURL = _coreURL ? toURL(_coreURL) : defaultCoreURL();
  const wasmURL = _wasmURL
    ? toURL(_wasmURL)
    : coreURL.replace(/\.js$/, ".wasm");

  if (coreURL.startsWith("blob:")) {
    // Node's ESM loader cannot import() a blob: URL, so a coreURL from
    // toBlobURL() would fail with a confusing error.
    throw new Error(
      "coreURL cannot be a blob: URL under Node.js; pass the core's real " +
        "file:// path or package specifier instead."
    );
  }

  const mod = (await import(coreURL)) as {
    default?: FFmpegCoreModuleFactory;
  };
  const createFFmpegCore = mod.default;
  if (!createFFmpegCore) {
    throw new Error(`failed to import ffmpeg-core from ${coreURL}`);
  }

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

const post: Post = (message, transfer) =>
  parentPort!.postMessage(message, transfer);

parentPort.on("message", (message: FFMessage) => {
  // handleMessage() replies with an ERROR message for its own failures. This
  // covers postMessage() itself throwing (for example a closed port).
  handleMessage(message, createCore, post).catch((e: unknown) => {
    console.error("ffmpeg.wasm worker failed to report a message:", e);
  });
});
