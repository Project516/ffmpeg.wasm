// Runs FFmpeg on the homepage, in the Playground and in the editor of a served
// website, in every browser at once.
// Usage: node test/browser.mjs <site URL> [browser...]
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";

const launchers = { chromium, firefox, webkit };
const [site, ...names] = process.argv.slice(2);
if (!site || names.some((name) => !launchers[name])) {
  console.error("usage: browser.mjs <site URL> [chromium|firefox|webkit...]");
  process.exit(2);
}
const fixture = fileURLToPath(new URL("../../../tests/fixtures/av1.webm", import.meta.url));
const TIMEOUT_MS = 60 * 1000;

const home = async (page) => {
  await page.goto(site);
  await page.waitForFunction(() => crossOriginIsolated);
  for (const [result, made] of [["an MP4", "an MP4"], ["five stills", "5 stills"]]) {
    await page.getByRole("combobox", { name: "Turn a video into" }).selectOption(result);
    await page.getByRole("button", { name: "Run it" }).click();
    const status = page.getByRole("status").filter({ hasText: /^Made|could not/i });
    await status.waitFor();
    const text = await status.innerText();
    if (!text.startsWith(`Made ${made} in`)) throw new Error(text);
  }
};

const playground = async (page) => {
  await page.goto(new URL("playground", site).href);
  // The first visit reloads once to become cross-origin isolated.
  await page.waitForFunction(() => crossOriginIsolated);
  // The sample is listed once the core runs and has the file.
  await page.getByText("video.webm", { exact: true }).waitFor();
  // The page also shows copies of the button in its instructions.
  await page
    .locator(".MuiPaper-root")
    .getByRole("button", { name: "Run", exact: true })
    .first()
    .click();
  const exit = await page.getByText(/ffmpeg exited with code/).textContent();
  if (!/code 0\b/.test(exit)) throw new Error(exit);
  await page.getByText("video.mp4", { exact: true }).waitFor();
};

const editor = async (page) => {
  await page.goto(new URL("editor", site).href);
  await page.waitForFunction(() => crossOriginIsolated);
  await page.locator('input[type="file"]').setInputFiles(fixture);
  const exportAs = async (label, signature) => {
    await page.getByRole("button", { name: new RegExp(`^Export .* as ${label}$`) }).click();
    const link = page.getByRole("link", { name: `Download ${label}` });
    const failure = page.getByRole("alert");
    await link.or(failure).waitFor();
    if (await failure.count()) throw new Error(await failure.innerText());
    const start = await link.evaluate(async ({ href }) =>
      (await (await fetch(href)).text()).slice(0, 64)
    );
    if (!start.includes(signature)) throw new Error(`the ${label} export is not ${label}`);
  };
  await exportAs("WebM", "webm");
  await page.getByRole("radio", { name: "MP4", exact: true }).check();
  await page.getByRole("radio", { name: "1:1", exact: true }).check();
  await exportAs("MP4", "ftyp");
  await page.getByRole("radio", { name: "GIF", exact: true }).check();
  await exportAs("GIF", "GIF89a");
};

const tests = { home, playground, editor };

const run = async (browserName) => {
  const browser = await launchers[browserName].launch();
  let failed = false;
  for (const [name, test] of Object.entries(tests)) {
    const logs = [];
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT_MS);
    page.on("console", (m) => logs.push(`[console:${m.type()}] ${m.text()}`));
    page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
    const start = performance.now();
    try {
      await test(page);
      console.log(`ok ${name} (${browserName}), ${Math.round(performance.now() - start)} ms`);
    } catch (error) {
      failed = true;
      console.log(`::error::${name} (${browserName}): ${error.message.split("\n")[0]}`);
      console.log([error.message, ...logs].join("\n"));
    }
    await page.close();
  }
  await browser.close();
  return failed;
};

const failures = await Promise.all((names.length ? names : Object.keys(launchers)).map(run));
process.exit(failures.includes(true) ? 1 : 0);
