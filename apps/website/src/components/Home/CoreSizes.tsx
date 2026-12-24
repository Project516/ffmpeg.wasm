import React from "react";
import Link from "@docusaurus/Link";
import coreSizes from "@site/src/data/core-sizes.json";
import styles from "./styles.module.css";

const CORES = [
  { name: "core-jspi", text: "The default in current browsers and Node.js." },
  { name: "core", text: "The fallback for browsers without JSPI. Needs no special headers." },
  { name: "core-mt", text: "For long encodes on pages with COOP and COEP headers." },
  { name: "core-audio", text: "Sound only." },
] as const;

const bytesOf = (name: (typeof CORES)[number]["name"]) =>
  coreSizes[name]["ffmpeg-core.wasm"];
const largest = Math.max(...CORES.map(({ name }) => bytesOf(name)));
const formatMB = (bytes: number) =>
  `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;

export default function CoreSizes(): React.JSX.Element {
  return (
    <section className={styles.section}>
      <h2>Choose what to download</h2>
      <dl className={styles.cores}>
        {CORES.map(({ name, text }) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd
              className={styles.size}
              style={{ width: `${(bytesOf(name) / largest) * 100}%` }}
            >
              {formatMB(bytesOf(name))}
            </dd>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      <p className={styles.note}>
        Sizes are before compression.{" "}
        <Link to="/docs/getting-started/cores">Compare the cores</Link>
      </p>
    </section>
  );
}
