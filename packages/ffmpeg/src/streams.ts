// Worker side of createOutputStream(), shared by both workers.
import type { FFmpegCoreJspiModule, FFmpegCoreModule } from "@project516/ffmpeg-wasm-types";
import { FFMessageType } from "./const.js";
import type { FFMessageOutputStreamData, OK } from "./types.js";

// FFmpeg writes 32 KB at a time.
const CHUNK_SIZE = 64 * 1024;
// A slow encoder takes long to fill a chunk, so a write after this long sends
// what there is. The first write is sent at once.
const MAX_DELAY_MS = 200;
// A pipe. FFmpeg does not try to seek in one, so a muxer that needs to seek
// fails with a message instead of writing a broken file.
const FIFO_MODE = 0o10222;

export type PostStream = (
  message: { id: number; type: FFMessageType; data: Uint8Array | string | null },
  transfer: ArrayBuffer[]
) => void;

// Ends the stream of an output that is still open, by streamId.
const outputs = new Map<number, (error?: string) => void>();

export const createOutputStream = (
  core: FFmpegCoreModule | FFmpegCoreJspiModule,
  { path, streamId }: FFMessageOutputStreamData,
  post: PostStream
): OK => {
  // A character device, so that opening it with O_TRUNC works.
  const node = core.FS.mkdev(path, 0o222, 0);
  const { getattr } = node.node_ops;
  node.node_ops = {
    ...node.node_ops,
    getattr: (n) => ({ ...getattr(n), mode: FIFO_MODE }),
  };

  let chunk = new Uint8Array(CHUNK_SIZE);
  let used = 0;
  let sentAt = 0;
  const send = (data: Uint8Array | string | null) =>
    post(
      { id: streamId, type: FFMessageType.STREAM, data },
      data instanceof Uint8Array ? [data.buffer as ArrayBuffer] : []
    );
  const flush = () => {
    if (!used) return;
    if (used < CHUNK_SIZE) {
      send(chunk.slice(0, used));
    } else {
      send(chunk);
      chunk = new Uint8Array(CHUNK_SIZE);
    }
    used = 0;
    sentAt = Date.now();
  };
  const end = (error?: string) => {
    if (!outputs.delete(streamId)) return;
    try {
      // The path may name another file by now.
      if (core.FS.lookupPath(path).node === node) core.FS.unlink(path);
    } catch {
      // Already deleted.
    }
    send(error ?? null);
  };
  outputs.set(streamId, (error) =>
    end(error ?? `FFmpeg did not finish writing ${path}`)
  );

  node.stream_ops = {
    close: () => {
      flush();
      end();
    },
    write: (_stream, buffer, offset, length) => {
      // The heap may be shared memory, which cannot be transferred.
      const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length);
      for (let done = 0; done < length; ) {
        const part = bytes.subarray(done, done + CHUNK_SIZE - used);
        chunk.set(part, used);
        used += part.length;
        done += part.length;
        if (used === CHUNK_SIZE) flush();
      }
      if (Date.now() - sentAt >= MAX_DELAY_MS) flush();
      return length;
    },
  };
  return true;
};

export const closeOutputStream = (streamId: number): OK => {
  outputs.get(streamId)?.();
  return true;
};

/** Run after each command: what it left open will not be written. */
export const failOutputStreams = (): void => {
  for (const fail of [...outputs.values()]) fail();
};
