// Tests probe(), transcode() and extractFrames() against an in-memory
// stand-in for FFmpeg, so they run without a core: argument building, input
// handling, error reporting and cleanup. tests/ffmpeg-helpers.test.mjs runs
// the same helpers against the real cores.
import { expect } from "chai";
import { extractFrames, probe, transcode } from "@project516/ffmpeg-wasm";

class FakeFFmpeg {
  files = new Map();
  dirs = new Set(["/"]);
  execs = [];
  probes = [];
  signals = [];
  logs = [];
  listeners = { log: [], progress: [] };
  // Called by exec()/ffprobe() with the args; may write output files.
  onRun = () => 0;

  on(event, cb) {
    this.listeners[event].push(cb);
  }
  off(event, cb) {
    this.listeners[event] = this.listeners[event].filter((f) => f !== cb);
  }
  emit(event, data) {
    for (const cb of this.listeners[event]) cb(data);
  }

  async exec(args, timeout, { signal, onProgress } = {}) {
    this.execs.push({ args, timeout });
    this.onProgress = onProgress;
    this.signals.push(signal);
    return this.onRun(args);
  }
  async ffprobe(args, timeout, { signal } = {}) {
    this.probes.push({ args, timeout });
    this.signals.push(signal);
    return this.onRun(args);
  }
  async createDir(path) {
    if (this.dirs.has(path)) throw new Error("exists");
    this.dirs.add(path);
    return true;
  }
  async deleteDir(path) {
    for (const f of this.files.keys()) {
      if (f.startsWith(`${path}/`)) throw new Error("not empty");
    }
    this.dirs.delete(path);
    return true;
  }
  async listDir(path) {
    const names = [".", ".."];
    for (const f of this.files.keys()) {
      if (f.startsWith(`${path}/`)) names.push(f.slice(path.length + 1));
    }
    return names.map((name) => ({ name, isDir: name === "." || name === ".." }));
  }
  async writeFile(path, data) {
    // The real writeFile() transfers the buffer to the worker.
    if (data instanceof Uint8Array) {
      this.files.set(path, new Uint8Array(structuredClone(data, { transfer: [data.buffer] })));
    } else {
      this.files.set(path, data);
    }
    return true;
  }
  async readFile(path, encoding = "binary") {
    if (!this.files.has(path)) throw new Error(`no such file ${path}`);
    const data = this.files.get(path);
    return encoding === "utf8" && typeof data !== "string" ? new TextDecoder().decode(data) : data;
  }
  async deleteFile(path) {
    this.files.delete(path);
    return true;
  }
}

const bytes = (...values) => Uint8Array.from(values);
const outputOf = (args) => args[args.length - 1];

