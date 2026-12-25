import React from "react";
import clsx from "clsx";
import Link from "@docusaurus/Link";
import useDocusaurusContext from "@docusaurus/useDocusaurusContext";
import Layout from "@theme/Layout";
import CoreSizes from "@site/src/components/Home/CoreSizes";
import Formats from "@site/src/components/Home/Formats";
import RunModes from "@site/src/components/Home/RunModes";
import SpeedRace from "@site/src/components/Home/SpeedRace";
import TurnInto from "@site/src/components/Home/TurnInto";
import styles from "@site/src/components/Home/styles.module.css";
import "@fontsource-variable/familjen-grotesk";

const INSTALL = "/docs/getting-started/installation";

export default function Home(): React.JSX.Element {
  const { siteConfig } = useDocusaurusContext();
  return (
    <Layout
      title={siteConfig.title}
      description="Convert and edit video and audio in the browser or Node.js with FFmpeg compiled to WebAssembly."
    >
      <main className={styles.page}>
        <header className={styles.hero}>
          <h1>Fast FFmpeg for the browser</h1>
          <div>
            <p>
              Convert and edit video inside a web page. Files stay on your
              device.
            </p>
            <div className={styles.buttons}>
              <a className={styles.button} href="#try">
                Try it on a video
              </a>
              <Link className={clsx(styles.button, styles.quiet)} to={INSTALL}>
                Get started
              </Link>
            </div>
          </div>
        </header>
        <SpeedRace />
        <TurnInto />
        <RunModes />
        <Formats />
        <CoreSizes />
        <section className={clsx(styles.section, styles.split)}>
          <div>
            <h2>Add it to your project</h2>
            <p>
              Coming from <code>@ffmpeg/ffmpeg</code>? The API is nearly the
              same, so you swap the package names. The wrapper is AGPL, where
              the original is MIT.
            </p>
            <div className={styles.buttons}>
              <Link className={styles.button} to={INSTALL}>
                Get started
              </Link>
              <Link className={clsx(styles.button, styles.quiet)} to="/docs/migration">
                Migrate
              </Link>
            </div>
          </div>
          <pre className={styles.code} tabIndex={0}>
            pnpm add <b>@project516/ffmpeg-wasm</b>
          </pre>
        </section>
        <p className={styles.credits}>
          An independent fork of{" "}
          <Link to="https://github.com/ffmpegwasm/ffmpeg.wasm">
            ffmpegwasm/ffmpeg.wasm
          </Link>
          , created by Jerome Wu. Sample video: Big Buck Bunny © Blender
          Foundation, CC BY 3.0. The times in the race are medians from GitHub
          Actions runners without a graphics card.
        </p>
      </main>
    </Layout>
  );
}
