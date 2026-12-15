import React, { useState, useEffect, useRef } from "react";
import { FFmpeg } from "@project516/ffmpeg-wasm";
import { toBlobURL } from "@project516/ffmpeg-wasm-util";
import Stack from "@mui/material/Stack";
import MuiThemeProvider from "@site/src/components/common/MuiThemeProvider";
import CoreDownloader from "./CoreDownloader";
import Workspace from "./Workspace";
import { CORE_URL, CORE_JSPI_URL, CORE_MT_URL, supportsJSPI } from "./const";
import CoreSwitcher from "./CoreSwitcher";

enum State {
  NOT_LOADED,
  LOADING,
  LOADED,
}

export default function Playground() {
  const [state, setState] = useState(State.LOADED);
  const [isCoreMT, setIsCoreMT] = useState(false);
  const [url, setURL] = useState("");
  const [received, setReceived] = useState(0);
  const [total, setTotal] = useState(-1);
  const ffmpeg = useRef(new FFmpeg());
  const loadID = useRef(0);
  // The load() call whose worker ffmpeg holds.
  const workerOwner = useRef(0);

  const load = async (mt: boolean = false) => {
    const id = ++loadID.current;
    // A newer load() call supersedes this one.
    const current = () => id === loadID.current;
    setState(State.LOADING);
    const setProgress = ({ url: _url, received: _received, total: _total }) => {
      if (!current()) return;
      setURL(_url as string);
      setReceived(_received);
      setTotal(_total);
    };
    const loadCore = async (url: string) => {
      const coreURL = await toBlobURL(url, "text/javascript", true, setProgress);
      let wasmURL = "";
      try {
        wasmURL = await toBlobURL(
          url.replace(/.js$/g, ".wasm"),
          "application/wasm",
          true,
          setProgress
        );
        if (!current()) throw new Error("superseded by a newer load");
        ffmpeg.current.terminate();
        workerOwner.current = id;
        await ffmpeg.current.load({ coreURL, wasmURL });
      } catch (e) {
        if (workerOwner.current === id) ffmpeg.current.terminate();
        URL.revokeObjectURL(coreURL);
        if (wasmURL) URL.revokeObjectURL(wasmURL);
        throw e;
      }
    };
    try {
      if (mt) {
        await loadCore(CORE_MT_URL);
      } else if (supportsJSPI()) {
        // Same fallback as the library's default load().
        await loadCore(CORE_JSPI_URL).catch((e) => {
          if (!current()) throw e;
          return loadCore(CORE_URL);
        });
      } else {
        await loadCore(CORE_URL);
      }
    } catch (e) {
      // The newer load reports its own outcome.
      if (!current()) return;
      throw e;
    }
    if (current()) setState(State.LOADED);
  };

  useEffect(() => {
    load(isCoreMT);
  }, []);

  return (
    <MuiThemeProvider>
      <Stack spacing={4}>
        <CoreSwitcher
          checked={isCoreMT}
          onChange={(evt) => {
            setIsCoreMT(evt.target.checked);
            load(evt.target.checked);
          }}
        />
        {(() => {
          switch (state) {
            case State.LOADING:
              return <CoreDownloader url={url} received={received} total={total} />;
            case State.LOADED:
              return <Workspace ffmpeg={ffmpeg} />;
            default:
              return <></>;
          }
        })()}
      </Stack>
    </MuiThemeProvider>
  );
}
