import path from "node:path";
import { execFile } from "node:child_process";
import { JSONFilePreset } from "lowdb/node";
import Enquirer from "enquirer";
import type { Page } from "patchright";
import { cfg } from "./config.js";
import { dataDir } from "./paths";

export { dataDir, projectRoot } from "./paths";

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

let sigintCloseTarget: Closeable | null = null;
let sigintHandlerInstalled = false;

/** Registers SIGINT once; pass a new context on relaunch to close the active browser. */
export const handleSIGINT = (context: Closeable | null = null) => {
  sigintCloseTarget = context;
  if (sigintHandlerInstalled) return;
  sigintHandlerInstalled = true;
  process.on("SIGINT", async () => {
    console.error("\nInterrupted by SIGINT. Exit!");
    process.exitCode = 130;
    if (sigintCloseTarget) await sigintCloseTarget.close();
  });
};

/** Headed: system Chrome (Patchright). Headless: bundled Chromium — Chrome channel exits 21 on this profile (Windows). */
export const persistentContextOptions = (
  overrides: Record<string, unknown> = {},
) => ({
  ...(cfg.headless ? {} : { channel: "chrome" as const }),
  headless: cfg.headless,
  viewport: { width: cfg.width, height: cfg.height },
  locale: "en-US",
  handleSIGINT: false,
  args: [
    "--hide-crash-restore-bubble",
    "--ignore-gpu-blocklist",
    "--enable-unsafe-webgpu",
  ],
  ...overrides,
});

export const launchChromium = async (options: Record<string, unknown> = {}) => {
  const { chromium } = await import("patchright");

  return chromium.launchPersistentContext(
    cfg.dir.browser,
    persistentContextOptions(options),
  );
};

const cloudflareChallengeLocator = (page: Page) =>
  page
    .locator(
      "#challenge-running, #cf-challenge-running, .cf-browser-verification, iframe[src*='challenges.cloudflare.com']",
    )
    .or(page.getByText("Verify you are human"))
    .or(page.getByText("Just a moment"))
    .or(page.getByText("Checking your browser"));

/** Wait out Cloudflare Turnstile / interstitial before interacting with the store. */
export const waitForCloudflare = async (
  page: Page,
  timeout = cfg.login_timeout,
  interactive = !cfg.headless,
): Promise<"ok" | "needs-interactive"> => {
  const challenge = cloudflareChallengeLocator(page);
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

  if (seen !== "challenge" && (await challenge.count()) === 0) return "ok";

  if (!interactive) {
    console.warn(
      "Cloudflare challenge in headless mode — reopening headed system Chrome so you can solve it…",
    );
    return "needs-interactive";
  }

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
  return "ok";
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
