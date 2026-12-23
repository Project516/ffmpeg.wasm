// Worker side of linkURL(), shared by both workers.
import type { FFmpegCoreJspiModule, FFmpegCoreModule } from "@project516/ffmpeg-wasm-types";
import type { FFMessageLinkURLData, OK } from "./types.js";

const BLOCK_SIZE = 1024 * 1024;
// Kept per file, so seeking back and forth does not fetch again.
const MAX_BLOCKS = 4;
const FILE_MODE = 0o100444;
const EINVAL = 28;
const EIO = 29;

const range = (block: number) =>
  `bytes=${block * BLOCK_SIZE}-${(block + 1) * BLOCK_SIZE - 1}`;

export const linkURL = async (
  core: FFmpegCoreModule | FFmpegCoreJspiModule,
  { path, url }: FFMessageLinkURLData
): Promise<OK> => {
  // FFmpeg reads synchronously, and only a browser worker can fetch that way.
  if (typeof XMLHttpRequest === "undefined") {
    throw new Error("linkURL() only works in browsers");
  }
  // fetch() for the first block: it can be cancelled if the server sends the
  // whole file.
  const response = await fetch(url, { headers: { Range: range(0) } }).catch(
    (cause: unknown) => {
      throw new Error(
        `linkURL(): could not fetch ${url} (network error, or CORS does not allow it)`,
        { cause }
      );
    }
  );
  const contentRange = response.headers.get("Content-Range") ?? "";
  const size = Number(/^bytes 0-\d+\/(\d+)$/.exec(contentRange)?.[1]);
  if (response.status !== 206 || !Number.isSafeInteger(size)) {
    await response.body?.cancel();
    throw new Error(
      response.status === 206
        ? `linkURL(): cannot read the size of ${url}. The server has to send Content-Range, and list it in Access-Control-Expose-Headers for another origin`
        : response.ok
          ? `linkURL(): ${url} does not support range requests`
          : `linkURL(): ${url} answered ${response.status}`
    );
  }

  const first = new Uint8Array(await response.arrayBuffer());
  if (first.length !== Math.min(BLOCK_SIZE, size)) {
    throw new Error(
      `linkURL(): ${url} sent ${first.length} bytes for ${range(0)} of ${size}`
    );
  }

  // Least recently used first.
  const blocks = new Map([[0, first]]);
  const getBlock = (index: number): Uint8Array => {
    let block = blocks.get(index);
    if (block) {
      blocks.delete(index);
    } else {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", url, false);
      xhr.responseType = "arraybuffer";
      xhr.setRequestHeader("Range", range(index));
      xhr.send();
      block = new Uint8Array((xhr.response as ArrayBuffer | null) ?? new ArrayBuffer(0));
      const expected = Math.min(BLOCK_SIZE, size - index * BLOCK_SIZE);
      if (xhr.status !== 206 || block.length !== expected) {
        throw new Error(`status ${xhr.status}, ${block.length} bytes`);
      }
      if (blocks.size === MAX_BLOCKS) {
        blocks.delete(blocks.keys().next().value!);
      }
    }
    blocks.set(index, block);
    return block;
  };

  const node = core.FS.mkdev(path, 0o444, 0);
  const { getattr } = node.node_ops;
  node.node_ops = {
    ...node.node_ops,
    getattr: (n) => ({ ...getattr(n), mode: FILE_MODE, size }),
  };
  node.stream_ops = {
    llseek: (stream, offset, whence) => {
      const position =
        offset + (whence === 1 ? stream.position : whence === 2 ? size : 0);
      if (position < 0) throw new core.FS.ErrnoError(EINVAL);
      return position;
    },
    read: (_stream, buffer, offset, length, position) => {
      const end = Math.min(length, size - position);
      let done = 0;
      try {
        while (done < end) {
          const at = position + done;
          const start = at % BLOCK_SIZE;
          const part = getBlock((at - start) / BLOCK_SIZE).subarray(
            start,
            start + end - done
          );
          buffer.set(part, offset + done);
          done += part.length;
        }
      } catch (e) {
        console.error(`ffmpeg.wasm: failed to read ${url}:`, e);
        // Anything else thrown here would unwind through the core.
        throw new core.FS.ErrnoError(EIO);
      }
      return done;
    },
  };
  return true;
};
