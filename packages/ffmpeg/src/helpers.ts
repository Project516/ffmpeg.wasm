import type {
  ExtractFramesOptions,
  HelperOptions,
  MediaInput,
  ProbeResult,
  TranscodeOptions,
} from "@project516/ffmpeg-wasm-types";
import type { FFmpeg } from "./classes.js";
import { FFFSType, type Bytes, type LogEvent } from "./types.js";

export type {
  ExtractFramesOptions,
  HelperOptions,
  MediaInput,
  ProbeFormat,
  ProbeResult,
  ProbeStream,
  TranscodeOptions,
} from "@project516/ffmpeg-wasm-types";

/**
 * The part of {@link FFmpeg} the helpers use. Any loaded `FFmpeg`, including
 * the Node.js one, satisfies it.
 */
export type HelperFFmpeg = Pick<
  FFmpeg,
  | "exec"
  | "ffprobe"
  | "writeFile"
  | "readFile"
  | "deleteFile"
  | "createDir"
  | "deleteDir"
  | "listDir"
  | "on"
  | "off"
> &
  // Optional, so an object without them still works: inputs are then copied.
  Partial<Pick<FFmpeg, "mount" | "unmount">>;

const LOG_TAIL_LINES = 8;
const MOUNT_DIR = "mount";

let nextJob = 0;

const isNode = (): boolean =>
  typeof process !== "undefined" && process.versions?.node != null;

// getBuiltinModule instead of import("node:fs/promises"), which bundlers
// would try to resolve for the browser.
const readLocalFile = async (url: URL): Promise<Uint8Array> => {
  const fs = process.getBuiltinModule?.("node:fs/promises");
  if (!fs) {
    throw new Error(
      "reading a file: URL needs Node.js 20.16 or later; read the file yourself and pass a Uint8Array"
    );
  }
  return new Uint8Array(await fs.readFile(url));
};

const extensionOf = (name: string | undefined): string => {
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(name ?? "");
  return match ? `.${match[1].toLowerCase()}` : "";
};

const readInput = async (
  input: MediaInput,
  signal?: AbortSignal
): Promise<{ data: Uint8Array; ext: string }> => {
  if (input instanceof Uint8Array) {
    // writeFile() transfers the buffer to the worker, so hand it a copy.
    // slice() on a Node.js Buffer does not copy.
    return { data: new Uint8Array(input), ext: "" };
  }
  if (input instanceof URL) {
    if (input.protocol === "file:" && isNode()) {
      return { data: await readLocalFile(input), ext: extensionOf(input.pathname) };
    }
    const response = await fetch(input, { signal });
    if (!response.ok) {
      throw new Error(`could not fetch ${input.href}: HTTP ${response.status}`);
    }
    return {
      data: new Uint8Array(await response.arrayBuffer()),
      ext: extensionOf(input.pathname),
    };
  }
  if (typeof Blob !== "undefined" && input instanceof Blob) {
    return {
      data: new Uint8Array(await input.arrayBuffer()),
      ext: extensionOf((input as File).name),
    };
  }
  throw new TypeError("input must be a File, Blob, URL or Uint8Array");
};

/**
 * Mounts a File or Blob, which ffmpeg then reads in slices without a copy.
 * Resolves to the path, or to undefined when the input has to be copied.
 */
const mountInput = async (
  ffmpeg: HelperFFmpeg,
  input: MediaInput,
  dir: string,
  signal?: AbortSignal
): Promise<string | undefined> => {
  // Mounting WORKERFS under Node.js aborts the core.
  if (!ffmpeg.mount || !ffmpeg.unmount || isNode()) return;
  if (typeof Blob === "undefined" || !(input instanceof Blob)) return;
  const name = `input${extensionOf((input as File).name)}`;
  const mountPoint = `${dir}/${MOUNT_DIR}`;
  await ffmpeg.createDir(mountPoint, { signal });
  const mounted = await ffmpeg.mount(
    FFFSType.WORKERFS,
    { blobs: [{ name, data: input }] },
    mountPoint
  );
  // mount() takes no signal, so an abort during it would go unnoticed.
  signal?.throwIfAborted();
  return mounted ? `${mountPoint}/${name}` : undefined;
};

const positive = (name: string, value: number | undefined): void => {
  if (value !== undefined && !(Number.isFinite(value) && value > 0)) {
    throw new RangeError(`${name} must be a positive number`);
  }
};

const nonNegative = (name: string, value: number | undefined): void => {
  if (value !== undefined && !(Number.isFinite(value) && value >= 0)) {
    throw new RangeError(`${name} must be zero or more`);
  }
};

