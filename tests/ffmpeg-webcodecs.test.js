// The WebCodecs codecs of the JSPI core. VP9, since Playwright's Chromium has
// no H.264.
describe(`FFmpeg ${FFMPEG_TYPE} WebCodecs`, function () {
  const WIDTH = 320;
  const HEIGHT = 240;
  const FRAMES = 60;
  const SOURCE = [
    "-f", "lavfi", "-i", `testsrc2=size=${WIDTH}x${HEIGHT}:rate=30`,
    "-frames:v", `${FRAMES}`, "-pix_fmt", "yuv420p",
  ];
  let ffmpeg;
  let logs = [];

  const exec = async (...args) => {
    logs = [];
    const ret = await ffmpeg.exec(args);
    expect(ret, logs.join("\n")).to.equal(0);
  };

  const packets = async (path) => {
    const ret = await ffmpeg.ffprobe([
      "-v", "error", "-count_frames", "-show_entries",
      "stream=codec_type,nb_read_frames:packet=codec_type,pts_time,dts,flags",
      "-of", "json", path,
      "-o", "probe.json",
    ]);
    expect(ret).to.equal(0);
    return JSON.parse(await ffmpeg.readFile("probe.json", "utf8"));
  };

  const check = async (path) => {
    const { streams, packets_and_frames, packets: list } = await packets(path);
    expect(Number(streams[0].nb_read_frames)).to.equal(FRAMES);
    const dts = (list ?? packets_and_frames.filter((p) => p.type === "packet"))
      .map((p) => Number(p.dts));
    expect(dts).to.deep.equal([...dts].sort((a, b) => a - b));
  };

  before(async function () {
    const supported =
      typeof VideoEncoder !== "undefined" &&
      (
        await VideoEncoder.isConfigSupported({
          codec: "vp09.00.31.08",
          width: WIDTH,
          height: HEIGHT,
        })
      ).supported;
    if (!supported) this.skip();
    ffmpeg = new FFmpegWASM.FFmpeg();
    ffmpeg.on("log", ({ message }) => logs.push(message));
    await ffmpeg.load({ coreURL: CORE_URL });
    await exec(...SOURCE, "-c:v", "libvpx", "source.webm");
  });

  after(() => ffmpeg?.terminate());

  it("encodes VP9", async () => {
    await exec(...SOURCE, "-c:v", "vp9_webcodecs", "out.webm");
    await check("out.webm");
  });

  it("encodes VP9 for a short delay", async () => {
    await exec(
      ...SOURCE, "-c:v", "vp9_webcodecs", "-latency", "realtime", "low.webm"
    );
    await check("low.webm");
  });

  // On the page instead of in the wrapper's worker, to see what the core asks
  // the browser for.
  it("passes -latency to the browser", async () => {
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.onload = resolve;
      script.onerror = reject;
      script.src = CORE_URL;
      document.head.append(script);
    });
    const core = await window.createFFmpegCore();
    const { configure } = VideoEncoder.prototype;
    let modes;
    VideoEncoder.prototype.configure = function (config) {
      modes.push(config.latencyMode);
      return configure.call(this, config);
    };
    try {
      for (const [args, mode] of [
        [[], undefined],
        [["-latency", "realtime"], "realtime"],
      ]) {
        modes = [];
        const ret = await core.exec(
          ...SOURCE, "-c:v", "vp9_webcodecs", ...args, "out.webm"
        );
        expect(ret).to.equal(0);
        expect(modes).to.not.be.empty;
        expect(new Set(modes)).to.deep.equal(new Set([mode]));
      }
    } finally {
      VideoEncoder.prototype.configure = configure;
    }
  });

  it("decodes and encodes VP9, twice", async () => {
    for (const out of ["a.mp4", "b.mp4"]) {
      await exec(
        "-c:v", "vp9_webcodecs", "-i", "out.webm",
        "-c:v", "vp9_webcodecs", "-g", "15", out
      );
      await check(out);
    }
  });

  it("keeps audio and forced keyframes", async () => {
    await exec(
      ...SOURCE.slice(0, 4), "-f", "lavfi", "-i", "sine", "-t", "2",
      "-pix_fmt", "yuv420p", "-c:v", "vp9_webcodecs",
      "-force_key_frames", "1", "-c:a", "libopus", "av.webm"
    );
    const { streams, packets: list, packets_and_frames } =
      await packets("av.webm");
    expect(streams.map((s) => s.codec_type)).to.have.members([
      "video",
      "audio",
    ]);
    const keys = (list ?? packets_and_frames)
      .filter((p) => p.codec_type === "video" && p.flags?.startsWith("K"))
      .map((p) => Number(p.pts_time));
    expect(keys).to.include(1);
  });

  it("is what transcode() uses with browserCodecs", async () => {
    const input = await ffmpeg.readFile("out.webm");
    logs = [];
    const output = await FFmpegWASM.transcode(ffmpeg, input, {
      format: "webm",
      width: 160,
      browserCodecs: true,
    });
    const mapping = logs.filter((l) => l.includes("->")).join("\n");
    expect(mapping).to.include("(vp9_webcodecs) -> vp9 (vp9_webcodecs)");
    await ffmpeg.writeFile("small.webm", output);
    await check("small.webm");
  });

  it("ends a command whose input is damaged", async () => {
    await exec(
      "-i", "out.webm", "-c", "copy", "-bsf:v", "noise=amount=100", "bad.webm"
    );
    const start = performance.now();
    // Some browsers conceal the damage, so either exit code is fine.
    await ffmpeg.exec(
      ["-c:v", "vp9_webcodecs", "-i", "bad.webm", "-f", "null", "-"],
      30000
    );
    expect(performance.now() - start).to.be.below(20000);
    await exec("-c:v", "vp9_webcodecs", "-i", "out.webm", "-f", "null", "-");
  });

  it("fails when the browser decoder gives no pictures", async () => {
    // Random data in packets marked as VP9 keyframes.
    await exec(
      "-i", "out.webm", "-c", "copy", "-bsf:v", "noise=amount=1", "noise.webm"
    );
    const ret = await ffmpeg.exec(
      ["-c:v", "vp9_webcodecs", "-i", "noise.webm", "-f", "null", "-"],
      30000
    );
    expect(ret).to.not.equal(0);
  });

  // IVF has no colour tags of its own, so these come from the stream.
  it("keeps the colour tags", async () => {
    await exec(
      ...SOURCE.slice(0, 6), "-vf", "setparams=range=pc:colorspace=bt470bg",
      "-pix_fmt", "yuv420p", "-c:v", "vp9_webcodecs", "tags.ivf"
    );
    const ret = await ffmpeg.ffprobe([
      "-v", "error", "-show_entries", "stream=color_range,color_space",
      "-of", "json", "tags.ivf", "-o", "tags.json",
    ]);
    expect(ret).to.equal(0);
    const { streams } = JSON.parse(await ffmpeg.readFile("tags.json", "utf8"));
    expect(streams[0]).to.include({ color_range: "pc", color_space: "bt470bg" });
  });

  it("does not change the default codecs", async () => {
    await exec("-i", "out.webm", "default.webm");
    const mapping = logs.filter((l) => l.includes("->")).join("\n");
    expect(mapping).to.include("libvpx-vp9");
    expect(mapping).not.to.include("webcodecs");
  });

  it("stops at the timeout, then runs another command", async () => {
    const start = performance.now();
    const ret = await ffmpeg.exec(
      ["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30", "-t", "600",
        "-pix_fmt", "yuv420p", "-c:v", "vp9_webcodecs", "long.webm"],
      1000
    );
    expect(ret).to.equal(1);
    expect(performance.now() - start).to.be.below(10000);
    await exec(...SOURCE, "-c:v", "vp9_webcodecs", "after.webm");
    await check("after.webm");
  });

  it("runs a command after an aborted one", async function () {
    // The signal reaches a running command through a SharedArrayBuffer.
    if (!crossOriginIsolated) this.skip();
    const controller = new AbortController();
    const onProgress = () => controller.abort();
    ffmpeg.on("progress", onProgress);
    const long = ffmpeg.exec(
      ["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30", "-t", "600",
        "-pix_fmt", "yuv420p", "-c:v", "vp9_webcodecs", "long.webm"],
      undefined,
      { signal: controller.signal }
    );
    let error;
    await long.catch((e) => (error = e));
    ffmpeg.off("progress", onProgress);
    expect(error?.name).to.equal("AbortError");
    await exec(...SOURCE, "-c:v", "vp9_webcodecs", "after.webm");
    await check("after.webm");
  });
});
