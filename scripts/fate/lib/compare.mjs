// Compares a core's framecrc/framemd5 output against a FATE reference file.
//
// Header lines (#tb, #codec_id, #dimensions, ...) describe the stream and are
// compared like any other line, so a wrong sample rate or size fails. Only a
// "#software:" line, which carries a build stamp, is dropped.

function normalize(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => !line.startsWith("#software:"))
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .join("\n");
}

/**
 * @returns {{ok: boolean, diff?: string}}
 */
export function compareOutput(actual, expected) {
  const a = normalize(actual);
  const e = normalize(expected);
  if (a === e) return { ok: true };

  const aLines = a.split("\n");
  const eLines = e.split("\n");
  const firstDiff = aLines.findIndex((line, i) => line !== eLines[i]);
  const line = firstDiff === -1 ? Math.max(aLines.length, eLines.length) - 1 : firstDiff;
  return {
    ok: false,
    diff: `line ${line + 1}: expected ${JSON.stringify(eLines[line] ?? "<missing>")}, got ${JSON.stringify(aLines[line] ?? "<missing>")}`,
  };
}
