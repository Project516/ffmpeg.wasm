const { FFmpeg, probe, transcode, extractFrames } = window.FFmpegWASM;

const genName = (name) => `[ffmpeg][${FFMPEG_TYPE}] ${name}`;

const createFFmpeg = async () => {
  const ffmpeg = new FFmpeg();
  await ffmpeg.load({
    coreURL: CORE_URL,
    thread: FFMPEG_TYPE === "mt",
  });
  return ffmpeg;
};

describe(genName("concurrent load()"), () => {
  it("resolves first=true for exactly one of two concurrent load() calls", async () => {
    const ffmpeg = new FFmpeg();
    const config = { coreURL: CORE_URL, thread: FFMPEG_TYPE === "mt" };
    try {
      const [a, b] = await Promise.all([
        ffmpeg.load(config),
        ffmpeg.load(config),
      ]);
      expect([a, b].filter(Boolean)).to.have.lengthOf(1);
    } finally {
      ffmpeg.terminate();
    }
  });
});

describe(genName("core trap"), function () {
  // No known command traps the core, so a stand-in worker answers with one.
  const trappingWorker = URL.createObjectURL(
    new Blob(
      [
        `self.onmessage = ({ data: { id, type } }) =>
          postMessage(type === "LOAD" ?
            { id, type, data: true } :
            { id, type: "ERROR", data: "RuntimeError: unreachable" });`,
      ],
      { type: "text/javascript" }
    )
  );

  it("rejects the call, unloads, and loads again", async () => {
    const ffmpeg = new FFmpeg();
    try {
      await ffmpeg.load({ classWorkerURL: trappingWorker });
      expect(ffmpeg.loaded).to.be.true;

      let error;
      try {
        await ffmpeg.exec(["-version"]);
      } catch (e) {
        error = e;
      }
      expect(error).to.match(/^RuntimeError: unreachable/);
      expect(ffmpeg.loaded).to.be.false;

      let notLoaded;
      try {
        await ffmpeg.listDir("/");
      } catch (e) {
        notLoaded = e;
      }
      expect(String(notLoaded)).to.include("not loaded");

      await ffmpeg.load({ coreURL: CORE_URL, thread: FFMPEG_TYPE === "mt" });
      expect(ffmpeg.loaded).to.be.true;
      expect(await ffmpeg.exec(["-version"])).to.equal(0);
    } finally {
      ffmpeg.terminate();
    }
  });

  it("keeps the instance loaded after an ordinary error", async () => {
    const ffmpeg = await createFFmpeg();
    try {
      let rejected = false;
      try {
        await ffmpeg.listDir("/does-not-exist");
      } catch {
        rejected = true;
      }
      expect(rejected).to.be.true;
      expect(ffmpeg.loaded).to.be.true;
      expect(await ffmpeg.exec(["-version"])).to.equal(0);
    } finally {
      ffmpeg.terminate();
    }
  });
});

describe(
  genName(
    "FFmpeg directory APIs (createDir(), listDir(), deleteDir(), rename())"
  ),
  function () {
    let ffmpeg;

    before(async () => {
      ffmpeg = await createFFmpeg();
    });

    after(() => {
      ffmpeg.terminate();
    });

    it("should create a dir", async () => {
      await ffmpeg.createDir("/dir1");
      const files = await ffmpeg.listDir("/");
      expect(files.map(({ name }) => name)).to.include("dir1");
    });

    it("should delete a dir", async () => {
      await ffmpeg.createDir("/dir2");
      await ffmpeg.deleteDir("/dir2");
      const files = await ffmpeg.listDir("/");
      expect(files.map(({ name }) => name)).to.not.include("dir2");
    });

    it("should rename a dir", async () => {
      await ffmpeg.createDir("/dir3");
      await ffmpeg.rename("/dir3", "/dir4");
      const files = await ffmpeg.listDir("/");
      expect(files.map(({ name }) => name)).to.not.include("dir3");
      expect(files.map(({ name }) => name)).to.include("dir4");
    });
  }
);

