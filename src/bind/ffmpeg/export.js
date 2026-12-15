const EXPORTED_FUNCTIONS = ["_ffmpeg", "_malloc", "_free", "_ffprobe"];

// The st core's pthread shim (src/pthread-fiber) must be told when a new
// top-level call starts. The mt core has no shim and no such symbol.
// FFMPEG_ST is set for the st build only (see the Dockerfile ARG).
if (process.env.FFMPEG_ST) EXPORTED_FUNCTIONS.push("_pfiber_begin_call");

// Called from bind.js to start a thread of the JSPI build on its own stack.
if (process.env.FFMPEG_JSPI) EXPORTED_FUNCTIONS.push("_pfiber_enter");

console.log(EXPORTED_FUNCTIONS.join(","));
