/**
 * Constants
 */

const NULL = 0;
const SIZE_I32 = Uint32Array.BYTES_PER_ELEMENT;
const DEFAULT_ARGS = ["./ffmpeg", "-nostdin", "-y"];
const DEFAULT_ARGS_FFPROBE = ["./ffprobe"];

Module["DEFAULT_ARGS"] = DEFAULT_ARGS;
Module["DEFAULT_ARGS_FFPROBE"] = DEFAULT_ARGS_FFPROBE;

/**
 * Variables
 */

Module["ret"] = -1;
// The patched fftools reads Module.timeout. A set abort flag reads as a
// timeout of 0, and a flag with no timeout reads as a huge one so ffmpeg polls
// finely enough to see the flag.
const NO_TIMEOUT = -1;
const POLL_ONLY_TIMEOUT = 2 ** 31 - 1;
let timeoutMs = NO_TIMEOUT;
let running = false;
let abortFlag = null;
Object.defineProperty(Module, "timeout", {
  get() {
    if (abortFlag && Atomics.load(abortFlag, 0) !== 0) return 0;
    if (abortFlag && timeoutMs === NO_TIMEOUT) return POLL_ONLY_TIMEOUT;
    return timeoutMs;
  },
  set(value) {
    timeoutMs = value;
  },
});
Module["logger"] = () => {};
Module["progress"] = () => {};

/*
 * Emscripten calls Module.onAbort synchronously, before throwing the
 * exception that unwinds the call. Module.logger (fed by av_log) is a no-op
 * unless a caller sets one, so without this the reason for an abort (e.g. a
 * failed av_assert0) is invisible. Always goes to console.error.
 */
Module["onAbort"] = (what) => {
  try {
    console.error("[ffmpeg.wasm] onAbort:", what);
  } catch {
    // a diagnostic hook must not throw
  }
};

/**
 * Functions
 */

function stringToPtr(value) {
  // Without this a number becomes an empty argument.
  const str = String(value);
  const len = Module["lengthBytesUTF8"](str) + 1;
  const ptr = Module["_malloc"](len);
  Module["stringToUTF8"](str, ptr, len);

  return ptr;
}

function stringsToPtr(strs) {
  const len = strs.length;
  // argv[argc] must be NULL: fftools reads it after a trailing option.
  const ptr = Module["_malloc"]((len + 1) * SIZE_I32);
  for (let i = 0; i < len; i++) {
    Module["setValue"](ptr + SIZE_I32 * i, stringToPtr(strs[i]), "i32");
  }
  Module["setValue"](ptr + SIZE_I32 * len, NULL, "i32");

  return ptr;
}

function print(message) {
  Module["logger"]({ type: "stdout", message });
}

function printErr(message) {
  if (!message.startsWith("Aborted(native code called abort())"))
    Module["logger"]({ type: "stderr", message });
}

function freeArgs(argc, argvPtr) {
  for (let i = 0; i < argc; i++) {
    Module["_free"](Module["getValue"](argvPtr + SIZE_I32 * i, "i32"));
  }
  Module["_free"](argvPtr);
}

/**
 * ffmpeg and ffprobe finish by calling exit(), which Emscripten implements by
 * throwing. That unwinds the JavaScript frames but not the WebAssembly stack,
 * so the stack pointer stays wherever the C code left it and every call
 * permanently consumes a little more stack. Saving it before the call and
 * restoring it in a `finally` is what Emscripten's own invoke_* helpers do
 * (ffmpegwasm/ffmpeg.wasm#943).
 *
 * The argv strings and pointer array built by stringsToPtr() are a second,
 * independent leak: repeated exec()/ffprobe() calls exhaust the heap unless
 * they are freed.
 *
 * Everything that can fail is inside the try so the stack is always put back.
 * stringsToPtr() can throw on an out-of-memory heap and the st core's
 * pfiber_begin_call() can abort; outside the try either one skips
 * stackRestore() and every later call starts from a corrupted stack.
 */
function runCommand(fn, args) {
  if (running) throw new Error("ffmpeg-core runs one command at a time");
  running = true;
  const argc = args.length;
  const sp = stackSave();
  let argvPtr = 0;
  const cleanUp = () => {
    running = false;
    // Browser codecs outlive a command that ended without closing them.
    Module["webcodecs"]?.closeAll();
    if (argvPtr) freeArgs(argc, argvPtr);
    stackRestore(sp);
  };
  let call;
  try {
    argvPtr = stringsToPtr(args);
    // st core only, see src/pthread-fiber. stackSave()/stackRestore() above
    // moves the captured stack pointer per call, so without this the second
    // exec() runs on a context left over from the first and never returns.
    Module["_pfiber_begin_call"]?.();
    call = Module[fn](argc, argvPtr);
  } catch (e) {
    cleanUp();
    // What Emscripten throws here on the multithread core when a thread traps.
    if (e === "unwind") throw new WebAssembly.RuntimeError("a thread crashed");
    throw e;
  }
  if (!(call instanceof Promise)) {
    cleanUp();
    return Module["ret"];
  }
  // The JSPI core: a Promise, and a thread that aborts rejects its own promise
  // instead of the one for the command.
  const threadFailed = new Promise((_, reject) => {
    Module["pfiberFail"] = reject;
  });
  // Read ret in the same step as cleanUp(), which lets the next command start.
  return Promise.race([call, threadFailed]).then(
    () => (cleanUp(), Module["ret"]),
    (e) => {
      cleanUp();
      throw e;
    }
  );
}