describe(
  genName(
    "FFmpeg files APIs (readFile(), writeFile(), deleteFile(), rename())"
  ),
  function () {
    let ffmpeg;

    before(async () => {
      ffmpeg = await createFFmpeg();
    });

    after(() => {
      ffmpeg.terminate();
    });

    it("should write/read a text file", async () => {
      const text = "foo";
      await ffmpeg.writeFile("/file1", text);
      const data = await ffmpeg.readFile("/file1", "utf8");
      const files = await ffmpeg.listDir("/");
      expect(files.map(({ name }) => name)).to.include("file1");
      expect(data).to.equal(text);
    });

    it("should write a binary file", async () => {
      const bin = [1, 2, 3];
      await ffmpeg.writeFile("/file2", Uint8Array.from(bin));
      const data = await ffmpeg.readFile("/file2");
      const files = await ffmpeg.listDir("/");
      expect(files.map(({ name }) => name)).to.include("file2");
      expect(data).to.deep.equal(Uint8Array.from(bin));
    });
  }
);

describe(
  genName("FFmpeg chunked file APIs (open(), read(), write(), close())"),
  function () {
    let ffmpeg;

    before(async () => {
      ffmpeg = await createFFmpeg();
    });

    after(() => {
      ffmpeg.terminate();
    });

    it("should write in chunks and read the file back", async () => {
      const fd = await ffmpeg.open("/chunked1", "w");
      expect(await ffmpeg.write(fd, Uint8Array.from([1, 2, 3]))).to.equal(3);
      expect(await ffmpeg.write(fd, Uint8Array.from([4, 5]))).to.equal(2);
      await ffmpeg.close(fd);
      const data = await ffmpeg.readFile("/chunked1");
      expect(data).to.deep.equal(Uint8Array.from([1, 2, 3, 4, 5]));
    });

    it("should read with a length and an offset", async () => {
      await ffmpeg.writeFile("/chunked2", Uint8Array.from([1, 2, 3, 4, 5]));
      const fd = await ffmpeg.open("/chunked2", "r");
      expect(await ffmpeg.read(fd, 2)).to.deep.equal(Uint8Array.from([1, 2]));
      expect(await ffmpeg.read(fd, 2)).to.deep.equal(Uint8Array.from([3, 4]));
      expect(await ffmpeg.read(fd, 4, 1)).to.deep.equal(
        Uint8Array.from([2, 3, 4, 5])
      );
      expect(await ffmpeg.read(fd, 4, 5)).to.have.length(0);
      expect(await ffmpeg.read(fd, 2 ** 31, 3)).to.deep.equal(
        Uint8Array.from([4, 5])
      );
      await ffmpeg.close(fd);
    });

    it("should reject use of a closed file descriptor", async () => {
      const fd = await ffmpeg.open("/chunked3", "w");
      await ffmpeg.close(fd);
      for (const use of [
        () => ffmpeg.write(fd, Uint8Array.from([1])),
        () => ffmpeg.read(fd, 1),
        () => ffmpeg.close(fd),
      ]) {
        let error;
        try {
          await use();
        } catch (e) {
          error = e;
        }
        expect(error).to.not.equal(undefined);
      }
    });

    it("should transfer written data unless transfer is false", async () => {
      const fd = await ffmpeg.open("/chunked4", "w");
      const kept = Uint8Array.from([1, 2]);
      await ffmpeg.write(fd, kept, undefined, { transfer: false });
      expect(kept.length).to.equal(2);
      const moved = Uint8Array.from([3, 4]);
      await ffmpeg.write(fd, moved);
      expect(moved.length).to.equal(0);
      await ffmpeg.close(fd);
      expect(await ffmpeg.readFile("/chunked4")).to.deep.equal(
        Uint8Array.from([1, 2, 3, 4])
      );
    });
  }
);

