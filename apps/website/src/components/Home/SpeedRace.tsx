import React, { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import Link from "@docusaurus/Link";
import useBaseUrl from "@docusaurus/useBaseUrl";
import styles from "./styles.module.css";

// Medians for "1080p H.264 to 720p H.264" in Chrome, from the 0.23.0 blog post.
const LANES = [
  { name: "Original", detail: "@ffmpeg/core 0.13.0", seconds: 32.7 },
  { name: "This fork", detail: "Version 0.23.0, x264", seconds: 12.2 },
  { name: "This fork", detail: "With browser codecs", seconds: 1.6 },
];
// With reduced motion, the strips stand still where they were at this time.
const STILL_AT = Math.min(...LANES.map(({ seconds }) => seconds));

const format = (seconds: number) => `${seconds.toFixed(1)} s`;

/** One film frame in three strips, each uncovered in the time its build took. */
export default function SpeedRace(): React.JSX.Element {
  const [round, setRound] = useState(0);
  const [running, setRunning] = useState(false);
  const race = useRef<HTMLDivElement>(null);
  const frame = useBaseUrl("/img/home-frame.webp");

  useEffect(() => {
    const lanes = Array.from<HTMLElement>(race.current.querySelectorAll(":scope > div"));
    const times = lanes.map((lane) => lane.querySelector("b"));
    const strips = lanes.map((lane) => lane.querySelector("i").getAnimations()[0]);
    if (strips.some((strip) => !strip)) {
      setRunning(false);
      return;
    }
    setRunning(true);
    const timer = setInterval(() => {
      strips.forEach((strip, i) => {
        times[i].textContent = format(
          Math.min(Number(strip.currentTime) / 1000, LANES[i].seconds)
        );
      });
      if (strips.every((strip) => strip.playState === "finished")) {
        clearInterval(timer);
        setRunning(false);
      }
    }, 100);
    return () => clearInterval(timer);
  }, [round]);

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const restart = () => setRound((n) => n + 1);
    motion.addEventListener("change", restart);
    return () => motion.removeEventListener("change", restart);
  }, []);

  const skip = () =>
    race.current
      .querySelectorAll("i")
      .forEach((strip) => strip.getAnimations().forEach((a) => a.finish()));

  return (
    <>
      <div
        key={round}
        ref={race}
        className={styles.race}
        style={{ "--frame": `url("${frame}")` } as React.CSSProperties}
        role="img"
        aria-label="Seconds to resize a 4 second clip from 1080p to 720p in Chrome. The original build takes 32.7, version 0.23.0 takes 12.2, and 0.23.0 with the browser's codecs takes 1.6."
      >
        {LANES.map(({ name, detail, seconds }, i) => (
          <div
            key={detail}
            className={clsx(styles.lane, i === LANES.length - 1 && styles.fastest)}
            style={
              {
                "--lane": i,
                "--seconds": `${seconds}s`,
                "--still": STILL_AT / seconds,
              } as React.CSSProperties
            }
          >
            <i />
            <div>
              <strong>{name}</strong>
              <span>{detail}</span>
            </div>
            <b>{format(seconds)}</b>
          </div>
        ))}
      </div>
      <div className={styles.caption}>
        <p>
          <span className={styles.moving}>A replay at true speed of</span>
          <span className={styles.still}>
            How far each had got when the fastest finished, in
          </span>{" "}
          one benchmark: a 4 second clip going from 1080p to 720p H.264 in
          Chrome 159. Browser codecs give lower quality
          at the same file size.{" "}
          <Link to="/blog/release-0.23.0">Read the benchmark</Link>
        </p>
        <button
          type="button"
          className={styles.replay}
          onClick={() => (running ? skip() : setRound(round + 1))}
        >
          {running ? "Skip to the end" : "Replay the race"}
        </button>
      </div>
    </>
  );
}
