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

/** The codec of the output video, or undefined when it is not one of the above. */
const outputCodec = ({ format, videoCodec, noVideo }: TranscodeOptions): string | undefined => {
  if (noVideo) return;
  return videoCodec ? BROWSER_ENCODERS[videoCodec] : BROWSER_FORMATS[format.toLowerCase()];
};

/**
 * libx264 keeps the pixel format of the input, but few players take 10-bit or
 * 4:4:4 H.264, such as it makes from a phone's HDR video or a GIF. Empty when
 * `args` choose the codec, the pixel format or a profile for such video.
 */
const playablePixels = (options: TranscodeOptions): string[] =>
  outputCodec(options) !== "h264" ||
  options.args?.some((arg) => /^-(c|codec|vcodec|pix_fmt)(:|$)|^high\d/.test(arg)) ?
    [] :
    ["-pix_fmt", "yuv420p"];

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
  options: TranscodeOptions,
  timeout: number | undefined
): Promise<CodecChoice[]> => {
  const codec = outputCodec(options);
  if (!codec) return [];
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

// Encoder options that mean the same for a part as for the whole video, and
// options for the output file. Each takes one value.
const PART_ARG =
  /^-(crf|qp|preset|tune|profile:v|level|pix_fmt|g|bf|refs|deadline|cpu-used|row-mt|tile-columns|x26[45]-params)$/;
const OUTPUT_ARG = /^-movflags$/;
const DEFAULT_ENCODERS: Record<string, string> = { h264: "libx264", vp9: "libvpx-vp9" };
const MIN_PART_SECONDS = 2;

/** How to encode a video in parts. */
interface Parts {
  /** Options for each part. */
  video: string[];
  /** Options for the output file, which has the joined video and the audio. */
  output: string[];
}

/** Undefined when an option needs the video in one piece. */
const partsFor = (options: TranscodeOptions, video: string[], audio: string[]): Parts | undefined => {
  const { videoCodec, noVideo, start, duration, fps, args = [] } = options;
  const codec = BROWSER_FORMATS[options.format.toLowerCase()];
  if (!codec || noVideo || start || duration || fps) return;
  if (videoCodec && !BROWSER_ENCODERS[videoCodec]) return;
  const parts = {
    video: ["-c:v", videoCodec ?? DEFAULT_ENCODERS[codec], ...playablePixels(options), ...video],
    output: [...audio],
  };
  for (let i = 0; i < args.length; i += 2) {
    const list =
      PART_ARG.test(args[i]) ? parts.video
      : OUTPUT_ARG.test(args[i]) ? parts.output
      : undefined;
    if (!list || i + 1 === args.length) return;
    list.push(args[i], args[i + 1]);
  }
  return parts;
};

const microseconds = (seconds: string | undefined): number =>
  Math.round(Number(seconds ?? 0) * 1e6);
const seconds = (us: number): string => (us / 1e6).toFixed(6);

/**
 * The start of each part in microseconds from the start of the input. A part
 * starts at a keyframe, so that no frame is decoded twice or falls between two
 * parts. Fewer than `count` when the video is short or has few keyframes.
 */
const partStarts = async (
  ffmpeg: HelperFFmpeg,
  { dir, inputPath, signal }: Job,
  count: number,
  timeLeft: () => number | undefined
): Promise<{ starts: number[]; length: number }> => {
  const query = async (...args: string[]) => {
    const path = `${dir}/parts.json`;
    await ffmpeg.ffprobe(
      ["-v", "error", "-print_format", "json", "-select_streams", "v", ...args, inputPath, "-o", path],
      timeLeft(),
      { signal }
    );
    return JSON.parse(await ffmpeg.readFile(path, "utf8", { signal })) as Partial<ProbeResult> & {
      packets?: { pts_time?: string; flags?: string }[];
    };
  };
  const { format, streams = [] } = await query(
    "-show_entries", "format=start_time,duration:stream=start_time"
  );
  const length = microseconds(format?.duration);
  const parts = Math.min(count, Math.floor(length / (MIN_PART_SECONDS * 1e6)));
  // With several video streams, cover art among them, ffmpeg picks one.
  if (streams.length !== 1 || !(parts > 1)) return { starts: [], length };
  const origin = microseconds(format?.start_time);
  const first = Math.max(0, microseconds(streams[0].start_time) - origin);
  // The keyframe at or before each of the evenly spaced times.
  const intervals = Array.from(
    { length: parts - 1 },
    (_, i) => `${seconds(origin + (length * (i + 1)) / parts)}%+#1`
  );
  const { packets = [] } = await query(
    "-read_intervals", intervals.join(","), "-show_entries", "packet=pts_time,flags"
  );
  const starts = [first];
  for (const { pts_time: time, flags } of packets) {
    const start = microseconds(time) - origin;
    if (time && flags?.startsWith("K") && start > starts[starts.length - 1]) starts.push(start);
  }
  return { starts, length };
};

/**
 * Encodes each part on its own instance and leaves them in the job of the first
 * one. Resolves to the arguments that read the joined video.
 */
const encodeParts = async (
  ffmpegs: readonly HelperFFmpeg[],
  input: MediaInput,
  job: Job,
  video: string[],
  { starts, length }: { starts: number[]; length: number },
  timeLeft: () => number | undefined,
  onProgress: TranscodeOptions["onProgress"]
): Promise<string[]> => {
  const [first] = ffmpegs;
  const { signal } = job;
  const lengthOf = (i: number) => seconds(starts[i + 1] - starts[i]);
  const times = starts.map(() => 0);
  const encode = async (i: number, { dir, inputPath }: Job): Promise<void> => {
    const path = `${dir}/part${i}.mp4`;
    const report = ({ time }: { time: number }) => {
      times[i] = Math.max(times[i], time);
      const done = times.reduce((sum, t) => sum + t, starts[0]);
      onProgress?.({ progress: Math.min(1, done / length), time: done });
    };
    const code = await ffmpegs[i].exec(
      [
        "-ss", seconds(starts[i]),
        ...(i + 1 < starts.length ? ["-t", lengthOf(i)] : []),
        "-i", inputPath, "-map", "0:v:0", ...video, path,
      ],
      timeLeft(),
      { signal, onProgress: onProgress && report }
    );
    if (code !== 0) throw new Error(`part ${i} failed (exit code ${code})`);
    if (i === 0) return;
    const data = await ffmpegs[i].readFile(path, "binary", { signal });
    await first.writeFile(`${job.dir}/part${i}.mp4`, data, { signal });
  };
  // Waits for all, so that no instance is still busy when one part fails.
  const running = starts.map((_, i) =>
    i === 0 ? encode(0, job) : withJob(ffmpegs[i], input, { signal }, (other) => encode(i, other))
  );
  await Promise.allSettled(running);
  await Promise.all(running);
  const list = starts.map(
    (_, i) => `file part${i}.mp4${i + 1 < starts.length ? `\nduration ${lengthOf(i)}` : ""}`
  );
  await first.writeFile(`${job.dir}/parts.txt`, list.join("\n"), { signal });
  return ["-itsoffset", seconds(starts[0]), "-f", "concat", "-i", `${job.dir}/parts.txt`];
};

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
 * With several loaded instances, each encodes a part of the video at the same
 * time. Where the video or an option does not allow that, the first one does
 * all of it.
 *
 * @example
 * ```ts
 * const mp4 = await transcode([ffmpeg, ffmpeg2], file, { format: "mp4" });
 * ```
 *
 * @category Helpers
 */
export const transcode = async (
  ffmpeg: HelperFFmpeg | readonly HelperFFmpeg[],
  input: MediaInput,
  options: TranscodeOptions
): Promise<Bytes> => {
  const ffmpegs: readonly HelperFFmpeg[] = [ffmpeg].flat();
  const [first] = ffmpegs;
  if (!first) throw new TypeError("transcode needs a loaded FFmpeg");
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
  const video: string[] = [];
  if (options.videoBitrate !== undefined) video.push("-b:v", String(options.videoBitrate));
  if (filters.length) video.push("-vf", filters.join(","));
  const audio: string[] = [];
  if (options.noAudio) audio.push("-an");
  if (options.audioCodec) audio.push("-c:a", options.audioCodec);
  if (options.audioBitrate !== undefined) audio.push("-b:a", String(options.audioBitrate));
  if (options.sampleRate) audio.push("-ar", String(options.sampleRate));
  if (options.channels) audio.push("-ac", String(options.channels));
  const after = [...video, ...audio];
  if (options.noVideo) after.push("-vn");
  if (options.fps) after.push("-r", String(options.fps));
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

  const copiesVideo = copy.includes("-c:v");
  const parts =
    ffmpegs.length > 1 && !copiesVideo ? partsFor(options, video, audio) : undefined;
  if (parts && !(input instanceof Blob)) {
    // Read once here instead of in every job.
    options.signal?.throwIfAborted();
    const { data, ext } = await readInput(input, options.signal);
    input = new File([data as BlobPart], `input${ext}`);
  }

  return withJob(first, input, options, (job) =>
    withLogTail(first, async (tail) => {
      const { dir, inputPath, signal, timeout } = job;
      const outputPath = `${dir}/output.${format.toLowerCase()}`;
      const { onProgress } = options;
      const deadline = timeout && performance.now() + timeout;
      const timeLeft = () =>
        deadline && Math.max(1, Math.ceil(deadline - performance.now()));
      let code = 1;
      const unfinished = () => code !== 0 && !(deadline && performance.now() >= deadline);
      // All but the last can fail on a good input: the muxer rejects a copied
      // stream its container cannot hold, and a browser may lack a codec.
      const run = async (attempts: string[][], report = onProgress) => {
        for (const args of attempts) {
          if (!unfinished()) return;
          tail.length = 0;
          code = await first.exec([...args, outputPath], timeLeft(), { signal, onProgress: report });
        }
      };
      const copies = copy.length && !copiesVideo ? [copy, []] : [[]];
      const attempts = ({ input: decoder, encoder }: CodecChoice, pixels: string[] = []) =>
        copies.map((copied) => [
          ...before, ...decoder, "-i", inputPath, ...copied,
          ...(encoder ? ["-c:v", encoder] : []), ...pixels, ...after,
        ]);
      const joinParts = async ({ video, output }: Parts) => {
        const split = await partStarts(first, job, ffmpegs.length, timeLeft);
        if (split.starts.length < 2) return;
        const joined = await encodeParts(ffmpegs, input, job, video, split, timeLeft, onProgress);
        await run(
          copies.map((copied) => [
            ...joined, "-vn", "-i", inputPath, "-map_metadata", "1", "-c:v", "copy", ...copied, ...output,
          ]),
          () => {}
        );
        if (code === 0) onProgress?.({ progress: 1, time: split.length });
      };

      if (copiesVideo) await run([[...before, "-i", inputPath, ...copy, ...after]]);
      if (options.browserCodecs && unfinished()) {
        for (const choice of await browserChoices(first, job, options, timeLeft())) {
          await run(attempts(choice));
        }
      }
      if (parts && unfinished()) {
        // The attempt below reports what is wrong with the input or an option.
        await joinParts(parts).catch(() => signal?.throwIfAborted());
      }
      const software = { input: [], encoder: options.videoCodec };
      const pixels = playablePixels(options);
      // Fails for an odd width or height, which 4:2:0 cannot have.
      if (pixels.length) await run(attempts(software, pixels));
      await run(attempts(software));
      if (code !== 0) throw failure("transcode", code, tail);
      return first.readFile(outputPath, "binary", { signal });
    }),
    // A stream copy of a mounted file takes over twice as long. A part reads
    // little of it, and every instance would need a copy.
    { mount: parts !== undefined }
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