describe(genName("FFmpeg.exec()"), function () {
  let ffmpeg;

  before(async () => {
    ffmpeg = await createFFmpeg();
    await ffmpeg.writeFile("video.mp4", b64ToUint8Array(VIDEO_1S_MP4));
  });

  after(() => {
    ffmpeg.terminate();
  });

  it("should output help with exit code 0", async () => {
    let m;
    const listener = ({ message }) => {
      m = message;
    };
    ffmpeg.on("log", listener);
    const ret = await ffmpeg.exec(["-h"]);
    expect(ret).to.equal(0);
    expect(m).to.be.a("string");
    ffmpeg.off("log", listener);
  });

  it("should transcode mp4 to avi", async () => {
    let p;
    const listener = ({ progress }) => {
      p = progress;
    };
    ffmpeg.on("progress", listener);
    const ret = await ffmpeg.exec(["-i", "video.mp4", "video.avi"]);
    expect(ret).to.equal(0);
    expect(p).to.equal(1);
    ffmpeg.off("progress", listener);
  });

  // -re paces input at its native rate, so the job outlasts the timeout.
  it("should stop if timeout", async () => {
    const ret = await ffmpeg.exec(["-re", "-i", "video.mp4", "video.avi"], 1);
    expect(ret).to.equal(1);
  });

  it("stops the running command when the signal aborts", async function () {
    if (!window.crossOriginIsolated) this.skip();
    const controller = new AbortController();
    const started = new Promise((resolve) => {
      const onLog = ({ message }) => {
        if (!message.startsWith("Output #0")) return;
        ffmpeg.off("log", onLog);
        resolve();
      };
      ffmpeg.on("log", onLog);
    });
    // Never ends on its own, so a later call only returns if abort stopped it.
    const running = ffmpeg.exec(
      ["-re", "-f", "lavfi", "-i", "testsrc=size=64x64:rate=10", "-f", "null", "-"],
      -1,
      { signal: controller.signal }
    );
    await started;
    controller.abort();

    let error;
    try {
      await running;
    } catch (e) {
      error = e;
    }
    expect(error.name).to.equal("AbortError");

    const next = await Promise.race([
      ffmpeg.exec(["-version"]),
      new Promise((resolve) => setTimeout(resolve, 10000, "timed out")),
    ]);
    expect(next).to.equal(0);
  });
});

describe(genName("load() from data"), function () {
  it("loads a core passed as bytes and as a Blob", async () => {
    const fetchCore = (url) => fetch(url).then((response) => response.arrayBuffer());
    const coreData = new Uint8Array(await fetchCore(CORE_URL));
    const wasmData = new Blob([await fetchCore(CORE_URL.replace(/\.js$/, ".wasm"))]);
    const ffmpeg = new FFmpeg();
    try {
      expect(await ffmpeg.load({ coreData, wasmData })).to.be.true;
      expect(await ffmpeg.load({ coreData, wasmData })).to.be.false;
      expect(await ffmpeg.exec(["-version"])).to.equal(0);
      ffmpeg.terminate();
      expect(await ffmpeg.load({ coreData, wasmData })).to.be.true;
    } finally {
      ffmpeg.terminate();
    }
  });
});

describe(genName("ES module core"), function () {
  it("loads in the bundled worker", async () => {
    const ffmpeg = new FFmpeg();
    try {
      expect(await ffmpeg.load({ coreURL: CORE_URL.replace("/umd/", "/esm/") })).to.be.true;
      expect(await ffmpeg.exec(["-version"])).to.equal(0);
    } finally {
      ffmpeg.terminate();
    }
  });
});

describe(genName("queued commands"), function () {
  it("run without running out of threads", async () => {
    const ffmpeg = await createFFmpeg();
    try {
      await ffmpeg.writeFile("video.mp4", b64ToUint8Array(VIDEO_1S_MP4));
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          ffmpeg.exec(["-i", "video.mp4", "-c:v", "libx264", `${i}.mp4`])
        )
      );
      expect(results).to.deep.equal(Array(10).fill(0));
    } finally {
      ffmpeg.terminate();
    }
  });
});

describe(genName("multithread core without isolation"), function () {
  it("rejects load() with the reason", async function () {
    if (window.crossOriginIsolated || FFMPEG_TYPE !== "st") this.skip();
    const ffmpeg = new FFmpeg();
    let error;
    try {
      await ffmpeg.load({
        coreURL: `${location.origin}/packages/core-mt/dist/umd/ffmpeg-core.js`,
      });
    } catch (e) {
      error = e;
    } finally {
      ffmpeg.terminate();
    }
    expect(String(error)).to.match(/isolated|SharedArrayBuffer|shared/i);
  });
});

