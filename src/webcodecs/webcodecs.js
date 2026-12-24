/**
 * The browser side of src/webcodecs/webcodecs.c, linked into the JSPI core only.
 *
 * WebCodecs callbacks run while C is suspended in wait(). They only fill a
 * queue and never call into wasm.
 *
 * Firefox starts a decoder's next chunk, and finishes a copy, only between
 * tasks of the thread that owns the decoder. On this thread that means only
 * while C waits, so each decoder gets a worker of its own.
 */

const webcodecs = (() => {
  // A codec that raises no event for this long is taken to be hung.
  const STALL_MS = 30000;
  const POLL_MS = 100;
  const TEST_FRAMES = 8;
  // x264's default B-frame pyramid, which black frames may not show in full.
  const MIN_REORDER = 2;
  const codecs = new Map();
  let nextId = 1;
  let lastError = "";

  // [horizontal subsampling, vertical subsampling, bytes per sample]
  const LUMA = [1, 1, 1];
  const FORMATS = {
    I420: [LUMA, [2, 2, 1], [2, 2, 1]],
    I422: [LUMA, [2, 1, 1], [2, 1, 1]],
    I444: [LUMA, LUMA, LUMA],
    I420P10: [
      [1, 1, 2],
      [2, 2, 2],
      [2, 2, 2],
    ],
    NV12: [LUMA, [2, 2, 2]],
    RGBA: [[1, 1, 4]],
    RGBX: [[1, 1, 4]],
    BGRA: [[1, 1, 4]],
    BGRX: [[1, 1, 4]],
  };
  // The order is the C file's pix_fmts table.
  const FORMAT_IDS = Object.keys(FORMATS);

  // ISO/IEC 23091 code points to the WebCodecs names.
  const PRIMARIES = {
    1: "bt709",
    5: "bt470bg",
    6: "smpte170m",
    9: "bt2020",
    12: "smpte432",
  };
  const TRANSFERS = {
    1: "bt709",
    6: "smpte170m",
    8: "linear",
    13: "iec61966-2-1",
    16: "pq",
    18: "hlg",
  };
  const MATRICES = {
    0: "rgb",
    1: "bt709",
    5: "bt470bg",
    6: "smpte170m",
    9: "bt2020-ncl",
  };

  const planeSizes = (planes, width, height) =>
    planes.map(([sx, sy, bytes]) => ({
      stride: Math.ceil(width / sx) * bytes,
      rows: Math.ceil(height / sy),
    }));

  // Runs a VideoDecoder and copies its frames out. It goes into a worker as
  // source text, so it can only use what it is given. port is the worker's
  // scope, or a stand-in when there is no worker.
  function decodeHost(port, planeSizes, formats) {
    let decoder;
    let config;
    let epoch = 0;
    let received = 0;
    // In output order; a copy can finish after a later frame's copy.
    const copies = [];
    const pool = [];

    const status = () =>
      port.postMessage({
        received,
        queued: decoder.decodeQueueSize + copies.length,
      });
    const fail = (e) =>
      port.postMessage({ error: String(e?.message || e) });

    function send() {
      while (copies[0]?.data) {
        const { data, frame } = copies.shift();
        port.postMessage({ frame, data, epoch }, [data.buffer]);
      }
      status();
    }

    // Copies the frame out at once and closes it, since a decoder stops when
    // too many of its frames stay open.
    function output(frame) {
      const planes = formats[frame.format];
      if (!planes) {
        frame.close();
        fail(`unsupported decoder output format ${frame.format}`);
        return;
      }
      const { width, height } = frame.visibleRect;
      let size = 0;
      const layout = planeSizes(planes, width, height).map(
        ({ stride, rows }) => {
          const plane = { offset: size, stride };
          size += stride * rows;
          return plane;
        }
      );
      const slot = {
        frame: {
          timestamp: frame.timestamp,
          format: frame.format,
          width,
          height,
          fullRange: !!frame.colorSpace?.fullRange,
          layout,
        },
        data: null,
      };
      copies.push(slot);
      let data;
      let copy;
      try {
        const needed = Math.max(size, frame.allocationSize({ layout }));
        data = pool.pop();
        if (!data || data.length < needed) data = new Uint8Array(needed);
        copy = frame.copyTo(data, { layout });
      } catch (e) {
        copy = Promise.reject(e);
      }
      copy.then(
        () => {
          frame.close();
          slot.data = data;
          send();
        },
        (e) => {
          frame.close();
          fail(e);
        }
      );
    }

    port.onmessage = ({ data: message }) => {
      try {
        if (message.chunk) {
          received++;
          decoder.decode(new EncodedVideoChunk(message.chunk));
        } else if (message.buffer) {
          pool.push(message.buffer);
        } else if (message.config) {
          config = message.config;
          decoder = new VideoDecoder({ output, error: fail });
          decoder.addEventListener("dequeue", status);
          decoder.configure(config);
        } else if (message.flush) {
          const at = epoch;
          decoder.flush().then(
            async () => {
              while (copies.length && at === epoch)
                await new Promise((resolve) => setTimeout(resolve, 1));
              status();
              port.postMessage({ flushed: true, epoch: at });
            },
            (e) => {
              // reset() aborts a flush that is still pending.
              if (e.name !== "AbortError") fail(e);
            }
          );
        } else if (message.reset) {
          epoch = message.epoch;
          copies.length = 0;
          if (decoder.state !== "closed") {
            decoder.reset();
            decoder.configure(config);
          }
          status();
        } else if (message.close) {
          epoch = -1;
          if (decoder && decoder.state !== "closed") decoder.close();
        }
      } catch (e) {
        fail(e);
      }
    };
    port.postMessage({ ready: true });
  }

  // A worker running decodeHost, or the same on this thread where a page does
  // not allow workers from a blob.
  async function spawnDecoder(receive) {
    let url;
    let worker;
    let timer;
    try {
      url = URL.createObjectURL(
        new Blob(
          [`(${decodeHost})(self, ${planeSizes}, ${JSON.stringify(FORMATS)})`],
          { type: "text/javascript" }
        )
      );
      worker = new Worker(url);
      await new Promise((resolve, reject) => {
        worker.onmessage = resolve;
        worker.onerror = (e) => {
          e.preventDefault();
          reject(e);
        };
        timer = setTimeout(reject, 5000);
      });
      worker.onmessage = ({ data }) => receive(data);
      worker.onerror = (e) => {
        e.preventDefault();
        receive({ error: e.message || "the decoder's worker failed" });
      };
      return worker;
    } catch {
      worker?.terminate();
      const port = { postMessage: (message) => receive(message) };
      decodeHost(port, planeSizes, FORMATS);
      return {
        postMessage: (message) => port.onmessage({ data: message }),
        terminate: () => port.onmessage({ data: { close: true } }),
      };
    } finally {
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    }
  }

  function add() {
    const state = {
      error: "",
      flushed: false,
      wake: null,
      waitingSince: 0,
    };
    state.notify = () => {
      state.waitingSince = 0;
      state.wake?.();
    };
    const id = nextId++;
    codecs.set(id, state);
    return [id, state];
  }

  function fail(state, error) {
    state.error ||= String(error?.message || error);
    state.notify();
  }

  function close(id) {
    const state = codecs.get(id);
    if (!state) return;
    codecs.delete(id);
    state.close();
    state.notify();
  }

  // Returns 0 after the next event, -1 if the codec failed or hung and -2 if
  // the command was aborted.
  async function wait(id) {
    const state = codecs.get(id);
    if (state.error) return -1;
    state.waitingSince ||= performance.now();
    let timer;
    await new Promise((resolve) => {
      state.wake = resolve;
      timer = setTimeout(resolve, POLL_MS);
    });
    clearTimeout(timer);
    state.wake = null;
    if (Module["timeout"] === 0) return -2;
    if (state.waitingSince && performance.now() - state.waitingSince > STALL_MS)
      fail(state, `no response from the browser codec in ${STALL_MS / 1000} s`);
    return state.error ? -1 : 0;
  }

  function flush(id) {
    codecs.get(id).flush();
  }

  // Frames handed to the browser that have not come back yet.
  function pending(id) {
    return codecs.get(id).pending();
  }

  // Encoder

  // The AV1 sequence header OBU, which is what FFmpeg's AV1 encoders give as
  // extradata. Browsers give no description for AV1.
  function sequenceHeader(data) {
    for (let at = 0; at < data.length; ) {
      const header = data[at];
      let pos = at + 1 + (header & 4 ? 1 : 0);
      let size = 0;
      if (header & 2) {
        for (let shift = 0; ; shift += 7) {
          const byte = data[pos++];
          size += (byte & 127) * 2 ** shift;
          if (!(byte & 128)) break;
        }
      } else {
        size = data.length - pos;
      }
      if (((header >> 3) & 15) === 1) return data.slice(at, pos + size);
      at = pos + size;
    }
    return null;
  }

  // Encodes a few black frames. That gives the extradata a muxer needs before
  // the first packet, shows whether an encoder that claims support can run, and
  // how far it reorders frames: Firefox's H.264 encoder uses B-frames.
  async function testEncode(config, colorSpace) {
    let description = null;
    let data = null;
    let error = null;
    const order = [];
    const encoder = new VideoEncoder({
      output: (chunk, metadata) => {
        order.push(chunk.timestamp);
        const d = metadata?.decoderConfig?.description;
        if (d)
          description = new Uint8Array(
            ArrayBuffer.isView(d)
              ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)
              : d.slice(0)
          );
        if (!data) {
          data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
        }
      },
      error: (e) => (error = e),
    });
    let timer;
    try {
      encoder.configure(config);
      const { width, height } = config;
      const luma = width * height;
      const black = new Uint8Array(
        luma + 2 * Math.ceil(width / 2) * Math.ceil(height / 2)
      ).fill(128);
      black.fill(16, 0, luma);
      for (let i = 0; i < TEST_FRAMES; i++) {
        const frame = new VideoFrame(black, {
          format: "I420",
          codedWidth: width,
          codedHeight: height,
          timestamp: i * 33333,
          colorSpace,
        });
        encoder.encode(frame, { keyFrame: i === 0 });
        frame.close();
      }
      await Promise.race([
        encoder.flush(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("the encoder did not respond")),
            STALL_MS
          );
        }),
      ]);
      if (error) throw error;
      // The number of frames a packet can be ahead of its place.
      const reorder = order.some((t, i) => i && t < order[i - 1])
        ? Math.max(
            MIN_REORDER,
            ...order.map((t, i) => i - Math.round(t / 33333))
          )
        : 0;
      return { description, data, reorder };
    } finally {
      clearTimeout(timer);
      if (encoder.state !== "closed") encoder.close();
    }
  }

  async function openEncoder(
    codec,
    width,
    height,
    bitrate,
    framerate,
    globalHeader,
    primaries,
    transfer,
    matrix,
    fullRange,
    realtime
  ) {
    if (typeof VideoEncoder === "undefined") {
      lastError = "this runtime has no VideoEncoder";
      return -1;
    }
    const config = { codec, width, height, bitrate, framerate };
    if (realtime) config.latencyMode = "realtime";
    // MP4 and Matroska take length-prefixed H.264 and HEVC with the parameter
    // sets in extradata. Raw streams and MPEG-TS take Annex B.
    const format = globalHeader ? "length" : "annexb";
    if (codec.startsWith("avc"))
      config.avc = { format: format === "length" ? "avc" : "annexb" };
    if (codec.startsWith("hev"))
      config.hevc = { format: format === "length" ? "hevc" : "annexb" };
    const colorSpace = {
      primaries: PRIMARIES[primaries] ?? null,
      transfer: TRANSFERS[transfer] ?? null,
      matrix: MATRICES[matrix] ?? null,
      fullRange: !!fullRange,
    };
    let test;
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (!support.supported) {
        lastError = `this browser cannot encode ${codec} at ${width}x${height}`;
        return -1;
      }
      test = await testEncode(config, colorSpace);
    } catch (e) {
      lastError = String(e?.message || e);
      return -1;
    }

    const packets = [];
    const times = new Map();
    let state;
    const encoder = new VideoEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const [pts, duration] = times.get(chunk.timestamp);
        times.delete(chunk.timestamp);
        // Packets come in decoding order. Their decoding times are the input
        // times, held back by the reordering depth. The first ones come before
        // any input time, a fixed step apart.
        const n = state.output++ - test.reorder;
        const dts =
          n < 0 ? state.inputs[0] + n * state.step : state.inputs[n];
        // A muxer rejects a packet that is shown before it is decoded.
        if (dts > pts) {
          fail(
            state,
            "the encoder reordered frames more than its test showed; " +
              "use a software encoder"
          );
          return;
        }
        packets.push({ data, pts, dts, duration, key: chunk.type === "key" });
        state.notify();
      },
      error: (e) => fail(state, e),
    });
    const [id, added] = add();
    state = added;
    encoder.addEventListener("dequeue", state.notify);
    state.codec = encoder;
    state.pending = () => encoder.encodeQueueSize;
    state.flush = () =>
      encoder.flush().then(
        () => {
          state.flushed = true;
          state.notify();
        },
        (e) => fail(state, e)
      );
    // An error closes the codec by itself, and closing it twice throws.
    state.close = () => {
      if (encoder.state !== "closed") encoder.close();
    };
    state.packets = packets;
    state.times = times;
    state.colorSpace = colorSpace;
    state.reorder = test.reorder;
    state.inputs = [];
    state.step = 0;
    state.output = 0;
    state.timestamp = -Infinity;
    state.extradata = !globalHeader
      ? null
      : codec.startsWith("av01")
        ? sequenceHeader(test.data)
        : test.description;
    try {
      encoder.configure(config);
    } catch (e) {
      close(id);
      lastError = String(e?.message || e);
      return -1;
    }
    return id;
  }

  // planes is [pointer, stride] per plane.
  function encode(
    id,
    planes,
    width,
    height,
    nv12,
    timestamp,
    duration,
    pts,
    ticks,
    keyFrame
  ) {
    const state = codecs.get(id);
    const format = nv12 ? "NV12" : "I420";
    const sizes = planeSizes(FORMATS[format], width, height);
    // Packed by hand: Firefox ignores the offsets and strides of a layout.
    const data = new Uint8Array(
      sizes.reduce((sum, { stride, rows }) => sum + stride * rows, 0)
    );
    let offset = 0;
    planes.forEach(([pointer, stride], i) => {
      const { stride: length, rows } = sizes[i];
      for (let y = 0; y < rows; y++, offset += length) {
        const from = pointer + y * stride;
        data.set(HEAPU8.subarray(from, from + length), offset);
      }
    });
    // The output callback finds a packet's times by its timestamp, so two frames
    // must not share one.
    state.timestamp = Math.max(Math.round(timestamp), state.timestamp + 1);
    let frame;
    try {
      frame = new VideoFrame(data, {
        format,
        codedWidth: width,
        codedHeight: height,
        timestamp: state.timestamp,
        duration,
        colorSpace: state.colorSpace,
      });
      state.times.set(frame.timestamp, [pts, ticks]);
      state.inputs.push(pts);
      state.step ||= ticks || 1;
      state.codec.encode(frame, { keyFrame: !!keyFrame });
    } catch (e) {
      fail(state, e);
    } finally {
      frame?.close();
    }
    return state.error ? -1 : 0;
  }

  // Decoder

  async function openDecoder(codec, width, height) {
    if (typeof VideoDecoder === "undefined") {
      lastError = "this runtime has no VideoDecoder";
      return -1;
    }
    const config = { codec };
    if (width && height) {
      config.codedWidth = width;
      config.codedHeight = height;
    }
    try {
      const support = await VideoDecoder.isConfigSupported(config);
      if (!support.supported) {
        lastError = `this browser cannot decode ${codec}`;
        return -1;
      }
    } catch (e) {
      lastError = String(e?.message || e);
      return -1;
    }

    const [id, state] = add();
    state.frames = [];
    state.times = new Map();
    state.dts = [];
    state.epoch = 0;
    let sent = 0;
    let received = 0;
    let queued = 0;
    const port = await spawnDecoder((message) => receive(state, message));
    state.port = port;
    state.receive = (message) => {
      received = message.received;
      queued = message.queued;
    };
    state.send = (chunk) => {
      sent++;
      port.postMessage({ chunk }, [chunk.data.buffer]);
    };
    state.pending = () => sent - received + queued;
    state.flush = () => port.postMessage({ flush: true });
    state.close = () => port.terminate();
    port.postMessage({ config });
    return id;
  }

  // What the decoder's host sends.
  function receive(state, message) {
    if (message.error !== undefined) {
      fail(state, message.error);
      return;
    }
    if (message.received !== undefined) {
      state.receive(message);
    } else if (message.epoch !== state.epoch) {
      return;
    } else if (message.flushed) {
      // An error is final, so a flush that outlives one does not end the stream.
      state.flushed = !state.error;
    } else {
      const { timestamp } = message.frame;
      const info = state.times.get(timestamp)?.shift();
      if (!state.times.get(timestamp)?.length) state.times.delete(timestamp);
      // In order of output, as FFmpeg expects. Where packets have no pts, as
      // in AVI, these become the frame times.
      if (info)
        state.frames.push({
          ...info,
          ...message.frame,
          dts: state.dts.shift(),
          data: message.data,
        });
    }
    state.notify();
  }

  function decode(id, pointer, size, key, timestamp, pts, dts, duration) {
    const state = codecs.get(id);
    const info = { pts, duration, key };
    state.dts.push(dts);
    const same = state.times.get(timestamp);
    if (same) same.push(info);
    else state.times.set(timestamp, [info]);
    try {
      state.send({
        type: key ? "key" : "delta",
        timestamp,
        data: HEAPU8.slice(pointer, pointer + size),
      });
    } catch (e) {
      fail(state, e);
    }
    return state.error ? -1 : 0;
  }

  function reset(id) {
    const state = codecs.get(id);
    state.frames.length = 0;
    state.times.clear();
    state.dts.length = 0;
    state.flushed = false;
    state.port.postMessage({ reset: true, epoch: ++state.epoch });
  }

  // planes is [pointer, stride] per plane of the frame being filled.
  function readFrame(id, planes) {
    const state = codecs.get(id);
    const slot = state.frames.shift();
    const sizes = planeSizes(FORMATS[slot.format], slot.width, slot.height);
    planes.slice(0, sizes.length).forEach(([pointer, stride], i) => {
      const { offset, stride: from } = slot.layout[i];
      const { rows } = sizes[i];
      if (stride === from) {
        HEAPU8.set(
          slot.data.subarray(offset, offset + from * rows),
          pointer
        );
        return;
      }
      for (let y = 0; y < rows; y++) {
        const at = offset + y * from;
        HEAPU8.set(slot.data.subarray(at, at + from), pointer + y * stride);
      }
    });
    state.port.postMessage({ buffer: slot.data }, [slot.data.buffer]);
  }

  return {
    openEncoder,
    openDecoder,
    wait,
    flush,
    close,
    encode,
    decode,
    reset,
    pending,
    readFrame,
    formatId: (name) => FORMAT_IDS.indexOf(name),
    get: (id) => codecs.get(id),
    lastError: () => lastError,
    // For a command that ended without closing its codecs.
    closeAll: () => [...codecs.keys()].forEach(close),
  };
})();

Module["webcodecs"] = webcodecs;