function exec(..._args) {
  return runCommand("_ffmpeg", [...Module["DEFAULT_ARGS"], ..._args]);
}

function ffprobe(..._args) {
  return runCommand("_ffprobe", [...Module["DEFAULT_ARGS_FFPROBE"], ..._args]);
}

/**
 * The JSPI core runs each thread of src/pthread-fiber as a suspended wasm
 * stack. A thread suspends on a promise that pfiberRun() resolves from a later
 * task, once the stack that queued it has suspended or returned. A new thread
 * starts as its own promising export on its own C stack.
 */
const pfiberResolvers = new Map();

function pfiberRun(next, start, top) {
  queueMicrotask(() => {
    if (start) {
      stackRestore(top);
      Module["_pfiber_enter"](next).catch((e) => Module["pfiberFail"]?.(e));
    } else {
      pfiberResolvers.get(next)();
    }
  });
}

async function pfiberSwitch(self, next, start, top) {
  const sp = stackSave();
  const resumed = new Promise((resolve) => pfiberResolvers.set(self, resolve));
  pfiberRun(next, start, top);
  await resumed;
  pfiberResolvers.delete(self);
  stackRestore(sp);
}

function setLogger(logger) {
  Module["logger"] = logger;
}

function setExecTimeout(timeout) {
  Module["timeout"] = timeout;
}

function setAbortFlag(flag) {
  abortFlag = flag;
}

function setProgress(handler) {
  Module["progress"] = handler;
}

function receiveProgress(progress, time) {
  Module["progress"]({ progress, time });
}

function reset() {
  Module["ret"] = -1;
  Module["timeout"] = -1;
  abortFlag = null;
}

/**
 * When ffmpeg-core.js and ffmpeg-core.wasm are served from different
 * locations (e.g. a Blob URL for the JS, a CDN URL for the wasm), Emscripten
 * has no way to know the custom wasm URL on its own.
 *
 * The workaround passes wasmURL through mainScriptUrlOrBlob, as a base64 hash
 * fragment. ex:
 *
 *   http://example.com/ffmpeg-core.js#{btoa(JSON.stringify({"wasmURL": "..."}))}
 *
 * _locateFile extracts the custom URL. emsdk >= 3.1.68 folds the pthread
 * worker into the core script, so there is no separate worker.js to locate.
 */
function _locateFile(path, prefix) {
  const mainScriptUrlOrBlob = Module["mainScriptUrlOrBlob"];
  const hashAt = mainScriptUrlOrBlob ? mainScriptUrlOrBlob.lastIndexOf("#") : -1;
  if (hashAt >= 0 && path.endsWith(".wasm")) {
    const { wasmURL } = JSON.parse(atob(mainScriptUrlOrBlob.slice(hashAt + 1)));
    if (wasmURL) return wasmURL;
  }
  return prefix + path;
}

/**
 * Emscripten grows an in-memory file by an eighth at a time once it is over
 * 1 MB, and copies the whole file each time. Written front to back, that copies
 * a large output about nine times. Doubling copies it about once. The unused
 * end of the buffer is never touched, so it takes address space but no memory.
 */
const MAX_FILE_GROWTH = 2 ** 30;
function growFilesByDoubling() {
  const expand = MEMFS.expandFileStorage;
  MEMFS.expandFileStorage = (node, size) => {
    const capacity = node.contents.length;
    const step = Math.min(capacity, MAX_FILE_GROWTH);
    expand(node, size > capacity ? Math.max(size, capacity + step) : size);
  };
}

Module["preRun"] = [Module["preRun"] ?? []].flat().concat(growFilesByDoubling);

Module["print"] = print;
Module["printErr"] = printErr;
Module["locateFile"] = _locateFile;

Module["pfiberRun"] = pfiberRun;
Module["pfiberSwitch"] = pfiberSwitch;
Module["exec"] = exec;
Module["ffprobe"] = ffprobe;
Module["setLogger"] = setLogger;
Module["setTimeout"] = setExecTimeout;
Module["setAbortFlag"] = setAbortFlag;
Module["setProgress"] = setProgress;
Module["reset"] = reset;
Module["receiveProgress"] = receiveProgress;