describe(genName("helpers (probe(), transcode(), extractFrames())"), function () {
  let ffmpeg;
  let video;

  before(async () => {
    ffmpeg = await createFFmpeg();
    video = b64ToUint8Array(VIDEO_1S_MP4);
  });

  after(() => {
    ffmpeg.terminate();
  });

  it("should probe a Blob and a File", async () => {
    for (const input of [new Blob([video]), new File([video], "clip.mp4")]) {
      const info = await probe(ffmpeg, input);
      expect(info.format.format_name).to.include("mp4");
      expect(info.streams.some((s) => s.codec_type === "video")).to.be.true;
    }
  });

  it("should read a File without copying it into the file system", async () => {
    const { writeFile } = ffmpeg;
    let writes = 0;
    ffmpeg.writeFile = (...args) => {
      writes++;
      return writeFile(...args);
    };
    try {
      const file = new File([video], "clip.mp4");
      expect((await probe(ffmpeg, file)).format.format_name).to.include("mp4");
      expect(await extractFrames(ffmpeg, file, { count: 2 })).to.have.lengthOf(2);
    } finally {
      ffmpeg.writeFile = writeFile;
    }
    expect(writes).to.equal(0);
  });

  it("should transcode a Uint8Array and leave it usable", async () => {
    const out = await transcode(ffmpeg, video, { format: "avi" });
    expect(out.length).to.not.equal(0);
    expect(video.length).to.not.equal(0);
    const info = await probe(ffmpeg, out);
    expect(info.format.format_name).to.equal("avi");
  });

  it("should extract png frames", async () => {
    const frames = await extractFrames(ffmpeg, video, { count: 2 });
    expect(frames).to.have.lengthOf(2);
    expect(frames[0][1]).to.equal(0x50);
  });

  it("should leave no files behind", async () => {
    const names = (await ffmpeg.listDir("/")).map(({ name }) => name);
    expect(names.filter((n) => n.startsWith("ffmpeg-wasm-job-"))).to.deep.equal([]);
  });
});

// Endless input, so the command cannot finish before the call is settled.
const ENDLESS = ["-f", "lavfi", "-i", "testsrc=d=600:s=16x16", "-f", "null", "-"];

describe(genName("abort signal"), function () {
  it("should reject exec() with an AbortError", async () => {
    const ffmpeg = await createFFmpeg();
    try {
      const controller = new AbortController();
      const pending = ffmpeg.exec(ENDLESS, -1, { signal: controller.signal });
      controller.abort();
      let name;
      try {
        await pending;
      } catch (err) {
        name = err.name;
      }
      expect(name).to.equal("AbortError");
    } finally {
      ffmpeg.terminate();
    }
  });

  it("should reject file calls with an AbortError", async () => {
    const ffmpeg = await createFFmpeg();
    try {
      const controller = new AbortController();
      const pending = ffmpeg.listDir("/", { signal: controller.signal });
      controller.abort();
      let name;
      try {
        await pending;
      } catch (err) {
        name = err.name;
      }
      expect(name).to.equal("AbortError");
    } finally {
      ffmpeg.terminate();
    }
  });
});

describe(genName("FFmpeg.terminate()"), function () {
  const rejection = async (promise) => {
    try {
      await promise;
    } catch (err) {
      return String(err.message ?? err);
    }
    return undefined;
  };

  it("should reject pending calls with the terminate error", async () => {
    const ffmpeg = await createFFmpeg();
    const pending = ffmpeg.exec(ENDLESS);
    ffmpeg.terminate();
    expect(await rejection(pending)).to.match(/terminate/);
  });

  it("should reject calls made after terminate()", async () => {
    const ffmpeg = await createFFmpeg();
    ffmpeg.terminate();
    expect(await rejection(ffmpeg.listDir("/"))).to.match(/not loaded/);
  });

  it("should load again with a fresh file system", async () => {
    const ffmpeg = await createFFmpeg();
    await ffmpeg.writeFile("/before", "x");
    ffmpeg.terminate();
    const config = { coreURL: CORE_URL, thread: FFMPEG_TYPE === "mt" };
    try {
      expect(await ffmpeg.load(config)).to.equal(true);
      const names = (await ffmpeg.listDir("/")).map(({ name }) => name);
      expect(names).to.not.include("before");
    } finally {
      ffmpeg.terminate();
    }
  });

  it("should do nothing when never loaded", () => {
    expect(() => new FFmpeg().terminate()).to.not.throw();
  });
});

