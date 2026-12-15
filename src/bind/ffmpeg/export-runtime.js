const EXPORTED_RUNTIME_METHODS = [
  "FS",
  "MEMFS",
  "WORKERFS",
  "setValue",
  "getValue",
  "UTF8ToString",
  "lengthBytesUTF8",
  "stringToUTF8",
  // Exported for tests that assert exec()/ffprobe() restore the wasm stack.
  // bind.js has them in scope already.
  "stackSave",
  "stackRestore",
];

console.log(EXPORTED_RUNTIME_METHODS.join(","));
