import React from "react";
import { FFmpeg } from "@project516/ffmpeg-wasm";
import { fetchFile, toBlobURL } from "@project516/ffmpeg-wasm-util";

const ReactLiveScope = {
  React,
  ...React,
  FFmpeg,
  fetchFile,
  toBlobURL,
};
export default ReactLiveScope;