describe(genName("load() on a loaded instance"), function () {
  it("should keep the loaded core and its files", async () => {
    const ffmpeg = await createFFmpeg();
    try {
      await ffmpeg.writeFile("/kept.txt", "hello");
      const config = { coreURL: CORE_URL, thread: FFMPEG_TYPE === "mt" };
      expect(await ffmpeg.load(config)).to.equal(false);
      expect(await ffmpeg.readFile("/kept.txt", "utf8")).to.equal("hello");
    } finally {
      ffmpeg.terminate();
    }
  });
});

describe(genName("FFmpeg.exec() exit codes"), function () {
  let ffmpeg;

  before(async () => {
    ffmpeg = await createFFmpeg();
  });

  after(() => {
    ffmpeg.terminate();
  });

  it("should return non-zero for bad arguments, a missing input and an unknown encoder", async () => {
    expect(await ffmpeg.exec(["-definitely-not-an-option"])).to.not.equal(0);
    expect(await ffmpeg.exec(["-i", "missing.mp4", "missing.avi"])).to.not.equal(0);
    expect(
      await ffmpeg.exec(["-f", "lavfi", "-i", "nullsrc=s=16x16:d=0.1", "-c:v", "no-such-encoder", "bad.mp4"])
    ).to.not.equal(0);
  });

  it("should run again after a failure", async () => {
    expect(await ffmpeg.exec(["-definitely-not-an-option"])).to.not.equal(0);
    expect(await ffmpeg.exec(["-f", "lavfi", "-i", "nullsrc=s=16x16:d=0.1", "-f", "null", "-"])).to.equal(0);
  });
});

describe(genName("createOutputStream()"), function () {
  let ffmpeg;

  before(async () => {
    ffmpeg = await createFFmpeg();
  });

  after(() => {
    ffmpeg.terminate();
  });

  const FRAGMENTED = ["-movflags", "frag_keyframe+empty_moov"];
  const SOURCE = ["-f", "lavfi", "-i", "testsrc=d=20:s=320x240", "-c:v", "mpeg4"];

  const collect = async (stream) => {
    const chunks = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    return new Uint8Array(await new Blob(chunks).arrayBuffer());
  };

  const failure = async (promise) => {
    try {
      await promise;
    } catch (e) {
      return e;
    }
    return undefined;
  };

  it("streams an output that decodes, and frees the path", async () => {
    // Twice: the second run reuses the path.
    for (let run = 0; run < 2; run++) {
      const stream = await ffmpeg.createOutputStream("/out.mp4");
      const done = ffmpeg.exec([...SOURCE, ...FRAGMENTED, "/out.mp4"]);
      const data = await collect(stream);
      expect(await done).to.equal(0);
      const names = (await ffmpeg.listDir("/")).map(({ name }) => name);
      expect(names).to.not.include("out.mp4");

      await ffmpeg.writeFile("/joined.mp4", data);
      const errors = [];
      const onLog = ({ message }) => errors.push(message);
      ffmpeg.on("log", onLog);
      const ret = await ffmpeg.exec(["-v", "error", "-xerror", "-i", "/joined.mp4", "-f", "null", "-"]);
      ffmpeg.off("log", onLog);
      expect(ret).to.equal(0);
      expect(errors.filter((m) => !m.startsWith("Aborted"))).to.deep.equal([]);
      await ffmpeg.deleteFile("/joined.mp4");
    }
  });

  it("errors the stream when the command does not write the path", async () => {
    const stream = await ffmpeg.createOutputStream("/unused.mp4");
    const read = failure(collect(stream));
    await ffmpeg.exec(["-version"]);
    const error = await read;
    expect(error).to.be.an.instanceOf(Error);
    expect(error.message).to.include("did not finish writing /unused.mp4");
    const names = (await ffmpeg.listDir("/")).map(({ name }) => name);
    expect(names).to.not.include("unused.mp4");
  });

  it("frees the path when the stream is cancelled", async () => {
    await (await ffmpeg.createOutputStream("/cancel.mp4")).cancel();
    const stream = await ffmpeg.createOutputStream("/cancel.mp4");
    await stream.cancel();
    const names = (await ffmpeg.listDir("/")).map(({ name }) => name);
    expect(names).to.not.include("cancel.mp4");
  });

  it("does not replace an existing file", async () => {
    await ffmpeg.writeFile("/taken", "x");
    expect(await failure(ffmpeg.createOutputStream("/taken"))).to.include("EEXIST");
    expect(await ffmpeg.readFile("/taken", "utf8")).to.equal("x");
    await ffmpeg.deleteFile("/taken");
  });

  it("delivers output while the command runs, and errors on terminate()", async () => {
    const stream = await ffmpeg.createOutputStream("/live.mp4");
    const running = failure(
      ffmpeg.exec(["-f", "lavfi", "-i", "testsrc=s=320x240", "-c:v", "mpeg4", ...FRAGMENTED, "/live.mp4"])
    );
    const reader = stream.getReader();
    // The input never ends, so these arrive while the command runs.
    for (let i = 0; i < 3; i++) {
      expect((await reader.read()).value.length).to.be.greaterThan(0);
    }
    ffmpeg.terminate();
    expect((await running).message).to.match(/terminate/);
    const drain = async () => {
      while (!(await reader.read()).done);
    };
    expect((await failure(drain())).message).to.match(/terminate/);
  });
});

