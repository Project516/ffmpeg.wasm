import React from "react";
import clsx from "clsx";
import Link from "@docusaurus/Link";
import useDocusaurusContext from "@docusaurus/useDocusaurusContext";
import Layout from "@theme/Layout";
import HomepageFeatures from "@site/src/components/HomepageFeatures";
import ExternalLibraries from "@site/src/components/ExternalLibraries";
import HeroDemo from "@site/src/components/HeroDemo";

import styles from "./index.module.css";

function HomepageHeader() {
  const { siteConfig } = useDocusaurusContext();
  return (
    <header className={clsx("hero hero--primary", styles.heroBanner)}>
      <div className={clsx("container", styles.heroSplit)}>
        <div>
          <h1 className="hero__title">{siteConfig.title}</h1>
          <p className="hero__subtitle">{siteConfig.tagline}</p>
          <p className={styles.forkNotice}>
            A faster, improved fork of{" "}
            <Link to="https://github.com/ffmpegwasm/ffmpeg.wasm">
              ffmpegwasm/ffmpeg.wasm
            </Link>
            , originally
            created by Jerome Wu. It encodes H.264 and VP9 about twice as fast
            as @ffmpeg/core 0.13.0 in Node.js, and has helpers to convert
            files, read their details and extract frames without FFmpeg
            commands.
          </p>
          <div className={styles.buttons}>
            <Link
              className="button button--secondary button--lg"
              to="/playground"
            >
              Open the full playground
            </Link>
            <Link
              className={clsx("button button--lg", styles.ghost)}
              to="/docs/getting-started/installation"
            >
              Get started
            </Link>
          </div>
          <p className={styles.editorLink}>
            Or <Link to="/editor">edit your own video</Link> in the browser.
          </p>
        </div>
        <HeroDemo />
      </div>
    </header>
  );
}

export default function Home(): React.JSX.Element {
  const { siteConfig } = useDocusaurusContext();
  return (
    <Layout
      title={`${siteConfig.title}`}
      description="ffmpeg.wasm is a pure WebAssembly / JavaScript port of FFmpeg"
    >
      <HomepageHeader />
      <main>
        <HomepageFeatures />
        <ExternalLibraries />
      </main>
    </Layout>
  );
}
