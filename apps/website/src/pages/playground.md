import coreSizes from "@site/src/data/core-sizes.json";
import BrowserOnly from '@docusaurus/BrowserOnly';
import MuiThemeProvider from "@site/src/components/common/MuiThemeProvider";
import ThemedButton from "@site/src/components/common/ThemedButton";
import ThemedIconButton from "@site/src/components/common/ThemedIconButton";
import CreateNewFolderIcon from "@mui/icons-material/CreateNewFolder";
import RefreshIcon from "@mui/icons-material/Refresh";
import UploadFileIcon from "@mui/icons-material/UploadFile";
import UploadIcon from "@mui/icons-material/Upload";

# Playground

The playground lets you try ffmpeg.wasm without installing anything.

:::tip Quick Start

1. Wait for the assets (about {Math.round(coreSizes["core-jspi"]["ffmpeg-core.wasm"] / 1e6)} MB, or {Math.round(coreSizes.core["ffmpeg-core.wasm"] / 1e6)} MB in a browser without JSPI) to download.
2. Press <ThemedButton>Load Sample Files</ThemedButton> to download and add sample files.
3. Press <ThemedButton variant="contained">Run</ThemedButton> to convert an AVI file to an MP4 file.
4. Download output files.

:::

<BrowserOnly>
  {() => {
    const Playground = require('@site/src/components/Playground').default;
    return <Playground/>
  }}
</BrowserOnly>

<div style={{ height: 32 }} />

:::tip
Demo Video: [https://youtu.be/F01B0fV20QA](https://youtu.be/F01B0fV20QA)
:::

## How to use

> Read [Overview](/docs/overview) first to learn the fundamentals.

A typical flow:

#### Download and load JavaScript and WebAssembly assets

The assets download automatically when you open the playground. Use the switch
to load the multithread core instead:

<MuiThemeProvider>
  <BrowserOnly>
  {() => {
    const CoreSwitcher = require('@site/src/components/Playground/CoreSwitcher').default;
    return <CoreSwitcher/>;
  }}
  </BrowserOnly>
</MuiThemeProvider>

#### Load files into the in-memory File System

When ffmpeg.wasm is loaded, upload files to its in-memory File System so the
ffmpeg.wasm APIs can read them:

<div style={{ maxWidth: 260 }}>
  <MuiThemeProvider>
    <BrowserOnly>
    {() => {
      const FileSystemManager = require('@site/src/components/Playground/Workspace/FileSystemManager').default;
      return (
        <FileSystemManager
          nodes={[
            {name: "..", isDir: true},
            {name: "tmp", isDir: true},
            {name: "home", isDir: true},
            {name: "dev", isDir: true},
            {name: "proc", isDir: true},
            {name: "video.avi", isDir: false},
          ]}
        />
      );
    }}
    </BrowserOnly>
  </MuiThemeProvider>
</div>

<div style={{ height: 32 }} />

- <ThemedIconButton size="small"><UploadFileIcon fontSize="small"
    /></ThemedIconButton>: Upload a media file.
- <ThemedIconButton size="small"><UploadIcon fontSize="small"
    /></ThemedIconButton>: Upload a text file.
- <ThemedIconButton size="small"><CreateNewFolderIcon fontSize="small"
    /></ThemedIconButton>: Create a new folder.
- <ThemedIconButton size="small"><RefreshIcon fontSize="small"
    /></ThemedIconButton>: Refresh File System.

> Press <ThemedButton>Load Sample Files</ThemedButton> to load a set of sample
files.

#### Run a command

With the files in the File System, edit the arguments in the Editor and press
<ThemedButton variant="contained">Run</ThemedButton>:

<div style={{ maxWidth: 480 }}>
  <MuiThemeProvider>
    <BrowserOnly>
    {() => {
      const Editor = require('@site/src/components/Playground/Workspace/Editor').default;
      return (
        <Editor args={JSON.stringify(["-i", "video.avi", "video.mp4"], null, 2)} />
      );
    }}
    </BrowserOnly>
  </MuiThemeProvider>
</div>

<div style={{ height: 32 }} />

#### Download output files

Download the output files from the File System panel.
