import React, { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import useBaseUrl from "@docusaurus/useBaseUrl";
import type { FFmpeg } from "@project516/ffmpeg-wasm";
import coreSizes from "@site/src/data/core-sizes.json";
import {
  CORE_JSPI_URL,
  CORE_URL,
  SAMPLE_FILES,
  supportsJSPI,
} from "@site/src/components/Playground/const";
import styles from "./styles.module.css";

const SAMPLE_URL = SAMPLE_FILES["video.webm"];

type Status = "idle" | "loading" | "converting" | "done" | "error";

interface Result {
  seconds: number;
  inBytes: number;
  outBytes: number;
  url: string;
}

const formatMB = (bytes: number) => `${(bytes / 1e6).toFixed(2)} MB`;
const extension = (name: string) => name.match(/\.[a-z0-9]+$/i)?.[0] ?? "";

export default function HeroDemo(): React.JSX.Element {
  const ffmpeg = useRef<FFmpeg | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [percent, setPercent] = useState(0);
  const [core, setCore] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [usedSample, setUsedSample] = useState(true);
  const [dragging, setDragging] = useState(false);
  const poster = useBaseUrl("/img/demo-poster.jpg");
  const busy = status === "loading" || status === "converting";
  const jspiMB = Math.round(coreSizes["core-jspi"]["ffmpeg-core.wasm"] / 1e6);
  const asyncifyMB = Math.round(coreSizes.core["ffmpeg-core.wasm"] / 1e6);

  const disposed = useRef(false);
  useEffect(() => {
    // Reset for a Strict Mode remount in development.
    disposed.current = false;
    return () => {
      disposed.current = true;
      ffmpeg.current?.terminate();
    };
  }, []);
  useEffect(() => () => result && URL.revokeObjectURL(result.url), [result]);

  // The library and the core load on the first click, not with the homepage.
  const loadFFmpeg = async (): Promise<FFmpeg> => {
    // A core crash terminates the worker and clears `loaded`.
    if (ffmpeg.current?.loaded) return ffmpeg.current;
    ffmpeg.current?.terminate();
    const [{ FFmpeg }, { toBlobURL }] = await Promise.all([
      import("@project516/ffmpeg-wasm"),
      import("@project516/ffmpeg-wasm-util"),
    ]);
    if (disposed.current) throw new Error("unmounted");
    const instance = new FFmpeg();
    // Set now so an unmount during loading terminates this worker.
    ffmpeg.current = instance;
    const load = async (url: string, wasmBytes: number) => {
      const coreURL = await toBlobURL(url, "text/javascript");
      let wasmURL = "";
      try {
        wasmURL = await toBlobURL(
          url.replace(/\.js$/, ".wasm"),
          "application/wasm",
          true,
          ({ received }) => setPercent(Math.min(1, received / wasmBytes))
        );
        if (disposed.current) throw new Error("unmounted");
        await instance.load({ coreURL, wasmURL });
      } finally {
        // The single-thread cores have read both files once load() settles.
        URL.revokeObjectURL(coreURL);
        if (wasmURL) URL.revokeObjectURL(wasmURL);
      }
    };
    try {
      if (supportsJSPI()) {
        try {
          await load(CORE_JSPI_URL, coreSizes["core-jspi"]["ffmpeg-core.wasm"]);
          setCore("JSPI");
        } catch (e) {
          if (disposed.current) throw e;
          // Same fallback as the library's default load().
          instance.terminate();
          await load(CORE_URL, coreSizes.core["ffmpeg-core.wasm"]);
          setCore("Asyncify");
        }
      } else {
        await load(CORE_URL, coreSizes.core["ffmpeg-core.wasm"]);
        setCore("Asyncify");
      }
    } catch (e) {
      instance.terminate();
      throw e;
    }
    return instance;
  };

  const convert = async (file?: File) => {
    if (busy) return;
    setError("");
    setResult(null);
    setUsedSample(!file);
    setPercent(0);
    setStatus("loading");
    let instance: FFmpeg;
    try {
      instance = await loadFFmpeg();
    } catch {
      setStatus("error");
      setError("Could not download FFmpeg. Check your connection and try again.");
      return;
    }
    setStatus("converting");
    setPercent(0);
    let data: Uint8Array;
    try {
      if (file) {
        data = new Uint8Array(await file.arrayBuffer());
      } else {
        const response = await fetch(SAMPLE_URL);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        data = new Uint8Array(await response.arrayBuffer());
      }
    } catch {
      setStatus("error");
      setError(
        file
          ? "Could not read this file. Try another video."
          : "Could not download the sample video. Check your connection and try again."
      );
      return;
    }
    const input = `input${file ? extension(file.name) : ".webm"}`;
    const onProgress = ({ progress }: { progress: number }) =>
      setPercent(Math.min(1, Math.max(0, progress)));
    instance.on("progress", onProgress);
    try {
      // writeFile() transfers the buffer to the worker, which empties it.
      const inBytes = data.byteLength;
      await instance.writeFile(input, data);
      const start = performance.now();
      const code = await instance.exec([
        "-i", input,
        "-c:v", "libx264", "-preset", "veryfast",
        // Browsers play 4:2:0 H.264, and 4:2:0 needs even dimensions.
        "-pix_fmt", "yuv420p",
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-c:a", "aac",
        "-movflags", "+faststart",
        "output.mp4",
      ]);
      const seconds = (performance.now() - start) / 1000;
      if (code !== 0) throw new Error(`FFmpeg exited with code ${code}`);
      const out = (await instance.readFile("output.mp4")) as Uint8Array<ArrayBuffer>;
      setResult({
        seconds,
        inBytes,
        outBytes: out.byteLength,
        url: URL.createObjectURL(new Blob([out], { type: "video/mp4" })),
      });
      setStatus("done");
    } catch {
      setStatus("error");
      setError("FFmpeg could not convert this file. Try another video.");
    } finally {
      instance.off("progress", onProgress);
      await instance.deleteFile(input).catch(() => undefined);
      await instance.deleteFile("output.mp4").catch(() => undefined);
    }
  };

  const pickFile = (files: FileList | null) => {
    const file = files?.[0];
    if (file) void convert(file);
  };

  const shownPercent = Math.round(percent * 100);
  // No percentages here: screen readers announce every change.
  const statusText =
    status === "loading" ? "Downloading FFmpeg"
    : status === "converting" ? "Converting"
    : status === "error" ? error
    : status === "done" ? "Done. Nothing was uploaded."
    : `Runs in this tab. The first run downloads a ${jspiMB} MB core, or ${asyncifyMB} MB without JSPI.`;

  return (
    <div className={styles.card}>
      <div className={styles.media}>
        {result ? (
          <video
            className={styles.output}
            src={result.url}
            autoPlay
            muted
            loop
            playsInline
            controls
          />
        ) : (
          <img src={poster} alt="A frame from Big Buck Bunny, the sample video" />
        )}
        <span className={styles.badge}>
          {result ? "Output: MP4 (H.264), made in this tab" : "Sample: WebM (VP9), 10 s"}
        </span>
      </div>

      {result && (
        <dl className={styles.stats}>
          <div><dt>Time</dt><dd>{result.seconds.toFixed(1)} s</dd></div>
          <div><dt>In</dt><dd>{formatMB(result.inBytes)}</dd></div>
          <div><dt>Out</dt><dd>{formatMB(result.outBytes)}</dd></div>
          <div className={styles.good}><dt>Uploaded</dt><dd>0 bytes</dd></div>
        </dl>
      )}

      <div className={styles.row}>
        {result ? (
          <a className="button button--primary" href={result.url} download="output.mp4">
            Download MP4
          </a>
        ) : (
          <button
            type="button"
            className="button button--primary"
            onClick={() => void convert()}
            disabled={busy}
          >
            {status === "loading" ? "Loading" : busy ? "Converting" : "Convert to MP4"}
          </button>
        )}
        <label
          className={clsx(styles.drop, dragging && styles.dragging, busy && styles.disabled)}
          onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); if (!busy) pickFile(e.dataTransfer.files); }}
        >
          <input
            type="file"
            accept="video/*"
            disabled={busy}
            onChange={(e) => { pickFile(e.target.files); e.target.value = ""; }}
          />
          {result ? <>Try <b>your own video</b></> : <>or <b>drop your own video</b></>}
        </label>
      </div>

      {busy && (
        <div
          className={styles.progress}
          role="progressbar"
          aria-label={statusText}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={shownPercent}
        >
          <i style={{ width: `${shownPercent}%` }} />
        </div>
      )}
      <p className={clsx(styles.note, status === "error" && styles.error)}>
        <span aria-live="polite">{statusText}</span>
        {busy && ` ${shownPercent}%`}
      </p>
      <p className={styles.credit}>
        {(!result || usedSample) && "Big Buck Bunny © Blender Foundation, CC BY 3.0. "}
        {status === "done" && `Core: ${core} single-thread, no SharedArrayBuffer.`}
      </p>
    </div>
  );
}
