import React, { useState } from "react";
import Link from "@docusaurus/Link";
import Code from "./Code";
import styles from "./styles.module.css";

const MODES = [
  {
    label: "Best quality",
    text: "x264 runs inside WebAssembly and gives small files that look good. This is what you get when you set nothing.",
    more: "/docs/performance",
    call: "const mp4 = await transcode(ffmpeg, file, {",
    options: { format: "mp4" },
  },
  {
    label: "Fastest",
    text: "The browser's own codecs do the heavy part. Set a bit rate, because quality is lower at the same size. Browsers only, not Node.js.",
    more: "/docs/getting-started/usage#browser-codecs",
    call: "const mp4 = await transcode(ffmpeg, file, {",
    options: { format: "mp4", browserCodecs: true, videoBitrate: "4M" },
  },
  {
    label: "Several at once",
    text: "Each instance encodes a part of the video with x264, and the parts are joined. Two instances took a 10 second clip from 29.6 to 15.4 seconds in Chrome. Each needs its own memory.",
    more: "/docs/getting-started/usage#encode-in-parts",
    call: "const mp4 = await transcode([ffmpeg, ffmpeg2], file, {",
    options: { format: "mp4" },
  },
];

export default function RunModes(): React.JSX.Element {
  const [selected, setSelected] = useState(0);
  const { text, more, call, options } = MODES[selected];
  return (
    <section className={styles.section}>
      <h2>Three ways to run it</h2>
      <div className={styles.modes} role="group" aria-label="Show code for">
        {MODES.map(({ label }, i) => (
          <button
            key={label}
            type="button"
            aria-pressed={i === selected}
            onClick={() => setSelected(i)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className={styles.split}>
        <p>
          {text} <Link to={more}>Read more</Link>
        </p>
        <Code call={call} options={options} />
      </div>
    </section>
  );
}
