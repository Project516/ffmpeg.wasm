import React from "react";
import Layout from "@theme/Layout";
import Editor from "@site/src/components/Editor";

export default function EditorPage(): React.JSX.Element {
  return (
    <Layout
      title="Media editor"
      description="Trim, crop, convert and shrink video and audio in your browser. Files never leave your device."
    >
      <main>
        <Editor />
      </main>
    </Layout>
  );
}
