// Runs an FFmpeg command in the Playground of a served website, in every
// browser at once.
// Usage: node test/browser.mjs <site URL> [browser...]
import { chromium, firefox, webkit } from "playwright";

const launchers = { chromium, firefox, webkit };
const [site, ...names] = process.argv.slice(2);
if (!site || names.some((name) => !launchers[name])) {
  console.error("usage: browser.mjs <site URL> [chromium|firefox|webkit...]");
  process.exit(2);
}
const TIMEOUT_MS = 60 * 1000;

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

const tests = { playground };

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
