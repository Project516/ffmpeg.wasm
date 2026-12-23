#!/usr/bin/env node
// Prints the size of a built core as a markdown row, then checks that it
// contains the codecs its preset promises and none it leaves out, and that a
// short decode and encode work. Exits 1 on a failed check.
//
// Usage: node scripts/preset-check.mjs --core packages/core --preset web
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const repoRoot = join(import.meta.dirname, "..");

const EXPECT = {
  full: {
    encoders: ["libx264", "libx265", "libvpx-vp9", "libmp3lame", "libopus", "libvorbis", "libwebp", "aac", "png"],
    decoders: ["h264", "hevc", "vp9", "opus", "aac", "mp3", "prores", "libdav1d"],
    av1: true,
    absent: [],
    encodes: [["-c:v", "libx264", "out.mp4"], ["-c:v", "libvpx-vp9", "-b:v", "200k", "out.webm"]],
  },
  web: {
    encoders: ["libx264", "libvpx-vp9", "libmp3lame", "libopus", "libvorbis", "aac", "png"],
    decoders: ["h264", "hevc", "vp9", "opus", "aac", "mp3", "libdav1d"],
    av1: true,
    absent: ["libx265", "prores"],
    encodes: [["-c:v", "libx264", "out.mp4"], ["-c:v", "libvpx-vp9", "-b:v", "200k", "out.webm"]],
  },
  decode: {
    encoders: ["png", "mjpeg"],
    decoders: ["h264", "hevc", "vp9", "opus", "aac", "mp3", "prores", "libdav1d"],
    av1: true,
    absent: ["libx264", "libx265", "libmp3lame", "libvpx-vp9", "libopus"],
    encodes: [],
  },
  audio: {
    encoders: ["aac", "libopus", "libmp3lame", "libvorbis", "flac", "wrapped_avframe"],
    decoders: [
      "aac", "mp3", "opus", "vorbis", "flac", "alac", "ac3", "eac3", "mjpeg", "png",
      "wmav1", "wmav2", "wmapro", "wmalossless", "wmavoice", "ape", "wavpack", "tta", "mlp", "truehd",
      "pcm_s8", "pcm_s16be", "pcm_s24be", "pcm_s32be", "pcm_f32be", "pcm_f64be",
    ],
    demuxers: ["mov", "matroska", "ogg", "mp3", "flac", "wav", "aac", "aiff", "asf", "ape", "wv", "tta", "mlp", "truehd", "mpegts"],
    av1: false,
    absent: ["libx264", "libx265", "libvpx-vp9", "libwebp", "libdav1d"],
    absentEncoders: ["png", "mjpeg"],
    encodes: [
      ["-vn", "-c:a", "libmp3lame", "out.mp3"],
      ["-vn", "-c:a", "libopus", "out.opus"],
      ["-vn", "-c:a", "libvorbis", "out.ogg"],
      ["-vn", "-c:a", "aac", "out.m4a"],
      ["-vn", "-c:a", "flac", "out.flac"],
      ["-an", "-c:v", "copy", "cover.jpg"],
      ["-f", "md5", "out.md5"],
    ],
  },
  "audio-mux": {
    encoders: [],
    decoders: ["aac", "mp3", "opus", "vorbis", "flac", "alac", "mjpeg", "png"],
    av1: false,
    absent: ["libx264", "libx265", "libvpx-vp9", "libwebp", "libdav1d", "libmp3lame", "libopus"],
    absentEncoders: ["png", "mjpeg", "aac", "flac", "libvorbis"],
    encodes: [
      ["-c", "copy", "out.mp3"],
      ["-an", "-c:v", "copy", "cover.jpg"],
    ],
  },
};

function parseArgs(argv) {
  const args = { core: null, preset: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--core") args.core = argv[++i];
    else if (argv[i] === "--preset") args.preset = argv[++i];
  }
  if (!args.core || !EXPECT[args.preset]) {
    throw new Error(`usage: preset-check.mjs --core <path> --preset ${Object.keys(EXPECT).join("|")}`);
  }
  return args;
}

const mb = (bytes) => (bytes / 1e6).toFixed(2);
const gz = (buf) => gzipSync(buf, { level: 9 }).length;

