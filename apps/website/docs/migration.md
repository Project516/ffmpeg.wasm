import MuiThemeProvider from "@site/src/components/common/MuiThemeProvider";
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Paper from '@mui/material/Paper';

# Migrating from @ffmpeg/* to @project516/ffmpeg-wasm* {#migrating-from-ffmpeg-to-project516ffmpeg-wasm}

Move an app from upstream's packages to this fork. For most apps it is a change
of package names:

```diff
- import { FFmpeg } from "@ffmpeg/ffmpeg";
+ import { FFmpeg } from "@project516/ffmpeg-wasm";
```

This fork publishes under the `@project516` npm scope as `ffmpeg-wasm*`
packages starting with 0.13.1, since it cannot publish to the upstream
`@ffmpeg` scope. Coming from `@ffmpeg/ffmpeg` 0.12, only package names and a
couple of build-time details change. `@ffmpeg/ffmpeg` 0.13 added NODEFS mounts,
`load({ threads })` and rejections with `Error` objects, which this fork does
not have. Its rejections from the worker are strings.

1. Swap the packages:

   ```bash
   pnpm remove @ffmpeg/ffmpeg @ffmpeg/util
   pnpm add @project516/ffmpeg-wasm @project516/ffmpeg-wasm-util
   ```

2. Update every import from `@ffmpeg/ffmpeg` and `@ffmpeg/util` to
   `@project516/ffmpeg-wasm` and `@project516/ffmpeg-wasm-util`.

3. If you self-host the core, update its URL from `@ffmpeg/core` (or
   `@ffmpeg/core-mt`) to `@project516/ffmpeg-wasm-core` (or
   `@project516/ffmpeg-wasm-core-mt`).

4. Drop the `workerURL` option from `load()` if you set it, and remove any
   reference to `ffmpeg-core.worker.js`. Current builds no longer emit that
   file. The multi-threaded core's pthread worker is part of
   `ffmpeg-core.js`, and `workerURL` is ignored.

# Migrating from 0.11.x to 0.12+

0.12+ is not backward compatible with 0.11.x. This table maps 0.11.x code to 0.12+.

<MuiThemeProvider>
    <TableContainer>
      <Table sx={{ minWidth: 650 }} aria-label="simple table">
        <TableHead>
          <TableRow>
            <TableCell align="center">0.11.x</TableCell>
            <TableCell align="center">0.12+</TableCell>
            <TableCell align="center">Note</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {[
            {"0.11.x": "import { createFFmpeg } from '@ffmpeg/ffmpeg'", "0.12+": "import { FFmpeg } from '@ffmpeg/ffmpeg'", note: ""},
            {"0.11.x": "createFFmpeg()", "0.12+": "new FFmpeg()", note: "arguments of createFFmpeg() move to ffmpeg.load()"},
            {"0.11.x": "await ffmpeg.load()", "0.12+": "await ffmpeg.load()", note: ""},
            {"0.11.x": "await ffmpeg.run(...args)", "0.12+": "await ffmpeg.exec([...args])", note: ""},
            {"0.11.x": "ffmpeg.FS.writeFile()", "0.12+": "await ffmpeg.writeFile()", note: ""},
            {"0.11.x": "ffmpeg.FS.readFile()", "0.12+": "await ffmpeg.readFile()", note: ""},
            {"0.11.x": "ffmpeg.exit()", "0.12+": "ffmpeg.terminate()", note: ""},
            {"0.11.x": "ffmpeg.setLogger()", "0.12+": "ffmpeg.on(\"log\", () => {})", note: ""},
            {"0.11.x": "ffmpeg.setProgress()", "0.12+": "ffmpeg.on(\"progress\", () => {})", note: ""},
            {"0.11.x": "import { fetchFile } from '@ffmpeg/ffmpeg'", "0.12+": "import { fetchFile } from '@ffmpeg/util'", note: ""},
           ].map((row) => (
            <TableRow
              key={row['0.11.x']}
            >
              <TableCell component="th" scope="row">
                {row['0.11.x']}
              </TableCell>
              <TableCell align="left">{row['0.12+']}</TableCell>
              <TableCell align="left">{row.note}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
</MuiThemeProvider>
