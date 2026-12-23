// Turns the editor's settings into ffmpeg arguments. No imports and no browser
// APIs, so that `node --test args.test.mjs` can load it.

export type Format = "mp4" | "webm" | "gif" | "mp3" | "wav" | "ogg";
export type Crop = "off" | "1:1" | "16:9" | "9:16";
export type Audio = "keep" | "remove" | "only";

export interface Media {
  /** Seconds, or 0 when the file does not say. */
  duration: number;
  bytes: number;
  video?: {
    index: number;
    codec: string;
    /** As shown, after rotation. */
    width: number;
    height: number;
  };
  audio?: { codec: string; sampleRate: number; channels: number };
}

export interface Settings {
  format: Format;
  start: number;
  end: number;
  crop: Crop;
  /** Longest allowed short side, or 0 to keep the input's. */
  resolution: 0 | 1080 | 720 | 480;
  /** Megabytes of 1,000,000 bytes, or 0 for no limit. */
  limit: number;
  audio: Audio;
}

export interface Plan {
  /** Commands to run in order. */
  commands: string[][];
  /** Which streams are copied as they are. */
  copy: "all" | "video" | "none";
  /** The same export without copying, for when the muxer rejects a stream. */
  fallback?: () => Plan;
}

export const FORMATS: Format[] = ["mp4", "webm", "gif", "mp3", "wav", "ogg"];

export const isAudioFormat = (format: Format): boolean =>
  format === "mp3" || format === "wav" || format === "ogg";

const COPY_VIDEO: Partial<Record<Format, string[]>> = {
  mp4: ["h264", "hevc", "av1"],
  webm: ["vp8", "vp9", "av1"],
};

const COPY_AUDIO: Partial<Record<Format, string[]>> = {
  mp4: ["aac", "mp3"],
  webm: ["opus", "vorbis"],
  mp3: ["mp3"],
  ogg: ["vorbis", "opus"],
  wav: ["pcm_u8", "pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_f32le"],
};

const even = (n: number): number => Math.max(2, Math.floor(n / 2) * 2);

/** The crop rectangle's size and the size to scale it to. */
export const frameSize = (
  width: number,
  height: number,
  crop: Crop,
  resolution: number
) => {
  let cropWidth = width;
  let cropHeight = height;
  if (crop !== "off") {
    const [x, y] = crop.split(":").map(Number);
    cropWidth = Math.min(width, (height * x) / y);
    cropHeight = Math.min(height, (width * y) / x);
  }
  cropWidth = even(cropWidth);
  cropHeight = even(cropHeight);
  const short = Math.min(cropWidth, cropHeight);
  const scale = resolution && short > resolution ? resolution / short : 1;
  return {
    cropWidth,
    cropHeight,
    width: even(Math.round(cropWidth * scale)),
    height: even(Math.round(cropHeight * scale)),
  };
};

/** Seconds of output, or 0 when unknown. */
export const lengthOf = (media: Media, { start, end }: Settings): number =>
  media.duration ? Math.max(0, end - start) : 0;

const isTrimmed = (media: Media, { start, end }: Settings): boolean =>
  media.duration > 0 && (start > 0.01 || end < media.duration - 0.01);

const MIN_VIDEO_BITRATE = 80_000;
const MIN_AUDIO_BITRATE = 32_000;

/** Which streams can be copied: nothing changes them and the format holds them. */
const copyable = (media: Media, settings: Settings) => {
  const { format, crop, resolution, limit } = settings;
  const { video, audio } = media;
  // A limit needs an encode unless the whole input already fits.
  if (limit && (isTrimmed(media, settings) || media.bytes > limit * 1e6)) {
    return { video: false, audio: false };
  }
  // Filters need decoded frames. An odd-sized input is copied uncropped.
  const size = video && frameSize(video.width, video.height, crop, resolution);
  const crops =
    crop !== "off" && size && (size.cropWidth !== video.width || size.cropHeight !== video.height);
  const changesPicture = crops || (size && size.width < size.cropWidth);
  return {
    video: !!video && !changesPicture && !!COPY_VIDEO[format]?.includes(video.codec),
    audio: !!audio && !!COPY_AUDIO[format]?.includes(audio.codec),
  };
};

interface Budget {
  video?: number;
  audio?: number;
}

/**
 * Bitrates that keep the output under the limit, or the reason it cannot be
 * done. Returns an empty budget when there is no limit.
 */