describe(genName("linkURL()"), function () {
  // The core's own wasm is a large file the test server already has.
  const LARGE = CORE_URL.replace(/\.js$/, ".wasm");
  const BLOCK = 1024 * 1024;
  let ffmpeg;

  before(async () => {
    ffmpeg = await createFFmpeg();
  });

  after(() => {
    ffmpeg.terminate();
  });

  const failure = async (promise) => {
    try {
      await promise;
    } catch (e) {
      return String(e);
    }
    return undefined;
  };

  it("reads the same bytes as a download, in any order", async () => {
    const whole = new Uint8Array(await (await fetch(LARGE)).arrayBuffer());
    await ffmpeg.linkURL("/large", LARGE);
    const fd = await ffmpeg.open("/large", "r");
    // Across block boundaries, more blocks than are kept, back again, and
    // past the end.
    const positions = [0, BLOCK - 2, 5 * BLOCK - 3, 2 * BLOCK, 7 * BLOCK, 3 * BLOCK, 11 * BLOCK, 0, whole.length - 3];
    for (const position of positions) {
      expect(await ffmpeg.read(fd, 16, position)).to.deep.equal(
        whole.slice(position, position + 16)
      );
    }
    const long = await ffmpeg.read(fd, 2 * BLOCK + 9, BLOCK - 5);
    expect(long.length).to.equal(2 * BLOCK + 9);
    expect(long.every((byte, i) => byte === whole[BLOCK - 5 + i])).to.be.true;
    await ffmpeg.close(fd);
    await ffmpeg.deleteFile("/large");
  });

  it("is an ffmpeg input, with a URL relative to the page", async () => {
    await ffmpeg.linkURL("/linked.mp3", "fixtures/audio.mp3");
    expect(await ffmpeg.exec(["-xerror", "-i", "/linked.mp3", "-f", "null", "-"])).to.equal(0);
    await ffmpeg.deleteFile("/linked.mp3");
  });

  it("is read-only", async () => {
    await ffmpeg.linkURL("/readonly", LARGE);
    expect(await failure(ffmpeg.open("/readonly", "w"))).to.include("EACCES");
    await ffmpeg.deleteFile("/readonly");
  });

  it("rejects a server without range support, and a missing file", async () => {
    expect(await failure(ffmpeg.linkURL("/a", "data:text/plain,hello"))).to.include(
      "does not support range requests"
    );
    expect(await failure(ffmpeg.linkURL("/b", "fixtures/missing.mp4"))).to.include("answered 404");
    const names = (await ffmpeg.listDir("/")).map(({ name }) => name);
    expect(names).to.not.include.members(["a", "b"]);
  });
});
