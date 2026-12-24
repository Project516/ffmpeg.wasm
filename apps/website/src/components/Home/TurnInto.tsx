import React, { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import useBaseUrl from "@docusaurus/useBaseUrl";
import type {
  ExtractFramesOptions,
  TranscodeOptions,
} from "@project516/ffmpeg-wasm";
import coreSizes from "@site/src/data/core-sizes.json";
import { Engine } from "@site/src/components/Editor/engine";
import Code from "./Code";
import styles from "./styles.module.css";

type Job = { label: string; type: string; extension: string } & (
  | { transcode: TranscodeOptions }
  | { frames: ExtractFramesOptions }
);

const x264 = ["-preset", "veryfast"];
const mp4 = { type: "video/mp4", extension: "mp4" };

const JOBS: Job[] = [
  { label: "an MP4", ...mp4, transcode: { format: "mp4", args: x264 } },
  {
    label: "a GIF",
    type: "image/gif",
    extension: "gif",
    transcode: { format: "gif", width: 320, fps: 10 },
  },
  {
    label: "a 3 second clip",
    ...mp4,
    transcode: { format: "mp4", start: 1, duration: 3, args: x264 },
  },
  {
    label: "a tiny copy",
    ...mp4,
    transcode: { format: "mp4", width: 240, args: x264 },
  },
  {
    label: "five stills",
    type: "image/jpeg",
    extension: "jpg",
    frames: { format: "jpg", fps: 1, count: 5, width: 480 },
  },
];

type State =
  | { status: "idle" }
  | { status: "loading" | "running"; progress: number }
  | { status: "error"; message: string }
  | { status: "done"; urls: string[]; summary: string };

const formatBytes = (bytes: number) =>
  bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(2)} MB`;
const coreMB = (core: "core" | "core-jspi") =>
  Math.round(coreSizes[core]["ffmpeg-core.wasm"] / 1e6);

export default function TurnInto(): React.JSX.Element {
  const engine = useRef<Engine | null>(null);
  const unmount = useRef<AbortController | null>(null);
  const [selected, setSelected] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [state, setState] = useState<State>({ status: "idle" });
  const frame = useBaseUrl("/img/home-frame.webp");
  const sample = useBaseUrl("/asset/big-buck-bunny.webm");
  const job = JOBS[selected];
  const busy = state.status === "loading" || state.status === "running";

  useEffect(() => {
    const controller = new AbortController();
    unmount.current = controller;
    return () => {
      controller.abort();
      engine.current?.reset();
    };
  }, []);
  useEffect(
    () => () => {
      if (state.status === "done") state.urls.forEach(URL.revokeObjectURL);
    },
    [state]
  );

  const run = async (own: File | null) => {
    if (busy) return;
    engine.current ??= new Engine();
    const current = engine.current;
    const { signal } = unmount.current;
    setState({ status: "loading", progress: 0 });
    let failure = "Could not download FFmpeg. Check your connection and try again.";
    try {
      const ffmpeg = await current.load((progress) =>
        setState({ status: "loading", progress })
      );
      const { extractFrames, transcode } = await import("@project516/ffmpeg-wasm");
      let input = own;
      if (!input) {
        failure =
          "Could not download the sample video. Check your connection and try again.";
        const response = await fetch(sample, { signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        input = new File([await response.blob()], "sample.webm");
      }
      failure = "FFmpeg could not convert this file. Try another video.";
      setState({ status: "running", progress: 0 });
      const start = performance.now();
      const outputs =
        "frames" in job
          ? await extractFrames(ffmpeg, input, job.frames)
          : [
              await transcode(ffmpeg, input, {
                ...job.transcode,
                onProgress: ({ progress }) =>
                  setState({
                    status: "running",
                    progress: Math.min(1, Math.max(0, progress)),
                  }),
              }),
            ];
      if (signal.aborted) return;
      const seconds = (performance.now() - start) / 1000;
      const bytes = outputs.reduce((sum, { byteLength }) => sum + byteLength, 0);
      const made =
        "frames" in job
          ? `${outputs.length} still${outputs.length === 1 ? "" : "s"}`
          : job.label;
      setState({
        status: "done",
        urls: outputs.map((data) =>
          URL.createObjectURL(new Blob([data as BlobPart], { type: job.type }))
        ),
        summary: `Made ${made} in ${seconds.toFixed(1)} seconds. ${formatBytes(input.size)} in, ${formatBytes(bytes)} out, nothing uploaded.`,
      });
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      setState({ status: "error", message: failure });
    }
  };

  const useOwn = (files: FileList) => {
    if (busy || !files[0]) return;
    setFile(files[0]);
    void run(files[0]);
  };

  // No percentages here: screen readers announce every change.
  const message =
    state.status === "loading" ? "Downloading FFmpeg."
    : state.status === "running" ? "Running in this tab."
    : state.status === "error" ? state.message
    : state.status === "done" ? state.summary
    : `The first run downloads a ${coreMB("core-jspi")} MB core, or ${coreMB("core")} MB without JSPI.`;

  let preview = file ? (
    <p className={styles.fileName}>{file.name}</p>
  ) : (
    <img src={frame} alt="A mossy burrow under a tree, from the sample video Big Buck Bunny" />
  );
  if (state.status === "done") {
    const [url] = state.urls;
    preview =
      "frames" in job ? (
        <div className={styles.stills}>
          {state.urls.map((still, i) => (
            <img key={still} src={still} alt={`Still ${i + 1}`} />
          ))}
        </div>
      ) : job.extension === "gif" ? (
        <img className={styles.whole} src={url} alt="The GIF you just made" />
      ) : (
        <video className={styles.whole} src={url} autoPlay muted loop playsInline controls />
      );
  }

  return (
    <section
      id="try"
      className={styles.turn}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        useOwn(event.dataTransfer.files);
      }}
    >
      <h2 className={styles.sentence}>
        <span>Turn a video into</span>{" "}
        <select
          aria-label="Turn a video into"
          value={selected}
          disabled={busy}
          onChange={(event) => {
            setSelected(Number(event.target.value));
            setState({ status: "idle" });
          }}
        >
          {JOBS.map(({ label }, i) => (
            <option key={label} value={i}>
              {label}
            </option>
          ))}
        </select>
      </h2>
      <p className={styles.lead}>
        Pick a result and run the code. It works in this tab and nothing is
        uploaded.
      </p>
      <div className={styles.bench}>
        <div className={styles.preview}>
          {preview}
          {busy && (
            <div
              className={styles.progress}
              role="progressbar"
              aria-label={message}
              aria-valuenow={Math.round(state.progress * 100)}
            >
              <i style={{ transform: `scaleX(${state.progress})` }} />
            </div>
          )}
        </div>
        <div className={styles.controls}>
          <Code
            call={
              "frames" in job
                ? "const images = await extractFrames(ffmpeg, file, {"
                : "const result = await transcode(ffmpeg, file, {"
            }
            options={"frames" in job ? job.frames : job.transcode}
          />
          <div className={styles.buttons}>
            <button
              type="button"
              className={styles.button}
              disabled={busy}
              onClick={() => void run(file)}
            >
              Run it
            </button>
            <label className={clsx(styles.button, styles.quiet)}>
              Use your own video
              <input
                type="file"
                accept="video/*"
                disabled={busy}
                onChange={(event) => {
                  useOwn(event.target.files);
                  event.target.value = "";
                }}
              />
            </label>
            {state.status === "done" && (
              <a
                className={clsx(styles.button, styles.quiet)}
                href={state.urls[0]}
                download={`result.${job.extension}`}
              >
                {state.urls.length > 1 ? "Download the first" : "Download"}
              </a>
            )}
          </div>
          <p className={styles.status} role="status">
            {message}
          </p>
        </div>
      </div>
    </section>
  );
}
