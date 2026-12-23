// @ts-check

/** @type {import('@docusaurus/plugin-content-docs').SidebarsConfig} */
const sidebars = {
  tutorialSidebar: [
    "overview",
    {
      type: "category",
      label: "Getting Started",
      items: [
        "getting-started/installation",
        "getting-started/usage",
        "getting-started/big-files",
        "getting-started/subtitles-and-text",
        "getting-started/progress-and-cancelling",
        "getting-started/errors",
        "getting-started/recipes",
        "getting-started/cores",
        "getting-started/setup",
        "getting-started/nodejs",
        "getting-started/examples",
      ],
    },
    "performance",
    "presets",
    "fate-and-benchmarks",
    "results",
    "migration",
    "faq",
    {
      type: "category",
      label: "API",
      items: ["api/ffmpeg/index", "api/util/index"],
    },
    {
      type: "doc",
      label: "Build Your Own Core",
      id: "contribution/core",
    },
    {
      type: "doc",
      label: "Privacy Policy",
      id: "privacy-policy",
    },
  ],
};

module.exports = sidebars;
