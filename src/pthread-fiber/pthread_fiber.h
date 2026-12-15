#ifndef PTHREAD_FIBER_H
#define PTHREAD_FIBER_H

/*
 * Cooperative pthread_* shim for the st (single-thread, no SharedArrayBuffer)
 * ffmpeg.wasm core. FFmpeg n9's fftools scheduler (fftools/ffmpeg_sched.c)
 * pthread_creates a thread per demuxer/decoder/filtergraph/encoder/muxer.
 * Without SharedArrayBuffer there is no real concurrency, so this implements
 * the pthread_create/join/mutex/cond subset that fftools and libav* need on
 * Emscripten fibers (see pthread_fiber.c). Every "thread" is a fiber, and
 * only one runs C code at a time.
 *
 * FFmpeg does not include this header. Linking with `-Wl,--wrap=pthread_create`
 * (one flag per symbol, see build/ffmpeg-wasm.sh) redirects each pthread_*
 * reference to the __wrap_* functions in pthread_fiber.c, so FFmpeg keeps
 * the system <pthread.h>.
 */

#endif /* PTHREAD_FIBER_H */