describe("[helpers] probe()", () => {
  it("runs ffprobe on a private copy of the input and returns the parsed JSON", async () => {
    const ffmpeg = new FakeFFmpeg();
    ffmpeg.onRun = (args) => {
      const out = args[args.indexOf("-o") + 1];
      ffmpeg.files.set(out, JSON.stringify({ format: { format_name: "mov,mp4" }, streams: [{ index: 0 }] }));
      return 0;
    };
    const input = bytes(1, 2, 3);
    const info = await probe(ffmpeg, input);

    expect(info.format.format_name).to.equal("mov,mp4");
    expect(info.streams).to.have.lengthOf(1);
    expect(input.byteLength, "caller's buffer is not detached").to.equal(3);
    expect(ffmpeg.probes[0].args).to.include.members(["-show_format", "-show_streams", "json"]);
  });

  it("removes its files and directory", async () => {
    const ffmpeg = new FakeFFmpeg();
    ffmpeg.onRun = (args) => {
      ffmpeg.files.set(args[args.indexOf("-o") + 1], '{"format":{}}');
      return 0;
    };
    await probe(ffmpeg, bytes(1));
    expect(ffmpeg.files.size).to.equal(0);
    expect([...ffmpeg.dirs]).to.deep.equal(["/"]);
  });

  it("rejects with the log tail when ffprobe wrote no usable output", async () => {
    const ffmpeg = new FakeFFmpeg();
    ffmpeg.onRun = () => {
      ffmpeg.emit("log", { type: "stderr", message: "Invalid data found when processing input" });
      return 1;
    };
    let error;
    try {
      await probe(ffmpeg, bytes(1));
    } catch (e) {
      error = e;
    }
    expect(error.message).to.match(/probe failed \(exit code 1\)/).and.to.match(/Invalid data found/);
    expect(ffmpeg.files.size).to.equal(0);
    expect(ffmpeg.listeners.log).to.have.lengthOf(0);
  });

  it("treats a good output as success whatever the exit code", async () => {
    const ffmpeg = new FakeFFmpeg();
    ffmpeg.onRun = (args) => {
      ffmpeg.files.set(args[args.indexOf("-o") + 1], '{"format":{"duration":"1.0"}}');
      return -1;
    };
    const info = await probe(ffmpeg, bytes(1));
    expect(info.format.duration).to.equal("1.0");
    expect(info.streams).to.deep.equal([]);
  });

  it("accepts a Blob, a File and a URL, and keeps the file extension", async () => {
    const ffmpeg = new FakeFFmpeg();
    const seen = [];
    ffmpeg.onRun = (args) => {
      seen.push(args[args.indexOf("-show_streams") + 1]);
      ffmpeg.files.set(args[args.indexOf("-o") + 1], '{"format":{}}');
      return 0;
    };
    await probe(ffmpeg, new Blob([bytes(1)]));
    await probe(ffmpeg, new File([bytes(1)], "clip.MP4"));
    await probe(ffmpeg, new URL("data:application/octet-stream;base64,AQID"));
    expect(seen[0]).to.match(/\/input$/);
    expect(seen[1]).to.match(/\/input\.mp4$/);
    expect(seen[2]).to.match(/\/input$/);
  });

  it("rejects an input that is not media", async () => {
    let error;
    try {
      await probe(new FakeFFmpeg(), "video.mp4");
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(TypeError);
  });

  it("passes the timeout and signal to ffprobe", async () => {
    const ffmpeg = new FakeFFmpeg();
    ffmpeg.onRun = (args) => {
      ffmpeg.files.set(args[args.indexOf("-o") + 1], '{"format":{}}');
      return 0;
    };
    const controller = new AbortController();
    await probe(ffmpeg, bytes(1), { timeout: 500, signal: controller.signal });
    expect(ffmpeg.probes[0].timeout).to.equal(500);
    expect(ffmpeg.signals[0]).to.equal(controller.signal);
  });

  it("rejects a signal that is already aborted, before touching the file system", async () => {
    const ffmpeg = new FakeFFmpeg();
    const controller = new AbortController();
    controller.abort();
    let error;
    try {
      await probe(ffmpeg, bytes(1), { signal: controller.signal });
    } catch (e) {
      error = e;
    }
    expect(error.name).to.equal("AbortError");
    expect(ffmpeg.dirs.size).to.equal(1);
  });

  it("rejects a timeout of zero, which would stop ffmpeg at once", async () => {
    let rejected = false;
    try {
      await probe(new FakeFFmpeg(), bytes(1), { timeout: 0 });
    } catch {
      rejected = true;
    }
    expect(rejected).to.be.true;
  });

  it("uses a separate directory for concurrent calls", async () => {
    const ffmpeg = new FakeFFmpeg();
    const dirs = [];
    ffmpeg.onRun = (args) => {
      const out = args[args.indexOf("-o") + 1];
      dirs.push(out.slice(0, out.lastIndexOf("/")));
      ffmpeg.files.set(out, '{"format":{}}');
      return 0;
    };
    await Promise.all([probe(ffmpeg, bytes(1)), probe(ffmpeg, bytes(2))]);
    expect(new Set(dirs).size).to.equal(2);
  });
});

describe("[helpers] transcode()", () => {
  const run = async (options, ret = 0) => {
    const ffmpeg = new FakeFFmpeg();
    ffmpeg.onRun = (args) => {
      if (ret === 0) ffmpeg.files.set(outputOf(args), bytes(9, 9));
      return ret;
    };
    const out = await transcode(ffmpeg, bytes(1), options);
    return { ffmpeg, out, args: ffmpeg.execs[0].args };
  };

  it("builds the command and returns the output bytes", async () => {
    const { out, args } = await run({
      format: "webm",
      videoCodec: "libvpx-vp9",
      audioCodec: "libopus",
      videoBitrate: "500k",
      audioBitrate: 96000,
      width: 640,
      fps: 24,
      sampleRate: 48000,
      channels: 2,
      start: 1.5,
      duration: 4,
      args: ["-crf", "35"],
    });
    expect(out).to.deep.equal(bytes(9, 9));
    expect(args.slice(0, 2)).to.deep.equal(["-ss", "1.5"]);
    expect(args[args.indexOf("-i") - 1]).to.equal("1.5");
    expect(args).to.include.members(["-c:v", "libvpx-vp9", "-c:a", "libopus", "-b:v", "500k", "-b:a", "96000"]);
    expect(args[args.indexOf("-vf") + 1]).to.equal("scale=640:-2");
    expect(args[args.indexOf("-r") + 1]).to.equal("24");
    expect(args[args.indexOf("-ar") + 1]).to.equal("48000");
    expect(args[args.indexOf("-ac") + 1]).to.equal("2");
    expect(args[args.indexOf("-t") + 1]).to.equal("4");
    expect(args.slice(-3, -1)).to.deep.equal(["-crf", "35"]);
    expect(outputOf(args)).to.match(/\/output\.webm$/);
  });

  it("copies the streams no option changes", async () => {
    const all = await run({ format: "mkv", copyStreams: true });
    expect(all.args.join(" ")).to.include("-c:v copy -c:a copy");
    const scaled = await run({ format: "mkv", copyStreams: true, width: 320 });
    expect(scaled.args.join(" ")).to.include("-c:a copy").and.to.not.include("-c:v copy");
    const resampled = await run({ format: "mkv", copyStreams: true, channels: 1 });
    expect(resampled.args.join(" ")).to.include("-c:v copy").and.to.not.include("-c:a copy");
  });

  it("asks for H.264 that players take, unless args choose", async () => {
    const pixels = async (options) => {
      const { args } = await run(options);
      return args.includes("-pix_fmt") ? args[args.lastIndexOf("-pix_fmt") + 1] : null;
    };
    for (const options of [{ format: "mp4" }, { format: "MKV" }, { format: "avi", videoCodec: "libx264" }]) {
      expect(await pixels(options)).to.equal("yuv420p");
    }
    for (const options of [
      { format: "webm" },
      { format: "mp3" },
      { format: "mp4", videoCodec: "libx265" },
      { format: "mp4", noVideo: true },
      { format: "mkv", copyStreams: true },
      { format: "mp4", args: ["-c:v", "libx265"] },
      { format: "mp4", args: ["-c", "copy"] },
      { format: "mp4", args: ["-profile:v", "high10"] },
    ]) {
      expect(await pixels(options)).to.equal(null);
    }
    expect(await pixels({ format: "mp4", args: ["-pix_fmt", "yuv444p"] })).to.equal("yuv444p");
  });

  it("keeps the input's pixel format when H.264 for players fails", async () => {
    const ffmpeg = new FakeFFmpeg();
    ffmpeg.onRun = (args) => {
      if (args.includes("yuv420p")) return 1;
      ffmpeg.files.set(outputOf(args), bytes(7));
      return 0;
    };
    expect(await transcode(ffmpeg, bytes(1), { format: "mp4" })).to.deep.equal(bytes(7));
    expect(ffmpeg.execs).to.have.lengthOf(2);
  });

  it("encodes when the container cannot hold the copied streams", async () => {
    const ffmpeg = new FakeFFmpeg();
    ffmpeg.onRun = (args) => {
      if (args.includes("copy")) return 1;
      ffmpeg.files.set(outputOf(args), bytes(7));
      return 0;
    };
    const out = await transcode(ffmpeg, bytes(1), { format: "webm", copyStreams: true });
    expect(out).to.deep.equal(bytes(7));
    expect(ffmpeg.execs).to.have.lengthOf(2);
    expect(ffmpeg.execs[1].args).to.not.include("copy");
  });

  describe("browserCodecs", () => {
    // Fails every command that has one of `missing` in its arguments.
    const convert = async (options, { stream, missing = [] }) => {
      const ffmpeg = new FakeFFmpeg();
      ffmpeg.onRun = (args) => {
        const probed = args.indexOf("-o");
        if (probed !== -1) {
          ffmpeg.files.set(args[probed + 1], JSON.stringify({ streams: stream ? [stream] : [] }));
          return 0;
        }
        if (missing.some((name) => args.includes(name))) return 1;
        ffmpeg.files.set(outputOf(args), bytes(5));
        return 0;
      };
      await transcode(ffmpeg, bytes(1), { browserCodecs: true, ...options });
      return ffmpeg.execs.map(({ args }) => {
        const at = args.indexOf("-i");
        const codec = (list) => (list.includes("-c:v") ? list[list.indexOf("-c:v") + 1] : null);
        return [codec(args.slice(0, at)), codec(args.slice(at))];
      });
    };
    const h264 = { codec_name: "h264", pix_fmt: "yuv420p" };

    it("decodes and encodes in the browser", async () => {
      expect(await convert({ format: "mp4" }, { stream: h264 })).to.deep.equal([["h264_webcodecs", "h264_webcodecs"]]);
      expect(await convert({ format: "webm" }, { stream: h264 })).to.deep.equal([["h264_webcodecs", "vp9_webcodecs"]]);
      expect(await convert({ format: "mp4", videoCodec: "libx265" }, { stream: h264 })).to.deep.equal([
        ["h264_webcodecs", "hevc_webcodecs"],
      ]);
    });

    it("falls back to the core's codecs", async () => {
      const stream = { codec_name: "hevc", pix_fmt: "yuv420p" };
      expect(await convert({ format: "mp4" }, { stream, missing: ["hevc_webcodecs"] })).to.deep.equal([
        ["hevc_webcodecs", "h264_webcodecs"],
        [null, "h264_webcodecs"],
      ]);
      const missing = ["h264_webcodecs"];
      expect(await convert({ format: "mp4", videoCodec: "libx264" }, { stream: h264, missing })).to.deep.equal([
        ["h264_webcodecs", "h264_webcodecs"],
        [null, "h264_webcodecs"],
        [null, "libx264"],
      ]);
    });

    it("decodes other codecs and pixel formats in the core", async () => {
      for (const stream of [
        { codec_name: "vp8", pix_fmt: "yuv420p" },
        { codec_name: "hevc", pix_fmt: "yuv420p10le" },
      ]) {
        expect(await convert({ format: "mp4" }, { stream })).to.deep.equal([[null, "h264_webcodecs"]]);
      }
    });

    it("leaves copied streams, other formats and audio alone", async () => {
      expect(await convert({ format: "mkv", copyStreams: true }, { stream: h264 })).to.deep.equal([[null, "copy"]]);
      expect(await convert({ format: "gif" }, { stream: h264 })).to.deep.equal([[null, null]]);
      expect(await convert({ format: "mp4" }, {})).to.deep.equal([[null, null]]);
      expect(await convert({ format: "mp4", noVideo: true }, { stream: h264 })).to.deep.equal([[null, null]]);
    });

    it("is used when the streams cannot be copied", async () => {
      const options = { format: "webm", copyStreams: true };
      expect(await convert(options, { stream: h264, missing: ["copy"] })).to.deep.equal([
        [null, "copy"],
        ["h264_webcodecs", "vp9_webcodecs"],
      ]);
    });
  });

  describe("with several instances", () => {
    const h264 = { start_time: "0.100000" };
    // Runs with three instances. `packets` are the keyframes ffprobe finds.
    const convert = async (options, { streams = [h264], duration = "12.0", packets, fail } = {}) => {
      const found = packets ?? [
        { pts_time: "3.500000", flags: "K__" },
        { pts_time: "7.000000", flags: "K__" },
      ];
      const pool = [new FakeFFmpeg(), new FakeFFmpeg(), new FakeFFmpeg()];
      for (const ffmpeg of pool) {
        ffmpeg.onRun = (args) => {
          const probed = args.indexOf("-o");
          if (probed !== -1) {
            const answer =
              args.includes("-read_intervals") ? { packets: found } : { streams, format: { start_time: "0.0", duration } };
            ffmpeg.files.set(args[probed + 1], JSON.stringify(answer));
            return 0;
          }
          if (fail?.(args)) return 1;
          ffmpeg.onProgress?.({ progress: 0, time: 3e6 });
          if (args.includes("concat")) ffmpeg.list = ffmpeg.files.get(args[args.indexOf("concat") + 2]);
          ffmpeg.files.set(outputOf(args), bytes(5));
          return 0;
        };
      }
      const out = await transcode(pool, bytes(1), { format: "mp4", ...options });
      expect(out).to.deep.equal(bytes(5));
      for (const ffmpeg of pool) {
        expect(ffmpeg.files.size).to.equal(0);
        expect([...ffmpeg.dirs]).to.deep.equal(["/"]);
      }
      return pool;
    };
    const commands = (pool) => pool.map((ffmpeg) => ffmpeg.execs.map(({ args }) => args.join(" ")));

    it("encodes a part on each and joins them with the audio", async () => {
      const pool = await convert({
        width: 640,
        audioBitrate: "96k",
        args: ["-crf", "20", "-movflags", "+faststart"],
      });
      const [[one, join], [two], [three]] = commands(pool);
      const video = "-map 0:v:0 -c:v libx264 -pix_fmt yuv420p -vf scale=640:-2 -crf 20";
      expect(one).to.match(/^-ss 0\.100000 -t 3\.400000 -i \S+ /).and.to.include(video);
      expect(two).to.match(/^-ss 3\.500000 -t 3\.500000 -i \S+ /).and.to.include(video);
      expect(three).to.match(/^-ss 7\.000000 -i \S+ /).and.to.include(video);
      expect(join).to.match(/^-itsoffset 0\.100000 -f concat -i \S+ -vn -i \S+ /);
      expect(join).to.include("-c:v copy -b:a 96k -movflags +faststart").and.to.not.include("-crf");
      expect(pool[0].list).to.equal(
        "file part0.mp4\nduration 3.400000\nfile part1.mp4\nduration 3.500000\nfile part2.mp4"
      );
    });

    it("reports the time in the whole video", async () => {
      const seen = [];
      await convert({ onProgress: (event) => seen.push(event) });
      expect(seen.map(({ time }) => time)).to.deep.equal([3.1e6, 6.1e6, 9.1e6, 12e6]);
      expect(seen.at(-1).progress).to.equal(1);
    });

    it("encodes the audio when it cannot be copied", async () => {
      const [[, copied, encoded]] = commands(
        await convert({ copyStreams: true, width: 640 }, { fail: (args) => args.join(" ").includes("-c:a copy") })
      );
      expect(copied).to.include("concat").and.to.include("-c:a copy");
      expect(encoded).to.include("concat").and.to.not.include("-c:a copy");
    });

    for (const [name, options, media] of [
      ["an option that needs the whole video", { fps: 24 }],
      ["a filter in args", { args: ["-vf", "reverse"] }],
      ["a trim", { start: 2 }],
      ["a copied video stream", { format: "mkv", copyStreams: true }],
      ["a format without video", { format: "gif" }],
      ["a short video", {}, { duration: "3.0" }],
      ["a video without other keyframes", {}, { packets: [{ pts_time: "0.100000", flags: "K__" }] }],
      ["a video with cover art", {}, { streams: [h264, h264] }],
    ]) {
      it(`uses only the first for ${name}`, async () => {
        const [first, second, third] = commands(await convert(options, media));
        expect(first).to.have.lengthOf(1);
        expect(first[0]).to.not.include("concat");
        expect([second, third]).to.deep.equal([[], []]);
      });
    }

    it("converts in one piece when a part fails", async () => {
      const [first] = commands(await convert({}, { fail: (args) => args.includes("7.000000") }));
      expect(first).to.have.lengthOf(2);
      expect(first[1]).to.match(/^-i /).and.to.not.include("concat");
    });
  });

  it("drops streams on request", async () => {
    const { args } = await run({ format: "mp3", noVideo: true });
    expect(args).to.include("-vn");
    const audio = await run({ format: "mp4", noAudio: true });
    expect(audio.args).to.include("-an");
  });

  it("rejects with the exit code, and cleans up", async () => {
    const ffmpeg = new FakeFFmpeg();
    ffmpeg.onRun = () => {
      ffmpeg.emit("log", { type: "stderr", message: "Unknown encoder 'nope'" });
      return 1;
    };
    let error;
    try {
      await transcode(ffmpeg, bytes(1), { format: "mp4", videoCodec: "nope" });
    } catch (e) {
      error = e;
    }
    expect(error.message).to.match(/transcode failed \(exit code 1\)/).and.to.match(/Unknown encoder/);
    expect(ffmpeg.files.size).to.equal(0);
    expect([...ffmpeg.dirs]).to.deep.equal(["/"]);
  });

  it("reports the progress of its own command", async () => {
    const ffmpeg = new FakeFFmpeg();
    const seen = [];
    ffmpeg.onRun = (args) => {
      ffmpeg.onProgress({ progress: 0.5, time: 1 });
      ffmpeg.emit("progress", { progress: 1, time: 2 });
      ffmpeg.files.set(outputOf(args), bytes(1));
      return 0;
    };
    await transcode(ffmpeg, bytes(1), { format: "mp4", onProgress: (e) => seen.push(e.progress) });
    expect(seen).to.deep.equal([0.5]);
  });

  for (const [name, options] of [
    ["a missing format", {}],
    ["a format that is not an extension", { format: "mp4 -f null" }],
    ["a negative width", { format: "mp4", width: -1 }],
    ["a zero fps", { format: "mp4", fps: 0 }],
    ["a negative start", { format: "mp4", start: -1 }],
  ]) {
    it(`rejects ${name} before touching the file system`, async () => {
      const ffmpeg = new FakeFFmpeg();
      let rejected = false;
      try {
        await transcode(ffmpeg, bytes(1), options);
      } catch {
        rejected = true;
      }
      expect(rejected).to.be.true;
      expect(ffmpeg.execs).to.have.lengthOf(0);
      expect(ffmpeg.dirs.size).to.equal(1);
    });
  }
});

describe("[helpers] extractFrames()", () => {
  const run = async (options, frames = 3) => {
    const ffmpeg = new FakeFFmpeg();
    ffmpeg.onRun = (args) => {
      const pattern = outputOf(args);
      for (let i = 1; i <= frames; i++) {
        ffmpeg.files.set(pattern.replace("%06d", String(i).padStart(6, "0")), bytes(i));
      }
      return 0;
    };
    const out = await extractFrames(ffmpeg, bytes(1), options);
    return { ffmpeg, out, args: ffmpeg.execs[0].args };
  };

  it("returns the frames in order and cleans up", async () => {
    const { ffmpeg, out } = await run({});
    expect(out).to.deep.equal([bytes(1), bytes(2), bytes(3)]);
    expect(ffmpeg.files.size).to.equal(0);
  });

  it("defaults to png and builds the filter chain", async () => {
    const { args } = await run({ fps: 2, width: 320, height: 180, count: 4, start: 3, duration: 5 });
    expect(outputOf(args)).to.match(/frame-%06d\.png$/);
    expect(args.join(" ")).to.include("-pred up -compression_level 3");
    expect(args.slice(0, 2)).to.deep.equal(["-ss", "3"]);
    expect(args[args.indexOf("-vf") + 1]).to.equal("fps=2,scale=320:180");
    expect(args[args.indexOf("-frames:v") + 1]).to.equal("4");
    expect(args[args.indexOf("-t") + 1]).to.equal("5");
    expect(args).to.include("-an");
  });

  it("drops all but keyframes before the decoder on request", async () => {
    const { args } = await run({ keyframesOnly: true, start: 3 });
    const input = args.indexOf("-i");
    expect(args.slice(0, input)).to.deep.equal(["-ss", "3", "-bsf:v", "noise=drop=not(key)"]);
    expect(args[args.indexOf("-fps_mode") + 1]).to.equal("passthrough");
    expect(args.indexOf("-fps_mode")).to.be.greaterThan(input);
  });

  it("decodes every frame by default", async () => {
    const { args } = await run({ fps: 1 });
    expect(args).not.to.include.members(["-bsf:v"]);
    expect(args).not.to.include.members(["-fps_mode"]);
  });

  it("sets a quality for jpg", async () => {
    const { args } = await run({ format: "jpg" });
    expect(outputOf(args)).to.match(/\.jpg$/);
    expect(args[args.indexOf("-q:v") + 1]).to.equal("2");
  });

  it("orders frames numerically past the padded width", async () => {
    const ffmpeg = new FakeFFmpeg();
    ffmpeg.onRun = (args) => {
      const pattern = outputOf(args);
      for (const n of [999999, 1000000, 2]) {
        ffmpeg.files.set(pattern.replace("%06d", String(n).padStart(6, "0")), bytes(n % 256));
      }
      return 0;
    };
    const out = await extractFrames(ffmpeg, bytes(1));
    expect(out.map((f) => f[0])).to.deep.equal([2, 999999 % 256, 1000000 % 256]);
  });

  it("returns an empty list when ffmpeg wrote no frames", async () => {
    const { out } = await run({}, 0);
    expect(out).to.deep.equal([]);
  });

  it("rejects an unknown format and a bad count", async () => {
    for (const options of [{ format: "bmp" }, { count: 0 }]) {
      let rejected = false;
      try {
        await extractFrames(new FakeFFmpeg(), bytes(1), options);
      } catch {
        rejected = true;
      }
      expect(rejected).to.be.true;
    }
  });
});

// A browser, as far as the helpers can tell, with a core that can mount.
class MountingFFmpeg extends FakeFFmpeg {
  mounts = new Map();
  mounted = [];
  written = [];
  canMount = true;

  async mount(fsType, { blobs }, mountPoint) {
    if (!this.canMount) return false;
    this.mounted.push({ fsType, mountPoint, blobs });
    this.mounts.set(mountPoint, blobs);
    return true;
  }
  async unmount(mountPoint) {
    if (!this.mounts.delete(mountPoint)) throw new Error("not mounted");
    return true;
  }
  async writeFile(path, data) {
    this.written.push(path);
    return super.writeFile(path, data);
  }
  async listDir(path) {
    const nodes = await super.listDir(path);
    for (const dir of this.dirs) {
      if (dir.startsWith(`${path}/`)) nodes.push({ name: dir.slice(path.length + 1), isDir: true });
    }
    return nodes;
  }
  async deleteDir(path) {
    if (this.mounts.has(path)) throw new Error("busy");
    if ([...this.dirs].some((dir) => dir.startsWith(`${path}/`))) throw new Error("not empty");
    return super.deleteDir(path);
  }
}

const asBrowser = () => {
  let versions;
  beforeEach(() => {
    versions = Object.getOwnPropertyDescriptor(process, "versions");
    Object.defineProperty(process, "versions", { configurable: true, value: {} });
  });
  afterEach(() => Object.defineProperty(process, "versions", versions));
};

const probing = (ffmpeg) => {
  ffmpeg.onRun = (args) => {
    ffmpeg.files.set(args[args.indexOf("-o") + 1], '{"format":{}}');
    return 0;
  };
  return ffmpeg;
};

const inputOf = (ffmpeg) => {
  const args = ffmpeg.probes[0].args;
  return args[args.indexOf("-show_streams") + 1];
};

const expectClean = (ffmpeg) => {
  expect(ffmpeg.mounts.size).to.equal(0);
  expect(ffmpeg.files.size).to.equal(0);
  expect([...ffmpeg.dirs]).to.deep.equal(["/"]);
};

describe("[helpers] File and Blob inputs in the browser", () => {
  asBrowser();

  it("mounts a File instead of copying it, and unmounts", async () => {
    const ffmpeg = probing(new MountingFFmpeg());
    const file = new File([bytes(1, 2)], "clip.MP4");
    await probe(ffmpeg, file);

    const [{ fsType, mountPoint, blobs }] = ffmpeg.mounted;
    expect(fsType).to.equal("WORKERFS");
    expect(blobs).to.deep.equal([{ name: "input.mp4", data: file }]);
    expect(inputOf(ffmpeg)).to.equal(`${mountPoint}/input.mp4`);
    expect(ffmpeg.written).to.deep.equal([]);
    expectClean(ffmpeg);
  });

  it("keeps outputs outside the read-only mount", async () => {
    const ffmpeg = new MountingFFmpeg();
    await extractFrames(ffmpeg, new Blob([bytes(1)]), { count: 1 });
    expect(outputOf(ffmpeg.execs[0].args)).not.to.include(ffmpeg.mounted[0].mountPoint);
    expectClean(ffmpeg);
  });

  it("copies for transcode(), which reads the whole input", async () => {
    const ffmpeg = new MountingFFmpeg();
    ffmpeg.onRun = (args) => {
      ffmpeg.files.set(outputOf(args), bytes(9));
      return 0;
    };
    await transcode(ffmpeg, new Blob([bytes(1)]), { format: "mp4" });
    expect(ffmpeg.mounted).to.have.lengthOf(0);
    expect(ffmpeg.written).to.have.lengthOf(1);
    expectClean(ffmpeg);
  });

  it("unmounts when the command fails", async () => {
    const ffmpeg = new MountingFFmpeg();
    ffmpeg.onRun = () => 1;
    let error;
    try {
      await extractFrames(ffmpeg, new Blob([bytes(1)]), { count: 1 });
    } catch (e) {
      error = e;
    }
    expect(error.message).to.match(/extractFrames failed/);
    expectClean(ffmpeg);
  });

  it("mounts for extractFrames() only when count or duration can end it early", async () => {
    for (const [options, mounts] of [
      [{ count: 1 }, 1],
      [{ duration: 1 }, 1],
      [{}, 0],
      [{ fps: 1, start: 1 }, 0],
    ]) {
      const ffmpeg = new MountingFFmpeg();
      await extractFrames(ffmpeg, new Blob([bytes(1)]), options);
      expect(ffmpeg.mounted, JSON.stringify(options)).to.have.lengthOf(mounts);
      expectClean(ffmpeg);
    }
  });

  it("copies when the core cannot mount", async () => {
    const ffmpeg = probing(new MountingFFmpeg());
    ffmpeg.canMount = false;
    await probe(ffmpeg, new File([bytes(1)], "clip.mp4"));
    expect(ffmpeg.written).to.deep.equal([inputOf(ffmpeg)]);
    expectClean(ffmpeg);
  });

  it("copies when the object has no mount()", async () => {
    const ffmpeg = probing(new FakeFFmpeg());
    await probe(ffmpeg, new Blob([bytes(1)]));
    expect(inputOf(ffmpeg)).to.match(/\/input$/);
    expect([...ffmpeg.dirs]).to.deep.equal(["/"]);
  });

  it("copies a Uint8Array and a URL", async () => {
    for (const input of [bytes(1), new URL("data:application/octet-stream;base64,AQID")]) {
      const ffmpeg = probing(new MountingFFmpeg());
      await probe(ffmpeg, input);
      expect(ffmpeg.mounted).to.have.lengthOf(0);
      expect(ffmpeg.written).to.have.lengthOf(1);
    }
  });

  it("stops when the signal aborts during the mount", async () => {
    const ffmpeg = probing(new MountingFFmpeg());
    const controller = new AbortController();
    const mount = ffmpeg.mount.bind(ffmpeg);
    ffmpeg.mount = async (...args) => {
      controller.abort();
      return mount(...args);
    };
    let error;
    try {
      await probe(ffmpeg, new Blob([bytes(1)]), { signal: controller.signal });
    } catch (e) {
      error = e;
    }
    expect(error.name).to.equal("AbortError");
    expect(ffmpeg.probes).to.have.lengthOf(0);
    expectClean(ffmpeg);
  });
});

describe("[helpers] File and Blob inputs under Node.js", () => {
  it("never mounts, which would abort the core", async () => {
    const ffmpeg = probing(new MountingFFmpeg());
    await probe(ffmpeg, new File([bytes(1)], "clip.mp4"));
    expect(ffmpeg.mounted).to.have.lengthOf(0);
    expect(ffmpeg.written).to.have.lengthOf(1);
  });
});
