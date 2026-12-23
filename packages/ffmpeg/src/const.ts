export const CORE_VERSION = "0.22.0";
export const CORE_URL = `https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core@${CORE_VERSION}/dist/umd/ffmpeg-core.js`;
export const CORE_JSPI_URL = `https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core-jspi@${CORE_VERSION}/dist/umd/ffmpeg-core.js`;

export enum FFMessageType {
  LOAD = "LOAD",
  EXEC = "EXEC",
  FFPROBE = "FFPROBE",
  OPEN = "OPEN",
  READ = "READ",
  WRITE = "WRITE",
  CLOSE = "CLOSE",
  WRITE_FILE = "WRITE_FILE",
  READ_FILE = "READ_FILE",
  DELETE_FILE = "DELETE_FILE",
  RENAME = "RENAME",
  CREATE_DIR = "CREATE_DIR",
  LIST_DIR = "LIST_DIR",
  DELETE_DIR = "DELETE_DIR",
  ERROR = "ERROR",
  PROGRESS = "PROGRESS",
  LOG = "LOG",
  MOUNT = "MOUNT",
  UNMOUNT = "UNMOUNT",
  CREATE_OUTPUT_STREAM = "CREATE_OUTPUT_STREAM",
  CLOSE_OUTPUT_STREAM = "CLOSE_OUTPUT_STREAM",
  STREAM = "STREAM",
  LINK_URL = "LINK_URL",
}