const scaleFilter = (
  width: number | undefined,
  height: number | undefined
): string[] => {
  positive("width", width);
  positive("height", height);
  if (width === undefined && height === undefined) return [];
  // -2 keeps the aspect ratio and rounds to an even size, which most
  // encoders need.
  return [`scale=${width ?? -2}:${height ?? -2}`];
};

interface Job {
  dir: string;
  inputPath: string;
  signal?: AbortSignal;
  timeout?: number;
}

/**
 * Puts the input into a private directory of the virtual file system, runs
 * `run`, and removes everything it left there, even when `run` throws.
 * Set `mount` when the command may stop before the end of the input. A mounted
 * file is read in small slices, which is slower than a copy when all of it is
 * read.
 */
const withJob = async <T>(
  ffmpeg: HelperFFmpeg,
  input: MediaInput,
  { signal, timeout }: HelperOptions,
  run: (job: Job) => Promise<T>,
  { mount = true } = {}
): Promise<T> => {
  positive("timeout", timeout);
  // The worker calls do not notice a signal that is already aborted.
  signal?.throwIfAborted();
  const dir = `/ffmpeg-wasm-job-${nextJob++}`;
  try {
    await ffmpeg.createDir(dir, { signal });
    let inputPath = mount ? await mountInput(ffmpeg, input, dir, signal) : undefined;
    if (!inputPath) {
      const { data, ext } = await readInput(input, signal);
      inputPath = `${dir}/input${ext}`;
      await ffmpeg.writeFile(inputPath, data, { signal });
    }
    return await run({ dir, inputPath, signal, timeout });
  } finally {
    await removeDir(ffmpeg, dir);
  }
};

const removeDir = async (ffmpeg: HelperFFmpeg, dir: string): Promise<void> => {
  try {
    for (const { name, isDir } of await ffmpeg.listDir(dir)) {
      if (name === "." || name === "..") continue;
      const path = `${dir}/${name}`;
      if (!isDir) {
        await ffmpeg.deleteFile(path);
      } else if (name === MOUNT_DIR) {
        // Rejects when mount() failed, so there is nothing to unmount.
        await ffmpeg.unmount?.(path).catch(() => {});
        await ffmpeg.deleteDir(path);
      }
    }
    await ffmpeg.deleteDir(dir);
  } catch {
    // The worker may be gone (terminate(), a crash); nothing is left to clean.
  }
};

/** Collects the last few log lines of `run`, for error messages. */
const withLogTail = async <T>(
  ffmpeg: HelperFFmpeg,
  run: (tail: string[]) => Promise<T>
): Promise<T> => {
  const tail: string[] = [];
  const onLog = ({ message }: LogEvent) => {
    tail.push(message);
    if (tail.length > LOG_TAIL_LINES) tail.shift();
  };
  ffmpeg.on("log", onLog);
  try {
    return await run(tail);
  } finally {
    ffmpeg.off("log", onLog);
  }
};

// Codecs a browser may have, by FFmpeg's name for the software encoder and by
// the output formats that use one by default.
const BROWSER_ENCODERS: Record<string, string> = {
  libx264: "h264",
  h264: "h264",
  libx265: "hevc",
  hevc: "hevc",
  "libvpx-vp9": "vp9",
  vp9: "vp9",
  av1: "av1",
};
const BROWSER_FORMATS: Record<string, string> = {
  mp4: "h264",
  m4v: "h264",
  mov: "h264",
  mkv: "h264",
  webm: "vp9",
};
const BROWSER_DECODERS = ["h264", "hevc", "vp9", "av1"];

interface CodecChoice {
  /** Options before the input. */
  input: string[];
  /** The video encoder, or undefined for the default one. */
  encoder?: string;
}

/**
 * The codec choices to try before the one the options ask for: decode and
 * encode in the browser, then only encode there. Empty when neither applies.
 */