function sizeRow(corePath, preset) {
  const dir = join(resolve(corePath), "dist", "umd");
  const wasm = readFileSync(join(dir, "ffmpeg-core.wasm"));
  const js = readFileSync(join(dir, "ffmpeg-core.js"));
  const total = gz(wasm) + gz(js);
  return `| ${preset} | ${corePath.endsWith("-mt") ? "mt" : "st"} | ${mb(wasm.length)} | ${mb(gz(wasm))} | ${mb(total)} |`;
}

function names(core, flag) {
  const lines = [];
  core.reset();
  core.setLogger(({ message }) => lines.push(message));
  core.exec("-hide_banner", flag);
  return new Set(
    lines
      .flatMap((l) => l.split("\n"))
      .map((l) => /^ (?:[VAS][.\w]{5}|D[ d]{2})\s+(\S+)/.exec(l)?.[1])
      .filter((n) => n && n !== "=")
      .flatMap((n) => n.split(","))
  );
}

async function main() {
  const { core: corePath, preset } = parseArgs(process.argv.slice(2));
  console.log("| preset | core | wasm (MB) | wasm gzip (MB) | wasm and js gzip (MB) |");
  console.log("| --- | --- | --- | --- | --- |");
  console.log(sizeRow(corePath, preset));

  const expect = EXPECT[preset];
  const audioOnly = preset === "audio" || preset === "audio-mux";
  const core = await require(resolve(corePath))();
  if (audioOnly) {
    core.FS.writeFile("audio.mp3", readFileSync(join(repoRoot, "tests", "fixtures", "audio.mp3")));
  } else {
    const { VIDEO_1S_MP4 } = require(join(repoRoot, "tests", "test-helper-browser.js"));
    core.FS.writeFile("video.mp4", Buffer.from(VIDEO_1S_MP4, "base64"));
  }

  const problems = [];
  const encoders = names(core, "-encoders");
  const decoders = names(core, "-decoders");
  const demuxers = names(core, "-demuxers");
  for (const n of expect.encoders) if (!encoders.has(n)) problems.push(`missing encoder ${n}`);
  for (const n of expect.decoders) if (!decoders.has(n)) problems.push(`missing decoder ${n}`);
  for (const n of expect.demuxers || []) if (!demuxers.has(n)) problems.push(`missing demuxer ${n}`);
  for (const n of expect.absent) if (encoders.has(n) || decoders.has(n)) problems.push(`${n} should not be in this preset`);
  for (const n of expect.absentEncoders || []) if (encoders.has(n)) problems.push(`${n} encoder should not be in this preset`);

  const run = (...args) => {
    core.reset();
    core.setLogger(() => {});
    core.setProgress(() => {});
    return core.exec(...args);
  };
  if (audioOnly) {
    // Cover art is a video stream: audio decodes it through wrapped_avframe,
    // and the fixture's EXIF orientation makes it insert transpose.
    // audio-mux has no encoders, so it can only streamcopy.
    const nullArgs = preset === "audio" ? [] : ["-c", "copy"];
    if (run("-i", "audio.mp3", ...nullArgs, "-f", "null", "-") !== 0) problems.push("decode to null failed");
  } else {
    if (run("-i", "video.mp4", "-f", "null", "-") !== 0) problems.push("decode to null failed");
    if (run("-i", "video.mp4", "-frames:v", "1", "frame.png") !== 0) problems.push("png encode failed");
    if (expect.av1) {
      core.FS.writeFile("av1.webm", readFileSync(join(repoRoot, "tests", "fixtures", "av1.webm")));
      if (run("-i", "av1.webm", "-f", "null", "-") !== 0) problems.push("av1 decode failed");
    }
  }
  for (const args of expect.encodes) {
    if (run("-i", audioOnly ? "audio.mp3" : "video.mp4", ...args) !== 0) problems.push(`encode failed: ${args.join(" ")}`);
  }

  for (const p of problems) console.error(`::error::${preset}: ${p}`);
  console.log(problems.length === 0 ? `\n${preset}: checks passed` : `\n${preset}: ${problems.length} check(s) failed`);
  process.exit(problems.length === 0 ? 0 : 1);
}

main();
