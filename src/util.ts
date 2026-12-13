import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { JSONFilePreset } from "lowdb/node";
import Enquirer from "enquirer";
import type { Page } from "patchright";
import { cfg } from "./config.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** True when running inside a `bun compile` executable (virtual FS is read-only). */
const isCompiledExe =
  /[~]BUN[/\\]/i.test(__dirname) || /[/\\]\$bunfs[/\\]/i.test(__dirname);

/** Writable project root: cwd for compiled exe, otherwise repo root next to `src/`. */
export const projectRoot = isCompiledExe
  ? process.cwd()
  : path.resolve(__dirname, "..");

export const dataDir = (s: string) => path.resolve(projectRoot, "data", s);

/** Returns null if first argument is `'0'` (screenshots disabled). */
export const resolve = (...a: string[]): string | null =>
  a.length && a[0] == "0" ? null : path.resolve(...a);

export const jsonDb = <T>(file: string, defaultData: T) =>
  JSONFilePreset(dataDir(file), defaultData);

export const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export const datetimeUTC = (d = new Date()) =>
  d.toISOString().replace("T", " ").replace("Z", "");

export const datetime = (d = new Date()) =>
  datetimeUTC(new Date(d.getTime() - d.getTimezoneOffset() * 60000));

export const filenamify = (s: string) =>
  s.replaceAll(":", ".").replace(/[^a-z0-9 _\-.]/gi, "_");

type Closeable = { close: () => Promise<unknown> };

export const handleSIGINT = (context: Closeable | null = null) =>
  process.on("SIGINT", async () => {
    console.error("\nInterrupted by SIGINT. Exit!");
    process.exitCode = 130;
    if (context) await context.close();
  });

export const launchChromium = async (options: Record<string, unknown> = {}) => {
  const { chromium } = await import("patchright");

  return chromium.launchPersistentContext(cfg.dir.browser, {
    channel: "chrome",
    headless: false,
    args: [
      "--hide-crash-restore-bubble",
      "--ignore-gpu-blocklist",
      "--enable-unsafe-webgpu",
    ],
    ...options,
  });
};

/** Wait out Cloudflare Turnstile / interstitial before interacting with the store. */
export const waitForCloudflare = async (
  page: Page,
  timeout = cfg.login_timeout,
) => {
  const challenge = page
    .locator(
      "#challenge-running, #cf-challenge-running, .cf-browser-verification, iframe[src*='challenges.cloudflare.com']",
    )
    .or(page.getByText("Verify you are human"))
    .or(page.getByText("Just a moment"))
    .or(page.getByText("Checking your browser"));
  const storeReady = page.locator("egs-navigation");

  const seen = await Promise.race([
    storeReady
      .waitFor({ state: "attached", timeout: 8000 })
      .then(() => "store" as const)
      .catch(() => null),
    challenge
      .first()
      .waitFor({ state: "visible", timeout: 8000 })
      .then(() => "challenge" as const)
      .catch(() => null),
  ]);

  if (seen !== "challenge" && (await challenge.count()) === 0) return;

  console.warn(
    "Cloudflare challenge detected. Solve it in the browser window; waiting up to",
    timeout / 1000,
    "seconds…",
  );
  await notify(
    "epic-games: Cloudflare challenge — solve it in the opened Chrome window.",
  );
  await storeReady.waitFor({ state: "attached", timeout });
  await page.waitForTimeout(1500);
  console.log("Cloudflare challenge cleared.");
};

const enquirer = new Enquirer();
const timeoutPlugin =
  (timeout: number) =>
  (enq: {
    on: (
      event: string,
      cb: (prompt: {
        hint: () => string;
        cancel: () => void;
        on: (e: string, cb: () => void) => void;
      }) => void,
    ) => void;
  }) => {
    enq.on("prompt", (prompt) => {
      const t = setTimeout(() => {
        prompt.hint = () => "timeout";
        prompt.cancel();
      }, timeout);
      prompt.on("submit", () => clearTimeout(t));
      prompt.on("cancel", () => clearTimeout(t));
    });
  };
enquirer.use(timeoutPlugin(cfg.login_timeout));

export const prompt = async (o: Record<string, unknown>) => {
  try {
    const r = (await enquirer.prompt({
      name: "name",
      type: "input",
      message: "Enter value",
      ...o,
    })) as { name?: string };
    return r.name;
  } catch {
    return undefined;
  }
};

export const confirm = (o: Record<string, unknown> = {}) =>
  prompt({ type: "confirm", message: "Continue?", ...o });

export const notify = (html: string) =>
  new Promise<void>((resolve, reject) => {
    if (!cfg.notify) {
      if (cfg.debug) console.debug("notify: NOTIFY is not set!");
      return resolve();
    }
    const args = [cfg.notify, "-i", "html", "-b", `'${html}'`];
    if (cfg.notify_title) args.push(...["-t", cfg.notify_title]);
    if (cfg.debug)
      console.debug(`apprise ${args.map((a) => `'${a}'`).join(" ")}`);
    execFile("apprise", args, (error, stdout, stderr) => {
      if (error) {
        console.log(`error: ${error.message}`);
        if (error.message.includes("command not found")) {
          console.info(
            "Run `pip install apprise`. See https://github.com/vogler/free-games-claimer#notifications",
          );
        }
        return reject(error);
      }
      if (stderr) console.error(`stderr: ${stderr}`);
      if (stdout) console.log(`stdout: ${stdout}`);
      resolve();
    });
  });

export const escapeHtml = (unsafe: string) =>
  unsafe
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

export const html_game_list = (
  games: { url: string; title: string; status: string }[],
) =>
  games
    .map((g) => `- <a href="${g.url}">${escapeHtml(g.title)}</a> (${g.status})`)
    .join("<br>");