const browserChoices = async (
  ffmpeg: HelperFFmpeg,
  { dir, inputPath, signal }: Job,
  { format, videoCodec, noVideo }: TranscodeOptions,
  timeout: number | undefined
): Promise<CodecChoice[]> => {
  const codec = videoCodec
    ? BROWSER_ENCODERS[videoCodec]
    : BROWSER_FORMATS[format.toLowerCase()];
  if (!codec || noVideo) return [];
  const outputPath = `${dir}/codec.json`;
  await ffmpeg.ffprobe(
    [
      "-v", "error",
      "-print_format", "json",
      "-select_streams", "v:0",
      "-show_entries", "stream=codec_name,pix_fmt",
      inputPath,
      "-o", outputPath,
    ],
    timeout,
    { signal }
  );
  let stream: { codec_name?: string; pix_fmt?: string } | undefined;
  try {
    const json = await ffmpeg.readFile(outputPath, "utf8", { signal });
    stream = (JSON.parse(json) as ProbeResult).streams?.[0];
  } catch {
    // The conversion itself reports what is wrong with the input.
  }
  if (!stream) return [];
  const encoder = `${codec}_webcodecs`;
  const { codec_name: name = "", pix_fmt: pixels = "" } = stream;
  // Browsers may turn other pixel formats into 8-bit 4:2:0.
  const decodes = BROWSER_DECODERS.includes(name) && /^yuvj?420p$/.test(pixels);
  return [
    ...(decodes ? [{ input: ["-c:v", `${name}_webcodecs`], encoder }] : []),
    { input: [], encoder },
  ];
};

const frameNumber = (name: string): number => parseInt(name.slice("frame-".length), 10);

const failure = (what: string, code: number, tail: string[]): Error =>
  new Error(
    `${what} failed (exit code ${code})${tail.length ? `:\n${tail.join("\n")}` : ""}`
  );

/**
 * Reads the container and stream information of a media file.
 *
 * @example
 * ```ts
 * const info = await probe(ffmpeg, file);
 * const video = info.streams.find((s) => s.codec_type === "video");
 * console.log(info.format.duration, video?.width, video?.height);
 * ```
 *
 * @category Helpers
 */
export const probe = (
  ffmpeg: HelperFFmpeg,
  input: MediaInput,
  options: HelperOptions = {}
): Promise<ProbeResult> =>
  withJob(ffmpeg, input, options, ({ dir, inputPath, signal, timeout }) =>
    withLogTail(ffmpeg, async (tail) => {
      const outputPath = `${dir}/probe.json`;
      const code = await ffmpeg.ffprobe(
        [
          "-v", "error",
          "-print_format", "json",
          "-show_format", "-show_streams",
          inputPath,
          "-o", outputPath,
        ],
        timeout,
        { signal }
      );
      // ffprobe's exit code is not reliable on success, so judge by the output.
      let result: ProbeResult | undefined;
      try {
        const json = await ffmpeg.readFile(outputPath, "utf8", { signal });
        result = JSON.parse(json) as ProbeResult;
      } catch {
        // handled below
      }
      if (!result?.format) throw failure("probe", code, tail);
      result.streams ??= [];
      return result;
    })
  );

/**
 * Converts a media file and returns the new file's bytes.
 *
 * @example
 * ```ts
 * const webm = await transcode(ffmpeg, file, {
 *   format: "webm",
 *   videoCodec: "libvpx-vp9",
 *   width: 640,
 * });
 * ```
 *
 * @category Helpers
 */
