import React from "react";
import Link from "@docusaurus/Link";
import styles from "./styles.module.css";

const GROUPS = [
  { name: "Files", formats: ["MP4", "MOV", "MKV", "WebM", "OGG"] },
  {
    name: "Video",
    formats: ["H.264", "H.265", "VP9", "VP8", "Theora", "AV1"],
    note: "Saving AV1 needs a browser that can encode it.",
  },
  { name: "Audio", formats: ["AAC", "MP3", "Opus", "Vorbis", "FLAC", "WAV"] },
  { name: "Images", formats: ["GIF", "WebP", "PNG", "JPEG"] },
  {
    name: "Text",
    formats: ["Subtitles", "Captions"],
    note: "Drawn onto the picture, including right-to-left scripts. You supply the font.",
  },
];

export default function Formats(): React.JSX.Element {
  return (
    <section className={styles.section}>
      <h2>What it can open and save</h2>
      <p className={styles.lead}>
        These are the common ones. FFmpeg can open many more.
      </p>
      <dl className={styles.formats}>
        {GROUPS.map(({ name, formats, note }) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              <ul>
                {formats.map((format) => (
                  <li key={format}>{format}</li>
                ))}
              </ul>
              {note}
            </dd>
          </div>
        ))}
      </dl>
      <p className={styles.note}>
        The audio core handles sound only. Built with x264, x265, libvpx,
        dav1d, libass and other open source libraries.{" "}
        <Link to="/docs/overview#libraries">See every library and version</Link>
      </p>
    </section>
  );
}