export const budget = (
  media: Media,
  settings: Settings,
  allowCopy = true
): Budget | { problem: string } => {
  const { format, limit } = settings;
  if (!limit || format === "gif") return {};
  const copy = copyable(media, settings);
  const needsVideo = !!media.video && !isAudioFormat(format);
  const needsAudio = !!media.audio && (isAudioFormat(format) || settings.audio === "keep");
  if (allowCopy && (copy.video || !needsVideo) && (copy.audio || !needsAudio)) return {};
  const length = lengthOf(media, settings);
  if (!length) {
    return { problem: "This file does not say how long it is, so a size limit cannot be set." };
  }
  const bytes = limit * 1e6;
  if (format === "wav") {
    const { sampleRate = 48000, channels = 2 } = media.audio ?? {};
    const size = length * sampleRate * channels * 2;
    return size <= bytes
      ? {}
      : { problem: `WAV is not compressed. This clip needs ${(size / 1e6).toFixed(1)} MB.` };
  }
  // 8% is left for the container and the encoder's overshoot, and one extra
  // second for the rate control buffer.
  const total = (bytes * 8 * 0.92) / (length + 1);
  const unreachable = (min: number) => ({
    problem: `Too small for ${length.toFixed(1)} seconds. Use at least ${(
      Math.ceil((min * (length + 1)) / (8 * 0.92) / 1e5) / 10
    ).toFixed(1)} MB, or trim more.`,
  });
  if (isAudioFormat(format)) {
    return total < MIN_AUDIO_BITRATE
      ? unreachable(MIN_AUDIO_BITRATE)
      : { audio: Math.floor(Math.min(total, 320_000)) };
  }
  let audio = 0;
  if (media.audio && settings.audio === "keep") {
    audio = total >= 600_000 ? 128_000 : total >= 300_000 ? 64_000 : MIN_AUDIO_BITRATE;
  }
  const video = Math.floor(total - audio);
  return video < MIN_VIDEO_BITRATE
    ? unreachable(MIN_VIDEO_BITRATE + audio)
    : { video, audio: audio || undefined };
};

const audioArgs = (format: Format, bitrate: number | undefined): string[] => {
  const rate = (fallback: string[]) => (bitrate ? ["-b:a", String(bitrate)] : fallback);
  switch (format) {
    case "mp4":
      return ["-c:a", "aac", ...rate(["-b:a", "128k"])];
    case "webm":
      return ["-c:a", "libopus", "-ac", "2", ...rate(["-b:a", "96k"])];
    case "mp3":
      return ["-c:a", "libmp3lame", ...rate(["-q:a", "2"])];
    case "ogg":
      return ["-c:a", "libvorbis", ...rate(["-q:a", "5"])];
    default:
      return ["-c:a", "pcm_s16le"];
  }
};

const videoArgs = (format: Format, bitrate: number | undefined): string[] => {
  // A quality target with a ceiling: a generous limit does not inflate the file.
  const cap = bitrate
    ? ["-maxrate", String(bitrate), "-bufsize", String(bitrate)]
    : [];
  if (format === "webm") {
    return [
      "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8",
      "-row-mt", "1", "-pix_fmt", "yuv420p",
      ...(bitrate ? ["-b:v", String(bitrate), ...cap] : ["-crf", "34", "-b:v", "0"]),
    ];
  }
  return [
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", ...cap,
    "-pix_fmt", "yuv420p",
  ];
};

export const buildPlan = (
  media: Media,
  settings: Settings,
  input: string,
  output: string,
  allowCopy = true
): Plan => {
  const { format, crop, resolution } = settings;
  const length = lengthOf(media, settings);
  const trim = isTrimmed(media, settings);
  const before = trim ? ["-ss", settings.start.toFixed(3)] : [];
  const after = trim ? ["-t", length.toFixed(3)] : [];
  const source = [...before, "-i", input];
  const rates = budget(media, settings, allowCopy);
  if ("problem" in rates) throw new Error(rates.problem);
  const video = isAudioFormat(format) ? undefined : media.video;
  const audio =
    format !== "gif" && (isAudioFormat(format) || settings.audio === "keep")
      ? media.audio
      : undefined;

  const size = video && frameSize(video.width, video.height, crop, resolution);
  const filters: string[] = [];
  if (video && size) {
    if (size.cropWidth !== video.width || size.cropHeight !== video.height) {
      filters.push(`crop=${size.cropWidth}:${size.cropHeight}`);
    }
    if (size.width !== size.cropWidth || size.height !== size.cropHeight) {
      filters.push(`scale=${size.width}:${size.height}`);
    }
  }

  if (format === "gif") {
    // Two passes: one command with split would hold every frame in memory
    // until the palette is ready.
    const chain = ["fps=12", ...filters].join(",");
    const palette = `${output}.palette.png`;
    return {
      copy: "none",
      commands: [
        [...source, ...after, "-map", `0:${video.index}`, "-vf", `${chain},palettegen=stats_mode=diff`, "-update", "1", palette],
        [
          ...source, "-i", palette, ...after,
          "-filter_complex", `[0:${video.index}]${chain}[v];[v][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
          output,
        ],
      ],
    };
  }

  const can = copyable(media, settings);
  const copyVideo = allowCopy && !!video && can.video;
  const copyAudio = allowCopy && !!audio && can.audio;

  const args = [...source, ...after];
  if (video) {
    args.push("-map", `0:${video.index}`);
    if (copyVideo) args.push("-c:v", "copy");
    else {
      if (filters.length) args.push("-vf", filters.join(","));
      args.push(...videoArgs(format, rates.video));
    }
  }
  if (audio) {
    args.push("-map", "0:a:0");
    args.push(...(copyAudio ? ["-c:a", "copy"] : audioArgs(format, rates.audio)));
  }
  if (format === "mp4") args.push("-movflags", "+faststart");
  args.push(output);

  const copy =
    (video ? copyVideo : true) && (audio ? copyAudio : true)
      ? "all"
      : copyVideo
        ? "video"
        : "none";
  return {
    commands: [args],
    copy,
    fallback:
      copyVideo || copyAudio
        ? () => buildPlan(media, settings, input, output, false)
        : undefined,
  };
};
