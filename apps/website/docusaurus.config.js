// @ts-check

const { themes: prismThemes } = require("prism-react-renderer");
const lightCodeTheme = prismThemes.github;
const darkCodeTheme = prismThemes.dracula;

const baseUrl = "/ffmpeg.wasm/";

const dockerfile = require("fs").readFileSync(
  require("path").join(__dirname, "../../Dockerfile"),
  "utf8"
);
const emscriptenVersion = dockerfile.match(/FROM emscripten\/emsdk:([^\s@]+)/)?.[1];
if (!emscriptenVersion) throw new Error("Dockerfile has no emscripten/emsdk pin");

// Docusaurus adds a runtime function to every bundle, the ffmpeg worker's
// included. That bundle imports no modules, so webpack declares no
// __webpack_require__ for it and the worker throws as it starts.
const declareWorkerRequire = () => ({
  name: "declare-worker-require",
  configureWebpack: () => ({
    plugins: [
      {
        apply: ({ hooks, webpack: { RuntimeGlobals } }) => {
          hooks.thisCompilation.tap("declare-worker-require", (compilation) => {
            compilation.hooks.additionalTreeRuntimeRequirements.tap(
              "declare-worker-require",
              (_chunk, requirements) => requirements.add(RuntimeGlobals.requireScope)
            );
          });
        },
      },
    ],
  }),
});

/** @type {import('@docusaurus/types').Config} */
const config = {
  title: "ffmpeg.wasm",
  tagline:
    "ffmpeg.wasm is a pure WebAssembly / JavaScript port of FFmpeg enabling video & audio record, convert and stream right inside browsers!",
  url: "https://project516.dev",
  baseUrl,
  trailingSlash: true,
  onBrokenLinks: "throw",
  markdown: {
    hooks: {
      onBrokenMarkdownLinks: "warn",
    },
  },
  favicon: "img/favicon.ico",
  customFields: { emscriptenVersion },

  organizationName: "Project516",
  projectName: "ffmpeg.wasm",

  i18n: {
    defaultLocale: "en",
    locales: ["en"],
  },

  presets: [
    [
      "classic",
      /** @type {import('@docusaurus/preset-classic').Options} */
      ({
        docs: {
          sidebarPath: require.resolve("./sidebars.js"),
          editUrl:
            "https://github.com/Project516/ffmpeg.wasm/tree/master/apps/website",
        },
        blog: {
          showReadingTime: true,
          editUrl:
            "https://github.com/Project516/ffmpeg.wasm/tree/master/apps/website",
        },
        theme: {
          customCss: [
            require.resolve("./src/css/custom.css"),
            require.resolve("@fontsource/roboto/300.css"),
            require.resolve("@fontsource/roboto/400.css"),
            require.resolve("@fontsource/roboto/500.css"),
            require.resolve("@fontsource/roboto/700.css"),
          ],
        },
      }),
    ],
  ],

  themeConfig:
    /** @type {import('@docusaurus/preset-classic').ThemeConfig} */
    ({
      navbar: {
        title: "ffmpeg.wasm",
        logo: {
          alt: "ffmpeg.wasm Logo",
          src: "img/logo192.png",
        },
        items: [
          {
            type: "doc",
            docId: "overview",
            position: "left",
            label: "Docs",
          },
          { to: "/playground", label: "Playground", position: "left" },
          { to: "/editor", label: "Editor", position: "left" },
          { to: "/blog", label: "Blog", position: "left" },
          {
            href: "https://github.com/Project516/ffmpeg.wasm",
            label: "GitHub",
            position: "right",
          },
        ],
      },
      footer: {
        style: "dark",
        links: [
          {
            title: "Docs",
            items: [
              {
                label: "Tutorial",
                to: "/docs/overview",
              },
            ],
          },
          {
            title: "Community",
            items: [
              {
                label: "Stack Overflow",
                href: "https://stackoverflow.com/questions/tagged/ffmpeg.wasm",
              },
            ],
          },
          {
            title: "More",
            items: [
              {
                label: "Blog",
                to: "/blog",
              },
              {
                label: "GitHub",
                href: "https://github.com/Project516/ffmpeg.wasm",
              },
            ],
          },
        ],
        copyright: `Copyright © ${new Date().getFullYear()} ffmpeg.wasm contributors. Built with Docusaurus.`,
      },
      prism: {
        theme: lightCodeTheme,
        darkTheme: darkCodeTheme,
        additionalLanguages: ['docker'],
      },
    }),
  plugins: [
    declareWorkerRequire,
    [require.resolve('@easyops-cn/docusaurus-search-local'), {
      indexDocs: true,
      indexBlog: true,
      hashed: true,
    }],
    [
      "docusaurus-plugin-typedoc",
      {
        id: "ffmpeg",
        entryPoints: ["../../packages/ffmpeg/src/index.ts"],
        tsconfig: "../../packages/ffmpeg/tsconfig.json",
        readme: "none",
        out: "docs/api/ffmpeg",
        sidebar: {
          autoConfiguration: true,
        },
      },
    ],
    [
      "docusaurus-plugin-typedoc",
      {
        id: "util",
        entryPoints: ["../../packages/util/src/index.ts"],
        tsconfig: "../../packages/util/tsconfig.json",
        readme: "none",
        out: "docs/api/util",
        sidebar: {
          autoConfiguration: true,
        },
      },
    ],
  ],
  themes: ["@docusaurus/theme-live-codeblock"],
  // coi-serviceworker (vendored in static/, MIT) adds the COOP/COEP headers
  // GitHub Pages cannot send, so the mt core gets SharedArrayBuffer.
  // `coepCredentialless`/`coepDegrade` are off because Safari does not
  // support COEP `credentialless`; require-corp works everywhere. headTags
  // registers it early so the first-visit reload covers the first page load.
  headTags: [
    {
      tagName: "script",
      attributes: {},
      innerHTML: `window.coi = { coepCredentialless: () => false, coepDegrade: () => false };`,
    },
    {
      tagName: "script",
      attributes: {
        src: `${baseUrl}coi-serviceworker.js`,
      },
    },
  ],
};

module.exports = config;
