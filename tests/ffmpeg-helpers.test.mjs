// Runs probe(), transcode() and extractFrames() against a real core under
// Node.js. Select the core with a --mt or --jspi argument (defaults to st), like
// tests/ffmpeg-node.test.mjs. tests/ffmpeg-helpers-args.test.mjs covers the
// argument building without a core.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect } from "chai";
import { FFmpeg, extractFrames, probe, transcode } from "@project516/ffmpeg-wasm";

const require = createRequire(import.meta.url);
const { VIDEO_1S_MP4, b64ToUint8Array } = require("./test-helper-browser.js");

const FFMPEG_TYPE = process.argv.includes("--mt") ? "mt" : process.argv.includes("--jspi") ? "jspi" : "st";
const genName = (name) => `[helpers][node:${FFMPEG_TYPE}] ${name}`;

const coreURL =
  FFMPEG_TYPE === "st" ?
    undefined :
    new URL(`../packages/core-${FFMPEG_TYPE}/dist/esm/ffmpeg-core.js`, import.meta.url).href;

const videoStream = (info) => info.streams.find((s) => s.codec_type === "video");
const isPng = (data) => data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;

describe(genName("helpers"), function () {
  this.timeout(120000);

  let ffmpeg;
  let video;

  before(async () => {
    ffmpeg = new FFmpeg();
    await ffmpeg.load(coreURL ? { coreURL } : {});
    video = b64ToUint8Array(VIDEO_1S_MP4);
  });

  after(() => {
    ffmpeg.terminate();
  });

  const leftovers = async () =>
    (await ffmpeg.listDir("/")).map(({ name }) => name).filter((name) => name.startsWith("ffmpeg-wasm-job-"));

  describe("probe()", () => {
    it("reads a Uint8Array without detaching it", async () => {
      const input = video.slice();
      const info = await probe(ffmpeg, input);
      expect(info.format.format_name).to.include("mp4");
      expect(Number(info.format.duration)).to.be.greaterThan(0);
      const stream = videoStream(info);
      expect(stream.codec_name).to.equal("h264");
      expect(stream.width).to.be.greaterThan(0);
      expect(stream.height).to.be.greaterThan(0);
      expect(input.byteLength).to.equal(video.byteLength);
      expect(await leftovers()).to.deep.equal([]);
    });

    it("reads a Blob, a File and a data: URL", async () => {
      const [fromBlob, fromFile, fromURL] = [
        await probe(ffmpeg, new Blob([video])),
        await probe(ffmpeg, new File([video], "clip.mp4")),
        await probe(ffmpeg, new URL(`data:video/mp4;base64,${VIDEO_1S_MP4}`)),
      ];
      for (const info of [fromBlob, fromFile, fromURL]) {
        expect(info.format.format_name).to.include("mp4");
      }
    });

    it("reads a file: URL", async () => {
      const dir = await mkdtemp(join(tmpdir(), "ffmpeg-wasm-helpers-"));
      try {
        const path = join(dir, "clip.mp4");
        await writeFile(path, video);
        const info = await probe(ffmpeg, pathToFileURL(path));
        expect(info.format.format_name).to.include("mp4");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("rejects data that is not media, and cleans up", async () => {
      let error;
      try {
        await probe(ffmpeg, new Uint8Array(2048).fill(7));
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(Error);
      expect(error.message).to.match(/^probe failed/);
      expect(await leftovers()).to.deep.equal([]);
    });
  });

  describe("transcode()", () => {
    it("converts to another container and codec", async () => {
      const out = await transcode(ffmpeg, video, { format: "avi" });
      const info = await probe(ffmpeg, out);
      expect(info.format.format_name).to.equal("avi");
      expect(await leftovers()).to.deep.equal([]);
    });

    it("copies streams, or encodes them for a container that cannot hold them", async () => {
      const copied = await transcode(ffmpeg, video, { format: "mkv", copyStreams: true });
      expect(videoStream(await probe(ffmpeg, copied)).codec_name).to.equal("h264");
      const encoded = await transcode(ffmpeg, video, { format: "webm", copyStreams: true });
      expect(videoStream(await probe(ffmpeg, encoded)).codec_name).to.equal("vp9");
    });

    it("scales, and reports progress", async () => {
      const progress = [];
      const out = await transcode(ffmpeg, new Blob([video]), {
        format: "mp4",
        videoCodec: "libx264",
        width: 64,
        onProgress: (event) => progress.push(event.progress),
      });
      const stream = videoStream(await probe(ffmpeg, out));
      expect(stream.width).to.equal(64);
      expect(stream.height % 2).to.equal(0);
      expect(progress.length).to.be.greaterThan(0);
    });

    it("passes encoder options through", async () => {
      const out = await transcode(ffmpeg, video, {
        format: "webm",
        videoCodec: "libvpx-vp9",
        args: ["-deadline", "realtime", "-cpu-used", "8"],
      });
      const info = await probe(ffmpeg, out);
      expect(info.format.format_name).to.include("webm");
      expect(videoStream(info).codec_name).to.equal("vp9");
    });

    it("writes 8-bit 4:2:0 H.264 where the size allows it", async () => {
      const convert = async (size, pixels, options) => {
        const ret = await ffmpeg.exec([
          "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=10:duration=1,format=${pixels},setparams=color_trc=arib-std-b67`,
          "-c:v", "ffv1", "source.mkv",
        ]);
        expect(ret).to.equal(0);
        const out = await transcode(ffmpeg, await ffmpeg.readFile("source.mkv"), { format: "mp4", ...options });
        return videoStream(await probe(ffmpeg, out));
      };
      const hdr = await convert("64x64", "yuv420p10le");
      expect(hdr.pix_fmt).to.equal("yuv420p");
      expect(hdr.color_transfer).to.equal("arib-std-b67");
      expect((await convert("64x64", "yuv444p")).pix_fmt).to.equal("yuv420p");
      const odd = await convert("63x63", "yuv444p");
      expect([odd.width, odd.height, odd.pix_fmt]).to.deep.equal([63, 63, "yuv444p"]);
      const kept = await convert("64x64", "yuv420p10le", { args: ["-pix_fmt", "yuv420p10le"] });
      expect(kept.pix_fmt).to.equal("yuv420p10le");
    });

    it("rejects an unknown encoder with ffmpeg's message", async () => {
      let error;
      try {
        await transcode(ffmpeg, video, { format: "mp4", videoCodec: "no-such-encoder" });
      } catch (e) {
        error = e;
      }
      expect(error.message).to.match(/^transcode failed/).and.to.match(/no-such-encoder/);
      expect(await leftovers()).to.deep.equal([]);
    });

    it("stops after the timeout", async () => {
      let error;
      try {
        await transcode(ffmpeg, video, {
          format: "avi",
          timeout: 1,
          // An endless output, so only the timeout can end the run.
          args: ["-vf", "loop=loop=-1:size=1"],
        });
      } catch (e) {
        error = e;
      }
      expect(error.message).to.match(/exit code 1/);
      expect(await leftovers()).to.deep.equal([]);
    });
  });

  // Lossless, so that a frame that is missing, repeated or late shows.
  describe("transcode() with several instances", () => {
    const others = [new FFmpeg(), new FFmpeg()];
    before(() => Promise.all(others.map((other) => other.load(coreURL ? { coreURL } : {}))));
    after(() => others.forEach((other) => other.terminate()));

    const frames = async (data) => {
      await ffmpeg.writeFile("frames-in", data);
      expect(await ffmpeg.exec(["-i", "frames-in", "-f", "framemd5", "frames.txt"])).to.equal(0);
      return ffmpeg.readFile("frames.txt", "utf8");
    };

    for (const [name, format, source] of [
      ["H.264 with B-frames", "mp4", ["-c:v", "libx264", "-g", "30", "-bf", "2"]],
      // Open GOPs, and video that starts after the audio.
      ["HEVC with open GOPs", "mkv", ["-c:v", "libx265", "-x265-params", "keyint=30:open-gop=1:log-level=none"]],
    ]) {
      it(`gives the same frames and times as one, for ${name}`, async () => {
        const path = `source.${format}`;
        const ret = await ffmpeg.exec([
          ...(format === "mkv" ? ["-itsoffset", "0.5"] : []),
          "-f", "lavfi", "-i", "testsrc2=size=160x120:rate=30:duration=9",
          "-f", "lavfi", "-i", "sine=duration=9.5",
          ...source, "-preset", "ultrafast", "-pix_fmt", "yuv420p", path,
        ]);
        expect(ret).to.equal(0);
        const input = await ffmpeg.readFile(path);
        const options = { format, videoCodec: "libx264", args: ["-qp", "0"] };
        const used = [];
        others.forEach((other, i) => other.on("log", () => (used[i] = true)));
        const progress = [];
        const joined = await transcode([ffmpeg, ...others], input, {
          ...options,
          onProgress: (event) => progress.push(event.progress),
        });
        expect(used).to.deep.equal([true, true]);
        expect(progress.at(-1)).to.equal(1);
        const whole = await frames(await transcode(ffmpeg, input, options));
        expect(whole.match(/^0,/gm)).to.have.lengthOf(270);
        expect(await frames(joined)).to.equal(whole);
        expect(await leftovers()).to.deep.equal([]);
      });
    }

    // A part or join that fails falls back to one instance without an error.
    for (const [format, videoCodec] of [["webm", "libvpx-vp9"], ["mp4", "libx265"]]) {
      it(`joins ${videoCodec} parts in ${format}`, async () => {
        const ret = await ffmpeg.exec([
          "-f", "lavfi", "-i", "testsrc2=size=160x120:rate=30:duration=9",
          "-f", "lavfi", "-i", "sine=duration=9",
          "-c:v", "libx264", "-g", "30", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "source.mp4",
        ]);
        expect(ret).to.equal(0);
        const input = await ffmpeg.readFile("source.mp4");
        const commands = [];
        const exec = (args, ...rest) => {
          commands.push(args);
          return ffmpeg.exec(args, ...rest);
        };
        const first = new Proxy(ffmpeg, { get: (target, key) => (key === "exec" ? exec : target[key]) });
        const speed = format === "webm" ? ["-deadline", "realtime", "-cpu-used", "8"] : ["-preset", "ultrafast"];
        const output = await transcode([first, ...others], input, { format, videoCodec, args: speed });
        expect(commands).to.have.lengthOf(2);
        expect(commands[1]).to.include("concat");
        const times = (await frames(output)).match(/^0,.*/gm).map((line) => Number(line.split(",")[2]));
        expect(times).to.have.lengthOf(270);
        const steps = new Set(times.slice(1).map((time, i) => time - times[i]));
        expect(Math.max(...steps) - Math.min(...steps)).to.be.at.most(1);
      });
    }
  });

  describe("extractFrames()", () => {
    it("returns png frames", async () => {
      const frames = await extractFrames(ffmpeg, video, { count: 3 });
      expect(frames).to.have.lengthOf(3);
      for (const frame of frames) expect(isPng(frame)).to.be.true;
      expect(await leftovers()).to.deep.equal([]);
    });

    it("keeps one frame per second and scales them", async () => {
      const frames = await extractFrames(ffmpeg, video, { fps: 1, width: 32 });
      expect(frames.length).to.be.within(1, 2);
      const stream = videoStream(await probe(ffmpeg, frames[0]));
      expect(stream.width).to.equal(32);
    });

    for (const [codec, args] of [
      ["libx264", ["-sc_threshold", "0"]],
      // VP9's decoder ignores -skip_frame.
      ["libvpx-vp9", ["-deadline", "realtime", "-cpu-used", "8"]],
    ]) {
      it(`returns each ${codec} keyframe once with keyframesOnly`, async () => {
        const input = await transcode(ffmpeg, video, {
          format: "mkv",
          videoCodec: codec,
          noAudio: true,
          args: ["-g", "5", "-keyint_min", "5", ...args],
        });
        const all = await extractFrames(ffmpeg, input, { width: 32 });
        const keys = await extractFrames(ffmpeg, input, { width: 32, keyframesOnly: true });
        expect(all.length).to.be.greaterThan(5);
        expect(keys).to.have.lengthOf(Math.ceil(all.length / 5));
        expect(keys[1]).to.deep.equal(all[5]);
      });
    }

    it("returns jpg frames", async () => {
      const [frame] = await extractFrames(ffmpeg, video, { format: "jpg", count: 1 });
      expect(frame[0]).to.equal(0xff);
      expect(frame[1]).to.equal(0xd8);
    });
  });
});
