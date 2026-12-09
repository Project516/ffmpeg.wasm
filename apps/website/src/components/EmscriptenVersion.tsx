import useDocusaurusContext from "@docusaurus/useDocusaurusContext";

// Read from the Dockerfile's emsdk pin in docusaurus.config.js.
export default function EmscriptenVersion() {
  return <>{useDocusaurusContext().siteConfig.customFields.emscriptenVersion as string}</>;
}
