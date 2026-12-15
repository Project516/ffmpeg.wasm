# Performance

ffmpeg.wasm is FFmpeg compiled to WebAssembly, so it is slower than native
FFmpeg, even with the multithread core. The CI benchmark measures the gap on
a few fixed transcodes. Its numbers are on
[FATE and benchmark results](./results.md), and
[FATE and benchmarks](./fate-and-benchmarks.md) explains how they are
produced. The benchmark runs in Node.js on a GitHub Actions runner, not in a
browser, so browser results will differ.

The `vp8-720p-to-mp4` case is the one closest to real work: `ffmpeg -i
input.webm output.mp4` on 10 seconds of 720p VP8. The other cases transcode a
1 second clip, so startup is a large part of their time.

## Which core to use

The multithread core pays a fixed cost on every run: it starts a pool of
worker threads and reserves 1 GB of memory before it does any work. On a long
transcode that cost is small and the threads win. On a short job it is most of
the time, and a single-thread core is faster. The per-case numbers on
[FATE and benchmark results](./results.md) show both.

Use a single-thread core for remuxing (`-c copy`), probing, short clips,
low-memory devices, and pages that are not cross-origin isolated. Prefer the
JSPI core where the runtime supports it: it is faster and uses less memory
than the Asyncify core. Use the multithread core to re-encode longer video on
machines with spare cores and memory.