export const transcode = async (
  ffmpeg: HelperFFmpeg,
  input: MediaInput,
  options: TranscodeOptions
): Promise<Bytes> => {
  const { format } = options;
  if (typeof format !== "string" || !/^[A-Za-z0-9]{1,10}$/.test(format)) {
    throw new TypeError("format must be a file extension such as mp4 or webm");
  }
  positive("fps", options.fps);
  positive("sampleRate", options.sampleRate);
  positive("channels", options.channels);
  nonNegative("start", options.start);
  positive("duration", options.duration);
  const filters = scaleFilter(options.width, options.height);
  const before: string[] = options.start ? ["-ss", String(options.start)] : [];
  const after: string[] = [];
  if (options.noVideo) after.push("-vn");
  if (options.noAudio) after.push("-an");
  if (options.audioCodec) after.push("-c:a", options.audioCodec);
  if (options.videoBitrate !== undefined) after.push("-b:v", String(options.videoBitrate));
  if (options.audioBitrate !== undefined) after.push("-b:a", String(options.audioBitrate));
  if (filters.length) after.push("-vf", filters.join(","));
  if (options.fps) after.push("-r", String(options.fps));
  if (options.sampleRate) after.push("-ar", String(options.sampleRate));
  if (options.channels) after.push("-ac", String(options.channels));
  if (options.duration) after.push("-t", String(options.duration));
  after.push(...(options.args ?? []));

  const copy: string[] = [];
  if (options.copyStreams) {
    if (!options.videoCodec && !options.videoBitrate && !filters.length && !options.fps) {
      copy.push("-c:v", "copy");
    }
    if (!options.audioCodec && !options.audioBitrate && !options.sampleRate && !options.channels) {
      copy.push("-c:a", "copy");
    }
  }

  return withJob(ffmpeg, input, options, (job) =>
    withLogTail(ffmpeg, async (tail) => {
      const { dir, inputPath, signal, timeout } = job;
      const outputPath = `${dir}/output.${format.toLowerCase()}`;
      const { onProgress } = options;
      const deadline = timeout && performance.now() + timeout;
      const timeLeft = () =>
        deadline && Math.max(1, Math.ceil(deadline - performance.now()));
      const choices: CodecChoice[] = [{ input: [], encoder: options.videoCodec }];
      if (options.browserCodecs) {
        choices.unshift(...(await browserChoices(ffmpeg, job, options, timeLeft())));
      }
      // All but the last can fail on a good input: the muxer rejects a copied
      // stream its container cannot hold, and a browser may lack a codec.
      const attempts = (copy.length ? [copy, []] : [[]]).flatMap((copied) =>
        (copied.includes("-c:v") ? [{ input: [] }] : choices).map(
          ({ input: decoder, encoder }: CodecChoice) => [
            ...before, ...decoder, "-i", inputPath, ...copied,
            ...(encoder ? ["-c:v", encoder] : []), ...after, outputPath,
          ]
        )
      );
      let code = 1;
      for (const args of attempts) {
        tail.length = 0;
        code = await ffmpeg.exec(args, timeLeft(), { signal, onProgress });
        if (code === 0 || (deadline && performance.now() >= deadline)) break;
      }
      if (code !== 0) throw failure("transcode", code, tail);
      return ffmpeg.readFile(outputPath, "binary", { signal });
    }),
    // A stream copy of a mounted file takes over twice as long.
    { mount: false }
  );
};

/**
 * Decodes a video and returns its frames as encoded images, in order.
 * Frames are held in memory, so limit long videos with `fps`, `count`,
 * `start` and `duration`.
 *
 * @example
 * ```ts
 * const frames = await extractFrames(ffmpeg, file, { fps: 1, width: 320 });
 * const url = URL.createObjectURL(new Blob([frames[0]], { type: "image/png" }));
 * ```
 *
 * @category Helpers
 */
export const extractFrames = async (
  ffmpeg: HelperFFmpeg,
  input: MediaInput,
  options: ExtractFramesOptions = {}
): Promise<Bytes[]> => {
  const format = options.format ?? "png";
  if (!["png", "jpg", "webp"].includes(format)) {
    throw new TypeError("format must be png, jpg or webp");
  }
  positive("fps", options.fps);
  positive("count", options.count);
  nonNegative("start", options.start);
  positive("duration", options.duration);
  const filters = scaleFilter(options.width, options.height);
  if (options.fps) filters.unshift(`fps=${options.fps}`);
  const before: string[] = options.start ? ["-ss", String(options.start)] : [];
  const after: string[] = ["-an"];
  if (options.keyframesOnly) {
    // Drops packets before the decoder. -skip_frame nokey would be ignored by
    // some decoders, VP9's among them.
    before.push("-bsf:v", "noise=drop=not(key)");
    // Image outputs default to a constant frame rate, which would repeat each
    // keyframe until the next one.
    after.push("-fps_mode", "passthrough");
  }
  if (options.duration) after.push("-t", String(options.duration));
  if (filters.length) after.push("-vf", filters.join(","));
  if (options.count) after.push("-frames:v", String(Math.floor(options.count)));
  if (format === "jpg") after.push("-q:v", "2");
  // The encoder's defaults spend most of the time in zlib for files about one
  // percent smaller.
  if (format === "png") after.push("-pred", "up", "-compression_level", "3");

  return withJob(ffmpeg, input, options, ({ dir, inputPath, signal, timeout }) =>
    withLogTail(ffmpeg, async (tail) => {
      const code = await ffmpeg.exec(
        [...before, "-i", inputPath, ...after, `${dir}/frame-%06d.${format}`],
        timeout,
        { signal }
      );
      if (code !== 0) throw failure("extractFrames", code, tail);
      const names = (await ffmpeg.listDir(dir, { signal }))
        .map(({ name }) => name)
        .filter((name) => name.startsWith("frame-"))
        .sort((a, b) => frameNumber(a) - frameNumber(b));
      const frames: Bytes[] = [];
      for (const name of names) {
        frames.push(await ffmpeg.readFile(`${dir}/${name}`, "binary", { signal }));
      }
      return frames;
    }),
    { mount: options.count !== undefined || options.duration !== undefined }
  );
};
