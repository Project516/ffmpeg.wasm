// Needs a Node.js that loads TypeScript without a flag, such as 22.18 or 24:
// node --test apps/website/src/components/Editor/args.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { budget, buildPlan, frameSize } from "./args.ts";

const media = {
  duration: 10,
  bytes: 5e6,
  video: { index: 0, codec: "h264", width: 1280, height: 720 },
  audio: { codec: "aac", sampleRate: 48000, channels: 2 },
};
const settings = {
  format: "mp4", start: 0, end: 10, crop: "off", resolution: 0, limit: 0, audio: "keep",
};
const plan = (change, source = media) =>
  buildPlan(source, { ...settings, ...change }, "in.mp4", "out");

test("copies when only the trim or container changes", () => {
  const { copy, commands } = plan({ start: 2, end: 5 });
  assert.equal(copy, "all");
  assert.deepEqual(commands[0].slice(0, 6), ["-ss", "2.000", "-i", "in.mp4", "-t", "3.000"]);
});

test("encodes for a crop only when it changes the picture", () => {
  assert.equal(plan({ crop: "16:9" }).copy, "all");
  assert.equal(plan({ crop: "1:1" }).copy, "none");
});

test("encodes when the container cannot hold the streams", () => {
  assert.equal(plan({ format: "webm" }).copy, "none");
});

test("never scales up", () => {
  assert.equal(frameSize(640, 360, "off", 1080).width, 640);
  assert.deepEqual(frameSize(1920, 1080, "9:16", 480), {
    cropWidth: 606, cropHeight: 1080, width: 480, height: 854,
  });
});

test("a size limit sets a ceiling, or says why it cannot", () => {
  const { video, audio } = budget(media, { ...settings, limit: 2 });
  assert.ok((video + audio) * 11 <= 2e6 * 8);
  assert.match(budget(media, { ...settings, limit: 0.05 }).problem, /at least/);
});

test("a file that already fits a size limit is copied", () => {
  const small = { ...media, duration: 60, bytes: 3e5 };
  const change = { end: 60, limit: 0.5 };
  assert.equal(plan(change, small).copy, "all");
  assert.throws(() => plan(change, small).fallback(), /at least/);
  assert.match(budget(small, { ...settings, ...change, crop: "1:1" }).problem, /at least/);
});
