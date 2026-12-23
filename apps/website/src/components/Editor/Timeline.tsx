import React, { useEffect, useRef, useState } from "react";
import { clock } from "./format";
import styles from "./styles.module.css";

const THUMBNAILS = 12;

// A second, muted video element seeks through the file and draws each frame.
// The browser's decoder is fast, and ffmpeg stays free for the export.
const useThumbnails = (src: string | null, duration: number) => {
  const [thumbnails, setThumbnails] = useState<string[]>([]);
  useEffect(() => {
    setThumbnails([]);
    if (!src || !duration) return;
    const video = document.createElement("video");
    const canvas = document.createElement("canvas");
    let index = 0;
    const seek = () => {
      video.currentTime = (duration * (index + 0.5)) / THUMBNAILS;
    };
    video.muted = true;
    video.preload = "auto";
    video.onloadeddata = () => {
      video.onloadeddata = null;
      if (!video.videoWidth) return;
      canvas.width = 160;
      canvas.height = Math.round((160 * video.videoHeight) / video.videoWidth);
      seek();
    };
    video.onseeked = () => {
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL("image/jpeg", 0.7);
      setThumbnails((all) => [...all, image]);
      if (++index < THUMBNAILS) seek();
    };
    video.src = src;
    return () => {
      video.onseeked = video.onloadeddata = null;
      video.removeAttribute("src");
      video.load();
    };
  }, [src, duration]);
  return thumbnails;
};

type Handle = "start" | "end" | "move";

interface Props {
  src: string | null;
  duration: number;
  start: number;
  end: number;
  time: number;
  /** `seek` is the position the preview should show. */
  onChange: (start: number, end: number, seek: number) => void;
  onSeek: (time: number) => void;
}

export default function Timeline({ src, duration, start, end, time, onChange, onSeek }: Props) {
  const thumbnails = useThumbnails(src, duration);
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ handle: Handle | null; x: number; at: number; start: number; end: number } | null>(null);
  const gap = Math.min(0.5, duration / 4);
  const percent = (seconds: number) => `${(100 * seconds) / duration}%`;

  const apply = (handle: Handle, delta: number, from = { start, end }) => {
    if (handle === "start") {
      const next = Math.max(0, Math.min(from.start + delta, from.end - gap));
      onChange(next, from.end, next);
    } else if (handle === "end") {
      const next = Math.min(duration, Math.max(from.end + delta, from.start + gap));
      onChange(from.start, next, next);
    } else {
      const by = Math.max(-from.start, Math.min(delta, duration - from.end));
      onChange(from.start + by, from.end + by, from.start + by);
    }
  };

  const timeAt = (clientX: number) => {
    const box = track.current.getBoundingClientRect();
    return Math.max(0, Math.min(duration, ((clientX - box.left) / box.width) * duration));
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = (e.target as HTMLElement).closest<HTMLElement>("[data-handle]");
    const handle = (target?.dataset.handle as Handle | undefined) ?? null;
    drag.current = { handle, x: e.clientX, at: timeAt(e.clientX), start, end };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
    target?.focus();
    if (!handle) onSeek(drag.current.at);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const from = drag.current;
    if (!from) return;
    if (from.handle) apply(from.handle, timeAt(e.clientX) - from.at, from);
    else onSeek(timeAt(e.clientX));
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const from = drag.current;
    drag.current = null;
    // A click inside the selection moves the playhead there.
    if (from?.handle === "move" && Math.abs(e.clientX - from.x) < 4) onSeek(from.at);
  };

  const onKeyDown = (handle: Handle) => (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 1 : 0.1;
    const delta = {
      ArrowLeft: -step,
      ArrowDown: -step,
      ArrowRight: step,
      ArrowUp: step,
      PageDown: -5,
      PageUp: 5,
      Home: -duration,
      End: duration,
    }[e.key];
    if (delta === undefined) return;
    e.preventDefault();
    apply(handle, delta);
  };

  const slider = (handle: Handle, label: string, value: number, text: string) => ({
    role: "slider",
    tabIndex: 0,
    "data-handle": handle,
    "aria-label": label,
    "aria-valuemin": 0,
    "aria-valuemax": Math.round(duration * 10) / 10,
    "aria-valuenow": Math.round(value * 10) / 10,
    "aria-valuetext": text,
    onKeyDown: onKeyDown(handle),
  });

  return (
    <div>
      <div
        className={styles.timeline}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className={styles.track} ref={track}>
          <div className={styles.thumbnails}>
            {thumbnails.length > 0 &&
              Array.from({ length: THUMBNAILS }, (_, i) =>
                thumbnails[i] ? <img key={i} src={thumbnails[i]} alt="" draggable={false} /> : <span key={i} />
              )}
          </div>
          <div className={styles.shade} style={{ left: 0, width: percent(start) }} />
          <div className={styles.shade} style={{ left: percent(end), right: 0 }} />
          <div className={styles.playhead} style={{ left: percent(time) }} />
          <div className={styles.selection} style={{ left: percent(start), width: percent(end - start) }}>
            <div
              className={styles.move}
              {...slider("move", "Move selection", start, `${clock(start)} to ${clock(end)}`)}
            />
            <div className={styles.startHandle} {...slider("start", "Trim start", start, clock(start))} />
            <div className={styles.endHandle} {...slider("end", "Trim end", end, clock(end))} />
          </div>
        </div>
      </div>
      <div className={styles.times}>
        <span>Start <b>{clock(start)}</b></span>
        <span><b>{(end - start).toFixed(1)} s</b> selected</span>
        <span>End <b>{clock(end)}</b></span>
      </div>
    </div>
  );
}
