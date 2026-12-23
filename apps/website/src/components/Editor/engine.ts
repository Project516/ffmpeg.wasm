import type { FFmpeg, ProbeResult } from "@project516/ffmpeg-wasm";
import coreSizes from "@site/src/data/core-sizes.json";
import {
  CORE_JSPI_URL,
  CORE_URL,
  supportsJSPI,
} from "@site/src/components/Playground/const";
import type { Media, Plan } from "./args";

const MOUNT = "/editor";

export class ExportError extends Error {
  constructor(message: string, readonly log: string) {
    super(message);
  }
}

const CORES = {
  "core-jspi": CORE_JSPI_URL,
  core: CORE_URL,
};

// load() reports no progress, so fetch the wasm file here and hand it over.
// The HTTP cache cannot be relied on to keep a file this big.
const download = async (
  core: keyof typeof CORES,
  signal: AbortSignal,
  onProgress: (fraction: number) => void
) => {
  const url = CORES[core].replace(/\.js$/, ".wasm");
  const size = coreSizes[core]["ffmpeg-core.wasm"];
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks, { type: "application/wasm" });
    chunks.push(value);
    received += value.byteLength;
    onProgress(Math.min(1, received / size));
  }
};

/** The first line of the log that says what went wrong. */
const reasonIn = (lines: string[]): string =>
  lines.find(
    (line) =>
      /invalid|unsupported|unable|failed|error|no such|not (found|supported)|out of memory/i.test(line) &&
      // Indented lines are the banner and stream details. The others named
      // here only repeat that something else failed.
      !/^\s|Task finished|Terminating thread|Conversion failed|Nothing was written/.test(line)
  ) ?? lines[lines.length - 1] ?? "";

/** One ffmpeg worker with the current file mounted, never copied, into it. */
export class Engine {
  private ffmpeg: FFmpeg | null = null;
  private starting: Promise<FFmpeg> | null = null;
  private abort = new AbortController();
  private mounted: File | null = null;
  private loaded = false;
  private running: Promise<unknown> = Promise.resolve();

  /** `onDownload` is called while the core downloads. */
  load(onDownload: (fraction: number) => void = () => {}): Promise<FFmpeg> {
    // A crash terminates the worker and clears `loaded`.
    const crashed = this.loaded && !this.ffmpeg.loaded;
    if (this.starting && !crashed) return this.starting;
    this.reset();
    const { signal } = this.abort;
    const start = async (core: keyof typeof CORES) => {
      const [{ FFmpeg }, wasm] = await Promise.all([
        import("@project516/ffmpeg-wasm"),
        download(core, signal, onDownload),
      ]);
      signal.throwIfAborted();
      const ffmpeg = new FFmpeg();
      this.ffmpeg = ffmpeg;
      const wasmURL = URL.createObjectURL(wasm);
      try {
        await ffmpeg.load({ coreURL: CORES[core], wasmURL }, { signal });
      } finally {
        URL.revokeObjectURL(wasmURL);
      }
      this.loaded = true;
      return ffmpeg;
    };
    const startAny = async () => {
      if (!supportsJSPI()) return start("core");
      try {
        return await start("core-jspi");
      } catch (error) {
        if (signal.aborted) throw error;
        // Same fallback as the library's default load().
        this.ffmpeg?.terminate();
        return start("core");
      }
    };
    const starting = startAny().catch((error) => {
      if (this.starting === starting) this.reset();
      throw error;
    });
    this.starting = starting;
    return starting;
  }

  /** Stops whatever is running. The next call loads a new core. */
  reset() {
    this.abort.abort();
    this.abort = new AbortController();
    this.ffmpeg?.terminate();
    this.ffmpeg = null;
    this.starting = null;
    this.mounted = null;
    this.loaded = false;
  }

  private async mount(file: File) {
    const ffmpeg = await this.load();
    // Only the extension of the user's name reaches the command line.
    const name = `input${/\.[a-z0-9]{1,8}$/i.exec(file.name)?.[0] ?? ""}`;
    if (this.mounted !== file) {
      const { FFFSType } = await import("@project516/ffmpeg-wasm");
      if (this.mounted) await ffmpeg.unmount(MOUNT);
      else await ffmpeg.createDir(MOUNT);
      await ffmpeg.mount(FFFSType.WORKERFS, { blobs: [{ name, data: file }] }, MOUNT);
      this.mounted = file;
    }
    return { ffmpeg, input: `${MOUNT}/${name}` };
  }

