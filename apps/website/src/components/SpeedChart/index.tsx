import React, { useState } from "react";
import clsx from "clsx";
import styles from "./styles.module.css";

export type Core = {
  label: string;
  /** The package this core is compared with. */
  before: string;
  note: string;
  /** Milliseconds of every run, sorted. The bars show the median. */
  rows: { name: string; before: number[]; after: number[] }[];
};

type Props = {
  caption: string;
  after: string;
  cores: Core[];
};

const seconds = (ms: number) =>
  `${(ms / 1000).toFixed(ms < 995 ? 2 : 1)} s`;
const median = (runs: number[]) => runs[Math.floor(runs.length / 2)];

export default function SpeedChart({ caption, after, cores }: Props) {
  const [selected, setSelected] = useState(0);
  const { before, note, rows } = cores[selected];
  const longest = Math.max(
    ...rows.flatMap((row) => [median(row.before), median(row.after)])
  );
  const bar = (runs: number[], className: string) => (
    <div className={clsx(styles.bar, className)}>
      <i
        style={{
          width: `calc((100% - 54px) * ${median(runs) / longest})`,
        }}
      />
      {seconds(median(runs))}
    </div>
  );

  return (
    <figure className={styles.chart}>
      <figcaption className={styles.caption}>{caption}</figcaption>
      <div className={styles.controls}>
        <div className={styles.cores} role="group" aria-label="Results for">
          {cores.map(({ label }, i) => (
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
        <div className={styles.legend}>
          <span className={styles.before}>
            <i />
            {before}
          </span>
          <span className={styles.after}>
            <i />
            {after}
          </span>
        </div>
      </div>
      {rows.map((row) => {
        const ratio = median(row.before) / median(row.after);
        const same = Math.abs(ratio - 1) < 0.03;
        return (
          <div key={row.name} className={styles.row} tabIndex={0}>
            <div className={styles.name}>{row.name}</div>
            <div>
              {bar(row.before, styles.before)}
              {bar(row.after, styles.after)}
            </div>
            <div className={clsx(styles.ratio, same && styles.same)}>
              {same ? "same" : `${ratio.toFixed(1)}x`}
            </div>
            <div className={styles.runs}>
              All runs
              <br />
              {before}: {row.before.map(seconds).join(", ")}
              <br />
              {after}: {row.after.map(seconds).join(", ")}
            </div>
          </div>
        );
      })}
      <p className={styles.note}>{note}</p>
    </figure>
  );
}
