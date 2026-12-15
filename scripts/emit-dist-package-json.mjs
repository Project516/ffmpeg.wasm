#!/usr/bin/env node
// Writes a minimal package.json into a dist subdirectory so Node picks that
// subtree's module system, since packages/util and packages/ffmpeg ship
// CommonJS and ES module builds side by side.
// Usage: node scripts/emit-dist-package-json.mjs <dir> <commonjs|module>
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , dir, type] = process.argv;

if (!dir || (type !== "commonjs" && type !== "module")) {
  console.error(
    "Usage: node scripts/emit-dist-package-json.mjs <dir> <commonjs|module>",
  );
  process.exit(1);
}

writeFileSync(join(dir, "package.json"), JSON.stringify({ type }) + "\n");