  async probe(file: File): Promise<{ media: Media; info: ProbeResult }> {
    const ffmpeg = await this.load();
    const { probe } = await import("@project516/ffmpeg-wasm");
    const info = await probe(ffmpeg, file);
    const video = info.streams.find(
      (s) =>
        s.codec_type === "video" &&
        !(s.disposition as { attached_pic?: number } | undefined)?.attached_pic
    );
    const audio = info.streams.find((s) => s.codec_type === "audio");
    if (!video && !audio) throw new Error("It has no video or audio stream.");
    const rotation = (video?.side_data_list as { rotation?: number }[] | undefined)?.find(
      (data) => data.rotation !== undefined
    )?.rotation;
    const sideways = Math.abs(rotation ?? 0) % 180 === 90;
    return {
      info,
      media: {
        duration: Number(info.format.duration) || 0,
        bytes: file.size,
        video: video && {
          index: video.index,
          codec: video.codec_name,
          width: sideways ? video.height : video.width,
          height: sideways ? video.width : video.height,
        },
        audio: audio && {
          codec: audio.codec_name,
          sampleRate: Number(audio.sample_rate) || 48000,
          channels: audio.channels || 2,
        },
      },
    };
  }

  /**
   * Runs the plan on the file and returns the output. `length` is the output's
   * duration in seconds, which the progress fraction is measured against.
   * Runs take turns, because a preview and an export can share an output name.
   */
  run(...args: Parameters<Engine["runNow"]>): ReturnType<Engine["runNow"]> {
    const { signal } = this.abort;
    const turn = this.running.then(() => {
      signal.throwIfAborted();
      return this.runNow(...args);
    });
    this.running = turn.catch(() => {});
    return turn;
  }

  private async runNow(
    file: File,
    plan: (input: string, output: string) => Plan,
    extension: string,
    length: number,
    onProgress: (fraction: number) => void
  ) {
    const { ffmpeg, input } = await this.mount(file);
    const output = `/output.${extension}`;
    const log: string[] = [];
    const onLog = ({ message }: { message: string }) => {
      log.push(message);
      if (log.length > 40) log.shift();
    };
    let step = 0;
    let steps = 1;
    // `time` is the output position in microseconds.
    const onTime = ({ time }: { time: number }) => {
      const done = length ? Math.min(1, Math.max(0, time / 1e6 / length)) : 0;
      onProgress((step + done) / steps);
    };
    ffmpeg.on("log", onLog);
    ffmpeg.on("progress", onTime);
    try {
      const attempt = async ({ commands }: Plan) => {
        steps = commands.length;
        for (step = 0; step < steps; step++) {
          const code = await ffmpeg.exec(commands[step]);
          if (code !== 0) return code;
        }
        return 0;
      };
      let used = plan(input, output);
      const start = performance.now();
      let code = await attempt(used);
      // The muxer rejects a stream its container cannot hold. Encode then.
      if (code !== 0 && used.fallback) {
        used = used.fallback();
        log.length = 0;
        code = await attempt(used);
      }
      const seconds = (performance.now() - start) / 1000;
      if (code !== 0) throw new ExportError(reasonIn(log), log.join("\n"));
      const data = (await ffmpeg.readFile(output)) as Uint8Array<ArrayBuffer>;
      // ffmpeg exits with 0 when a trim leaves nothing to write.
      if (!data.byteLength) throw new ExportError("The output is empty.", log.join("\n"));
      return { data, seconds, copy: used.copy };
    } finally {
      ffmpeg.off("log", onLog);
      ffmpeg.off("progress", onTime);
      // These fail harmlessly if the file was never made or the worker is gone.
      await ffmpeg.deleteFile(output).catch(() => {});
      await ffmpeg.deleteFile(`${output}.palette.png`).catch(() => {});
    }
  }
}
