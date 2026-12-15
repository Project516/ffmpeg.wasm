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
