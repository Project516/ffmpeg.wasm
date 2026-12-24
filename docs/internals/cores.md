# Cores

FFmpeg's CLI (fftools) runs a threaded scheduler, `fftools/ffmpeg_sched.c`,
that starts a pthread for every demuxer, decoder, filtergraph, encoder and
muxer. Each core gives it threads in a different way.

- **mt**: real pthreads on Web Workers. Needs `SharedArrayBuffer`, so the page
  must be cross-origin isolated.
- **st**: no `SharedArrayBuffer`, so no real threads. `src/pthread-fiber`
  replaces the pthread calls fftools and libavutil make with a cooperative
  scheduler on Emscripten fibers. Only one fiber runs at a time, and control
  passes only at a blocking call such as a mutex, condition wait or join. The
  build reaches the shim through `-Wl,--wrap` in `build/ffmpeg-wasm.sh`, so
  FFmpeg's sources do not change for it.
- **jspi**: the same shim built with `PFIBER_JSPI`. A switch suspends the wasm
  stack with JSPI instead of unwinding it with Asyncify, so the wasm is smaller
  and faster, but the runtime must support JSPI. The wrapper loads it by
  default where JSPI exists and falls back to st.

All three build the same FFmpeg release. The `Dockerfile` keeps separate
`FFMPEG_VERSION_ST` and `FFMPEG_VERSION_MT` pins so a future upgrade can move
one core first.

## WebCodecs

`src/webcodecs` wraps the browser's codecs as FFmpeg codecs, in the JSPI core
only, because waiting for them has to suspend the wasm stack.

- A wait suspends the calling fiber's stack, and the shim still counts that
  fiber as running, so no other thread runs meanwhile. Codec callbacks therefore
  only queue data in JavaScript and never call into wasm. Apart from opening,
  the codecs wait only when a queue is full or draining.
- After each wait the codec yields, so that fftools' main thread can stop the
  command at its timeout.
- The wait is a real task, unlike a thread switch. Messages to the worker are
  handled during it.
- Firefox moves a decoder on only between tasks of the thread that owns it, so
  on the core's thread it stalls while wasm runs. Each decoder therefore has a
  worker. Its source is the text of a function, so that the core stays one
  file, and the same function runs in the core's thread where a `blob:` worker
  is not allowed. Encoders do not need this: theirs ran only a little faster in
  a worker.
- A browser decoder is closed after an error. fftools would go on asking it
  for frames, so the patch makes any error from these decoders end the command.
- Browsers drop or guess colour tags. FFmpeg's metadata filters write them into
  the encoded stream instead.
- The patch keeps the codecs out of FFmpeg's lookup by codec ID. Registering
  them last is not enough: there is no other AV1 encoder for them to follow.
- What a browser does is not what the specification suggests. Firefox ignores
  the plane layout of a new `VideoFrame`, decodes to RGB, and its H.264 encoder
  reorders frames. Test a change in Firefox and in a browser with H.264, which
  Playwright's Chromium does not have.

## The mt core's worker pool

`load()` waits for the pool's workers to start, and on a few CPUs they compete
with compiling the wasm, so a large pool is most of the startup time.

A browser cannot create a worker while `exec()` blocks its parent thread, so
the pool there has to hold every thread a command needs before it starts. Not
waiting for the pool (`PTHREAD_POOL_DELAY_LOAD`) hangs for the same reason.

Emscripten creates missing workers on demand in Node.js, even with
`PTHREAD_POOL_SIZE_STRICT=2`, so the pool there starts small. It does not start
empty: a worker script that fails to load then fails `load()` instead of
hanging `exec()`.

## Traps in the shim

The comments in `src/pthread-fiber/pthread_fiber.c` record each of these next
to the code that handles it. Read them before changing stack sizes, the region
layout or the idle wait.

- Every fiber stack must be 16-byte aligned. `malloc` only guarantees 8, and
  an 8-aligned stack made musl's `__stdio_write` loop forever on a zero-length
  write. It looked like a heap-layout bug that came and went with unrelated
  changes.
- An Asyncify stack that is too small does not fault. The unwind writes past
  its end and the damage shows up later somewhere unrelated.
- `emscripten_sleep()` does not work inside a fiber, so the idle wait spins on
  the clock until a deadline.
