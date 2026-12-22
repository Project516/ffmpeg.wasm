# Debugging a hang in a core

A core stuck in a native loop never returns to JS, so nothing on the same
thread can sample it, and log markers only narrow it down slowly.

On the st and jspi cores, start with `-loglevel debug`. The thread shim then
reports every fiber's state when no switch happens for 5 seconds, or when
switches come very fast. Both also happen in healthy runs, so a report is a
hint. A deadlock always aborts with a message, at any log level.

To read the stuck call, use another thread:

1. Link the core with `--profiling-funcs`, so wasm functions keep their names
   in stack traces.
2. In Node.js, start a `worker_threads` Worker that attaches to the main
   thread's inspector with `inspector.Session.connectToMainThread()`.
3. From the worker, run the CPU profiler to see which functions spin, then
   send `Debugger.pause` and read the paused frame's arguments.

The arguments usually show the bad value directly. This is how the fiber
stack alignment bug in [cores.md](../internals/cores.md) was found.

CI's test jobs have a `timeout-minutes` limit for the same reason: a core
spinning natively cannot be interrupted, and `mocha --exit` only helps when
it gets control back.
