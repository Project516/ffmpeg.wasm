// Node.js entry point, selected by the "node" condition in package.json.
// classes.ts must keep the literal `new Worker(new URL(...), ...)` in load():
// webpack detects the worker entry from that exact shape. So FFmpeg below
// installs a `worker_threads` adapter as the global `Worker` only during
// load()'s synchronous setup.
import { Worker as NodeWorker } from "node:worker_threads";
import { FFmpeg as FFmpegBase } from "./classes.js";
import type { FFMessageLoadConfig } from "./types.js";

// classes.ts only reads `.data` and `.message` from the browser events.
type MinimalMessageEvent = { data: unknown };
type MinimalErrorEvent = { message: string };

class NodeWorkerAdapter {
  #worker: NodeWorker;
  #terminated = false;
  onmessage: ((event: MinimalMessageEvent) => void) | null = null;
  onerror: ((event: MinimalErrorEvent) => void) | null = null;

  // The URL and WorkerOptions classes.ts passes are ignored: `classWorkerURL`
  // is browser-only, so Node always runs the worker-node-entry.mjs next to
  // this file.
  constructor() {
    const entryURL = new URL("./worker-node-entry.mjs", import.meta.url);
    this.#worker = new NodeWorker(entryURL);
    this.#worker.on("message", (data: unknown) => {
      this.onmessage?.({ data });
    });
    this.#worker.on("error", (error: Error) => {
      if (this.#terminated) return;
      this.onerror?.({ message: error.message });
    });
    // fftools calls the C library's exit() directly on some error paths,
    // which kills the worker thread and is reported as "exit", not "error".
    // Without this, load()/exec() would hang waiting for a reply.
    //
    // worker_threads can also report a non-zero exit after terminate() has
    // resolved. #terminated drops that stale event, which would otherwise
    // reach classes.ts's onerror and kill a newer worker.
    this.#worker.on("exit", (code: number) => {
      if (this.#terminated) return;
      if (code !== 0) {
        this.onerror?.({
          message: `the Node worker exited with code ${code}`,
        });
      }
    });
  }

  postMessage(message: unknown, transfer?: Transferable[]): void {
    // Only ArrayBuffer is sent. Drop DOM-only transferables, which
    // worker_threads does not accept.
    const transferList = transfer?.filter(
      (t): t is ArrayBuffer => t instanceof ArrayBuffer
    );
    this.#worker.postMessage(message, transferList);
  }

  terminate(): void {
    // See the exit listener above.
    this.#terminated = true;
    // Not awaited. Log a failed shutdown instead of leaving an unhandled
    // rejection.
    this.#worker.terminate().catch((e: unknown) => {
      console.error("ffmpeg.wasm: failed to terminate the Node worker:", e);
    });
  }
}

type GlobalWithWorker = Omit<typeof globalThis, "Worker"> & {
  Worker?: unknown;
};

export class FFmpeg extends FFmpegBase {
  constructor() {
    super();
    const baseLoad = this.load;
    // classes.ts's load() constructs the worker synchronously, so the
    // install, construct and restore below cannot interleave across calls.
    // Move this window if load() ever awaits before constructing the worker.
    this.load = ((
      config?: FFMessageLoadConfig,
      options?: Parameters<typeof baseLoad>[1]
    ) => {
      const global = globalThis as GlobalWithWorker;
      const hadWorker = "Worker" in global;
      const previousWorker = global.Worker;
      global.Worker = NodeWorkerAdapter;
      try {
        return baseLoad(config, options);
      } finally {
        if (hadWorker) {
          global.Worker = previousWorker;
        } else {
          delete global.Worker;
        }
      }
    });
  }
}

export * from "./types.js";
export * from "./const.js";
export * from "./helpers.js";
