// Passed to emcc with --js-library. Only the multithread core has workers.
#if PTHREADS
addToLibrary({
  // A thread joined by another thread goes back to the pool through a message,
  // which the main thread cannot read while exec() blocks it. Proxied calls run
  // while it waits.
  _emscripten_thread_cleanup__deps: ["$cleanupThread", "$checkIsolation"],
  _emscripten_thread_cleanup__proxy: "async",
  _emscripten_thread_cleanup: (thread) => cleanupThread(thread),

  // Without isolation the page cannot share memory with the thread workers, and
  // loading would wait for them forever.
  $checkIsolation__postset: "checkIsolation();",
  $checkIsolation: () => {
    if (!ENVIRONMENT_IS_NODE && !globalThis.crossOriginIsolated) {
      throw new Error(
        "the multithread core needs a cross-origin isolated page (COOP and COEP headers)"
      );
    }
  },
});
#endif
