import React, { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import type { ProbeResult } from "@project516/ffmpeg-wasm";
import coreSizes from "@site/src/data/core-sizes.json";
import { SAMPLE_FILES, supportsJSPI } from "@site/src/components/Playground/const";
import {
  budget,
  buildPlan,
  FORMATS,
  frameSize,
  isAudioFormat,
  lengthOf,
  type Audio,
  type Crop,
  type Format,
  type Media,
  type Plan,
  type Settings,
} from "./args";
import { Engine, ExportError } from "./engine";
import { clock, size } from "./format";
import Timeline from "./Timeline";
import styles from "./styles.module.css";

const LABELS: Record<Format, string> = {
  mp4: "MP4", webm: "WebM", gif: "GIF", mp3: "MP3", wav: "WAV", ogg: "Ogg",
};

const CODECS: Record<string, string> = {
  h264: "H.264", hevc: "HEVC", av1: "AV1", vp8: "VP8", vp9: "VP9", aac: "AAC",
  mp3: "MP3", opus: "Opus", vorbis: "Vorbis", flac: "FLAC", gif: "GIF", mpeg4: "MPEG-4",
};

const DEFAULTS: Settings = {
  format: "mp4", start: 0, end: 0, crop: "off", resolution: 0, limit: 0, audio: "keep",
};

const COPIED = {
  all: "Copied without re-encoding.",
  video: "Video copied without re-encoding, audio converted.",
  none: "",
};

interface Source {
  file: File;
  url: string;
  sample: boolean;
}

/** What the video element reports, or "error" when it cannot play the file. */
type Element = { width: number; height: number } | "error" | null;

interface Result {
  url: string;
  name: string;
  label: string;
  seconds: number;
  before: number;
  after: number;
  note: string;
}

interface Failure {
  message: string;
  log?: string;
}

const failureFrom = (message: string, error: unknown): Failure => {
  const reason = error instanceof Error ? error.message : String(error);
  return {
    message: reason ? `${message} ${reason}` : message,
    log: error instanceof ExportError ? error.log : undefined,
  };
};

// The input's own format where there is one, so that a trim can copy it.
const defaultFormat = (media: Media, name: string): Format => {
  const extension = name.split(".").pop().toLowerCase() as Format;
  const fallback = media.video ? "mp4" : "mp3";
  if (!FORMATS.includes(extension) || extension === "gif") return fallback;
  return media.video && isAudioFormat(extension) ? fallback : extension;
};

function Choices<T extends string>({
  legend, name, options, value, onChange, disabled, className,
}: {
  legend: string;
  name: string;
  options: [T, string][];
  value: T;
  onChange: (value: T) => void;
  disabled?: (value: T) => boolean;
  className?: string;
}) {
  return (
    <fieldset className={styles.field}>
      <legend>{legend}</legend>
      <div className={clsx(styles.choices, className)}>
        {options.map(([option, label]) => (
          <label key={option}>
            <input
              type="radio"
              name={name}
              checked={value === option}
              disabled={disabled?.(option)}
              onChange={() => onChange(option)}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Progress({ label, fraction }: { label: string; fraction: number | null }) {
  const percent = fraction === null ? null : Math.round(fraction * 100);
  return (
    <div>
      <div className={styles.progressLabel}>
        <span aria-live="polite">{label}</span>
        {percent !== null && <span>{percent}%</span>}
      </div>
      <progress className={styles.progress} aria-label={label} max={100} value={percent ?? undefined} />
    </div>
  );
}

export default function Editor(): React.JSX.Element {
  const [engine] = useState(() => new Engine());
  const [source, setSource] = useState<Source | null>(null);
  const [media, setMedia] = useState<Media | null>(null);
  const [info, setInfo] = useState<ProbeResult | null>(null);
  const [settings, setSettings] = useState(DEFAULTS);
  const [limitText, setLimitText] = useState("");
  const [element, setElement] = useState<Element>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<number | null>(null);
  const [download, setDownload] = useState<number | null>(null);
  const [exporting, setExporting] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [notice, setNotice] = useState("");
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [dragging, setDragging] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  // Changes whenever running work becomes stale: another file, Cancel, unmount.
  const job = useRef(0);

  useEffect(
    () => () => {
      job.current++;
      engine.reset();
    },
    [engine]
  );
  useEffect(() => () => source && URL.revokeObjectURL(source.url), [source]);
  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);
  useEffect(() => () => result && URL.revokeObjectURL(result.url), [result]);
  useEffect(() => {
    resultRef.current?.scrollIntoView({ block: "nearest" });
  }, [result]);

  // Not tied to a job: an export can start while a core loads after Cancel.
  const loadCore = async () => {
    try {
      await engine.load(setDownload);
    } finally {
      setDownload(null);
    }
  };

  const open = async (file: File, sample = false) => {
    const id = ++job.current;
    // Anything still running belongs to the previous file.
    if (exporting !== null || previewing !== null || (source && !media)) engine.reset();
    setSource({ file, url: URL.createObjectURL(file), sample });
    setMedia(null);
    setInfo(null);
    setSettings(DEFAULTS);
    setLimitText("");
    setElement(null);
    setPreview(null);
    setPreviewing(null);
    setExporting(null);
    setResult(null);
    setFailure(null);
    setNotice("");
    setTime(0);
    setPlaying(false);
    try {
      await loadCore();
    } catch (error) {
      if (id !== job.current) return;
      setFailure(failureFrom("Could not download FFmpeg. Check your connection and open the file again.", error));
      return;
    }
    try {
      const probed = await engine.probe(file);
      if (id !== job.current) return;
      setInfo(probed.info);
      setMedia(probed.media);
      setSettings({
        ...DEFAULTS,
        format: defaultFormat(probed.media, file.name),
        audio: !probed.media.audio ? "remove" : probed.media.video ? "keep" : "only",
        end: probed.media.duration,
      });
    } catch (error) {
      if (id !== job.current) return;
      setFailure({
        message: "FFmpeg cannot read this file. Open a video or audio file.",
        log: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const openSample = async () => {
    const id = ++job.current;
    setFailure(null);
    setNotice("Downloading the sample");
    try {
      const response = await fetch(SAMPLE_FILES["video.webm"]);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      if (id !== job.current) return;
      await open(new File([blob], "big-buck-bunny.webm", { type: "video/webm" }), true);
    } catch (error) {
      if (id !== job.current) return;
      setNotice("");
      setFailure(failureFrom("Could not download the sample. Check your connection.", error));
    }
  };

  const pick = (files: FileList | null) => {
    if (files?.[0]) void open(files[0]);
  };

  // Some files play only as sound, such as HEVC in a browser without it.
  const unplayable =
    element === "error" || !!(media?.video && element && !element.width);

  // Converts an unplayable file to something the browser can show.
  const makePreview = async () => {
    const id = job.current;
    const probe = document.createElement("video");
    const h264 = !!probe.canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"');
    const extension = h264 ? "mp4" : "webm";
    const args = (input: string, output: string): Plan => ({
      copy: "none",
      commands: [[
        "-i", input,
        ...(media.video
          ? [
              "-map", `0:${media.video.index}`,
              "-vf", "scale=-2:'min(360,trunc(ih/2)*2)',fps=15", "-pix_fmt", "yuv420p",
              ...(h264
                ? ["-c:v", "libx264", "-preset", "ultrafast"]
                : ["-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "600k"]),
            ]
          : []),
        "-map", "0:a:0?", "-c:a", h264 ? "aac" : "libopus", "-ac", "2",
        output,
      ]],
    });
    setPreviewing(0);
    try {
      const { data } = await engine.run(source.file, args, extension, media.duration, (fraction) => {
        if (id === job.current) setPreviewing(fraction);
      });
      if (id !== job.current) return;
      setElement(null);
      setPreview(URL.createObjectURL(new Blob([data], { type: `${media.video ? "video" : "audio"}/${extension}` })));
    } catch {
      if (id !== job.current) return;
      setNotice("This browser cannot play this file, and no preview could be made. You can still trim and export it.");
    }
    setPreviewing(null);
  };

  useEffect(() => {
    if (!media || !unplayable || previewing !== null) return;
    if (preview) {
      setNotice("This browser cannot play this file. You can still trim and export it.");
    } else if (!notice) {
      void makePreview();
    }
  }, [media, unplayable]);

  const stop = (message: string) => {
    job.current++;
    engine.reset();
    setExporting(null);
    setPreviewing(null);
    setNotice(message);
    // Load the next core now, so that the next export does not wait for it.
    loadCore().catch(() => {});
  };

  const run = async () => {
    const id = ++job.current;
    const { format } = settings;
    player.current?.pause();
    setResult(null);
    setFailure(null);
    setNotice("");
    setExporting(0);
    try {
      const { data, seconds, copy } = await engine.run(
        source.file,
        (input, output) => buildPlan(media, settings, input, output),
        format,
        lengthOf(media, settings),
        (fraction) => id === job.current && setExporting(fraction)
      );
      if (id !== job.current) return;
      const notes = [COPIED[copy]];
      if (copy !== "none" && media.video && !isAudioFormat(format) && settings.start > 0.01) {
        notes.push("The cut can move to the nearest keyframe.");
      }
      if (settings.limit && data.byteLength > settings.limit * 1e6) {
        notes.push(`This came out over ${settings.limit} MB. Set a lower limit and export again.`);
      }
      const type = `${isAudioFormat(format) ? "audio" : format === "gif" ? "image" : "video"}/${format === "mp3" ? "mpeg" : format}`;
      setResult({
        url: URL.createObjectURL(new Blob([data], { type })),
        name: `${source.file.name.replace(/\.[^.]*$/, "")}-edited.${format}`,
        label: LABELS[format],
        seconds,
        before: source.file.size,
        after: data.byteLength,
        note: notes.filter(Boolean).join(" "),
      });
    } catch (error) {
      if (id !== job.current) return;
      setFailure(failureFrom("FFmpeg could not export this file.", error));
    }
    setExporting(null);
  };

  const update = (change: Partial<Settings>) => setSettings((current) => ({ ...current, ...change }));

  // Format and audio say the same thing about audio formats, so keep them equal.
  const setFormat = (format: Format) =>
    update({
      format,
      audio: isAudioFormat(format) ? "only" : settings.audio === "only" ? "keep" : settings.audio,
    });
  const setAudio = (audio: Audio) =>
    update({
      audio,
      format:
        audio === "only"
          ? isAudioFormat(settings.format) ? settings.format : "mp3"
          : isAudioFormat(settings.format) ? "mp4" : settings.format,
    });

  const togglePlay = () => {
    const video = player.current;
    if (!video) return;
    if (!video.paused) return video.pause();
    if (settings.end && (video.currentTime < settings.start || video.currentTime >= settings.end - 0.05)) {
      video.currentTime = settings.start;
    }
    void video.play().catch(() => {});
  };

  const seek = (to: number) => {
    setTime(to);
    if (player.current) player.current.currentTime = to;
  };

  // timeupdate fires a few times a second, too coarse to stop at the trim end.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const video = player.current;
      if (!video) return;
      if (settings.end && video.currentTime >= settings.end) {
        video.pause();
        video.currentTime = settings.end;
      }
      setTime(video.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, settings.end]);

  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      pick(e.dataTransfer.files);
    },
  };

  const fileInput = (
    <input
      type="file"
      className={styles.hidden}
      accept="video/*,audio/*,.mkv,.avi,.flv,.wmv,.ts,.m4a,.flac,.opus"
      onChange={(e) => {
        pick(e.target.files);
        e.target.value = "";
      }}
    />
  );

  const failureBox = failure && (
    <div className={styles.failure} role="alert">
      <p>{failure.message}</p>
      {failure.log && (
        <details>
          <summary>FFmpeg log</summary>
          <pre>{failure.log}</pre>
        </details>
      )}
    </div>
  );

  const downloadMB = Math.round(
    coreSizes[typeof window !== "undefined" && supportsJSPI() ? "core-jspi" : "core"]["ffmpeg-core.wasm"] / 1e6
  );

  if (!source) {
    return (
      <div className={clsx(styles.editor, styles.empty)} {...dropProps}>
        <h1>Media editor</h1>
        <div className={clsx(styles.dropArea, dragging && styles.over)}>
          <p className={styles.dropTitle}>Drop a video or audio file here</p>
          <label className={styles.primary}>
            Choose a file
            {fileInput}
          </label>
          <p>
            or{" "}
            <button type="button" className={styles.link} onClick={() => void openSample()}>
              try a sample
            </button>
          </p>
        </div>
        <p className={styles.muted}>Files never leave your device.</p>
        <p className={styles.muted} aria-live="polite">{notice}</p>
        {failureBox}
      </div>
    );
  }

  const video = media?.video;
  const audioFormat = isAudioFormat(settings.format);
  const duration = media?.duration ?? 0;
  const length = media ? lengthOf(media, settings) : 0;
  const shown = element && element !== "error" ? element : null;
  const frame = settings.crop !== "off" && !audioFormat && video
    ? frameSize(video.width, video.height, settings.crop, 0)
    : null;
  const plan = media ? budget(media, settings) : {};
  const problem = "problem" in plan ? plan.problem : "";
  const nothing = !!media && media.duration > 0 && length <= 0;
  const busy = exporting !== null || previewing !== null;
  const stream = info?.streams.find((s) => s.index === video?.index);
  const [rate, per] = (stream?.avg_frame_rate ?? "0/0").split("/").map(Number);
  const codecs = [video?.codec, media?.audio?.codec]
    .filter(Boolean)
    .map((codec) => CODECS[codec] ?? codec)
    .join(" and ");
  const details = [
    source.file.name,
    video && `${video.width} × ${video.height}`,
    rate && per ? `${Math.round(rate / per)} fps` : "",
    codecs,
    size(source.file.size),
  ]
    .filter(Boolean)
    .join(", ");
  const previewURL = preview ?? source.url;

  return (
    <div className={clsx(styles.editor, dragging && styles.over)} {...dropProps}>
      <header className={styles.header}>
        <div>
          <h1>Media editor</h1>
          <p className={styles.muted}>Your file stays on this device.</p>
        </div>
        <label className={styles.secondary}>
          Open another file
          {fileInput}
        </label>
      </header>

      <div className={styles.columns}>
        <div className={styles.left}>
          <div className={styles.player}>
            <div className={styles.screen}>
              <div
                className={styles.frame}
                style={
                  shown?.width
                    ? {
                        aspectRatio: `${shown.width} / ${shown.height}`,
                        [shown.width / shown.height > 16 / 9 ? "width" : "height"]: "100%",
                      }
                    : undefined
                }
              >
                <video
                  key={previewURL}
                  ref={player}
                  src={previewURL}
                  playsInline
                  preload="auto"
                  aria-label={`Preview of ${source.file.name}`}
                  onClick={togglePlay}
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onSeeked={(e) => setTime(e.currentTarget.currentTime)}
                  onError={() => setElement("error")}
                  onLoadedMetadata={(e) => {
                    const { videoWidth, videoHeight } = e.currentTarget;
                    setElement({ width: videoWidth, height: videoHeight });
                    e.currentTarget.currentTime = settings.start || 0.001;
                  }}
                />
                {frame && shown?.width > 0 && (
                  <div
                    className={styles.crop}
                    style={{
                      width: `${(100 * frame.cropWidth) / video.width}%`,
                      height: `${(100 * frame.cropHeight) / video.height}%`,
                    }}
                  />
                )}
              </div>
              {(!shown?.width || unplayable) && (
                <p className={styles.placeholder}>
                  {previewing !== null
                    ? "Making a preview"
                    : unplayable
                      ? "No preview"
                      : media && !video
                        ? "Audio file"
                        : ""}
                </p>
              )}
            </div>
            <div className={styles.controls}>
              <button type="button" onClick={togglePlay} disabled={!shown}>
                {playing ? "Pause" : "Play"}
              </button>
              <span>{clock(time)}</span>
              <input
                type="range"
                aria-label="Position"
                aria-valuetext={clock(time)}
                min={0}
                max={duration || 1}
                step={0.1}
                value={time}
                onChange={(e) => seek(Number(e.target.value))}
              />
              <span>{clock(duration)}</span>
            </div>
          </div>

          {duration > 0 && (
            <Timeline
              src={video && shown?.width ? previewURL : null}
              duration={duration}
              start={settings.start}
              end={settings.end}
              time={time}
              onChange={(start, end, to) => {
                update({ start, end });
                seek(to);
              }}
              onSeek={seek}
            />
          )}

          {media && <p className={clsx(styles.muted, styles.details)}>{details}</p>}
          {media && !duration && (
            <p className={clsx(styles.muted, styles.details)}>
              This file does not say how long it is, so it cannot be trimmed.
            </p>
          )}
          {notice && <p className={clsx(styles.muted, styles.details)} aria-live="polite">{notice}</p>}
          {previewing !== null && (
            <div className={styles.details}>
              <Progress label="Making a preview" fraction={previewing} />
              <button type="button" className={styles.secondary} onClick={() => stop("Preview skipped. You can still trim and export.")}>
                Skip preview
              </button>
            </div>
          )}

          <p className={styles.hidden} role="status">
            {result && `Export finished. ${result.label} is ready to download.`}
          </p>
          {result && (
            <div className={styles.result} ref={resultRef} role="region" aria-label="Export result">
              <dl>
                <div className={styles.taken}>
                  <dt>Time taken</dt>
                  <dd>{result.seconds < 10 ? result.seconds.toFixed(2) : result.seconds.toFixed(1)} s</dd>
                </div>
                <div>
                  <dt>Before</dt>
                  <dd>{size(result.before)}</dd>
                </div>
                <div>
                  <dt>After</dt>
                  <dd>{size(result.after)}</dd>
                </div>
              </dl>
              <a href={result.url} download={result.name}>Download {result.label}</a>
              {result.note && <p>{result.note}</p>}
            </div>
          )}
        </div>

        <div className={styles.settings}>
          {!media ? (
            download !== null ? (
              <Progress label={`Downloading FFmpeg, ${downloadMB} MB`} fraction={download} />
            ) : failure ? (
              failureBox
            ) : (
              <Progress label="Reading the file" fraction={null} />
            )
          ) : (
            <>
              <Choices
                legend="Format"
                name="format"
                className={styles.formats}
                options={FORMATS.map((f): [Format, string] => [f, LABELS[f]])}
                value={settings.format}
                onChange={setFormat}
                disabled={(f) => (isAudioFormat(f) ? !media.audio : !video)}
              />
              <Choices<Crop>
                legend="Crop"
                name="crop"
                options={[["off", "Off"], ["1:1", "1:1"], ["16:9", "16:9"], ["9:16", "9:16"]]}
                value={settings.crop}
                onChange={(crop) => update({ crop })}
                disabled={() => !video || audioFormat}
              />
              <div className={styles.pair}>
                <label className={styles.field}>
                  <span>Resolution</span>
                  <select
                    value={settings.resolution}
                    disabled={!video || audioFormat}
                    onChange={(e) => update({ resolution: Number(e.target.value) as Settings["resolution"] })}
                  >
                    <option value={0}>Same as input</option>
                    <option value={1080}>1080p</option>
                    <option value={720}>720p</option>
                    <option value={480}>480p</option>
                  </select>
                </label>
                <label className={styles.field}>
                  <span>Fit under (MB)</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0.1}
                    step="any"
                    placeholder={settings.format === "gif" ? "Not for GIF" : "No limit"}
                    disabled={settings.format === "gif"}
                    value={settings.format === "gif" ? "" : limitText}
                    aria-describedby="editor-problem"
                    onChange={(e) => {
                      setLimitText(e.target.value);
                      update({ limit: Math.max(0, Number(e.target.value) || 0) });
                    }}
                  />
                </label>
              </div>
              <p className={styles.problem} id="editor-problem" aria-live="polite">{problem}</p>
              <Choices<Audio>
                legend="Audio"
                name="audio"
                options={[["keep", "Keep"], ["remove", "Remove"], ["only", "Audio only"]]}
                value={settings.audio}
                onChange={setAudio}
                disabled={(audio) => (audio === "only" ? !media.audio : !video || (audio === "keep" && !media.audio))}
              />
              {exporting === null ? (
                <button
                  type="button"
                  className={styles.primary}
                  disabled={busy || !!problem || nothing}
                  onClick={() => void run()}
                >
                  {length ? `Export ${length.toFixed(1)} seconds` : "Export"} as {LABELS[settings.format]}
                </button>
              ) : (
                <>
                  <Progress
                    label={download !== null ? "Downloading FFmpeg" : "Exporting"}
                    fraction={download ?? exporting}
                  />
                  <button type="button" className={styles.secondary} onClick={() => stop("Export cancelled.")}>
                    Cancel
                  </button>
                </>
              )}
              {failureBox}
            </>
          )}
        </div>
      </div>
      {source.sample && (
        <p className={clsx(styles.muted, styles.credit)}>Big Buck Bunny © Blender Foundation, CC BY 3.0.</p>
      )}
    </div>
  );
}
