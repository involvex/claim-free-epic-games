import {
  chromium,
  type BrowserContext,
  type Page,
  type Request,
  type Response,
} from "patchright";
import { authenticator } from "otplib";
import chalk from "chalk";
import path from "path";
import { existsSync, writeFileSync } from "fs";
import {
  resolve,
  jsonDb,
  datetime,
  filenamify,
  prompt,
  notify,
  html_game_list,
  handleSIGINT,
  waitForCloudflare,
  persistentContextOptions,
} from "./util";
import { cfg } from "./config";

const screenshot = (...a: string[]) =>
  resolve(cfg.dir.screenshots, "epic-games", ...a);

const URL_CLAIM = "https://store.epicgames.com/en-US/free-games";
const URL_LOGIN =
  "https://www.epicgames.com/id/login?lang=en-US&noHostRedirect=true&redirectUrl=" +
  URL_CLAIM;
const BUY_BUTTON_SELECTOR =
  'button[data-testid="purchase-cta-button"], button[class*="_sidebarBuyButton"]';
const CHECKOUT_IFRAME_SELECTOR =
  'iframe[title="Checkout"], iframe[src*="checkout"], #webPurchaseContainer iframe';
const AGE_GATE_CONTINUE_SELECTOR = 'button:has-text("Continue")';
const AGE_GATE_TEXT =
  /mature content|provide your date of birth|recommended only for ages/i;

type GameRecord = {
  title?: string;
  time?: string;
  url?: string;
  status?: string;
};

type DbShape = Record<string, Record<string, GameRecord>>;

console.log(datetime(), "started checking epic-games");

const db = await jsonDb<DbShape>("epic-games.json", {});

if (cfg.time) console.time("startup");

// Patchright + real Chrome avoids Playwright CDP leaks that make Cloudflare
// reset the page after you solve the captcha. Do not set a custom userAgent
// or addInitScript stealth — both get detected.
const epicPersistentOptions = (overrides: Record<string, unknown> = {}) =>
  persistentContextOptions({
    recordVideo: cfg.record
      ? { dir: "data/record/", size: { width: cfg.width, height: cfg.height } }
      : undefined,
    recordHar: cfg.record
      ? { path: `data/record/eg-${filenamify(datetime())}.har` }
      : undefined,
    ...overrides,
  });

if (cfg.headless) {
  const debugNote = cfg.debug ? " (DEBUG=1 verbose logging still on.)" : "";
  console.warn(
    `Running headless (SHOW=0) with bundled Chromium — not system Chrome.${debugNote} Cloudflare opens system Chrome automatically if needed.`,
  );
}

let context: BrowserContext = await chromium.launchPersistentContext(
  cfg.dir.browser,
  epicPersistentOptions(),
);

if (cfg.debug) console.log(chromium.executablePath());

handleSIGINT(context);

if (!cfg.debug) context.setDefaultTimeout(cfg.timeout);

let cloudflareInteractive = !cfg.headless;

const addEpicCookies = async () =>
  context.addCookies([
    {
      name: "OptanonAlertBoxClosed",
      value: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
      domain: ".epicgames.com",
      path: "/",
    },
    {
      name: "HasAcceptedAgeGates",
      value: "USK:9007199254740991,general:18,EPIC SUGGESTED RATING:18",
      domain: "store.epicgames.com",
      path: "/",
    },
  ]);

const existing = context.pages()[0];
let page: Page = existing ?? (await context.newPage());

const acceptAgeGate = async () => {
  const continueButton = page.locator(AGE_GATE_CONTINUE_SELECTOR).first();
  const hasDateOfBirthGate =
    (await page.locator('[data-testid="AgeSelect"]').count()) > 0;
  const hasAgeGateText = (await page.getByText(AGE_GATE_TEXT).count()) > 0;
  const hasContinueButton = (await continueButton.count()) > 0;

  if (!hasContinueButton || (!hasDateOfBirthGate && !hasAgeGateText)) {
    return false;
  }

  console.log("  Age verification detected; continuing past age gate.");
  if (hasDateOfBirthGate) {
    await page.locator("#month_toggle").click();
    await page.locator('#month_menu li:has-text("01")').click();
    await page.locator("#day_toggle").click();
    await page.locator('#day_menu li:has-text("01")').click();
    await page.locator("#year_toggle").click();
    await page.locator('#year_menu li:has-text("1987")').click();
  }

  await continueButton.click({ delay: 111 });
  await page
    .locator(BUY_BUTTON_SELECTOR)
    .first()
    .waitFor({ state: "attached", timeout: cfg.timeout })
    .catch(() => {});
  return true;
};

const waitForBuyButtonReady = async () => {
  for (let attempt = 0; attempt < 2; attempt++) {
    await acceptAgeGate();
    const ageGate = page
      .locator('[data-testid="AgeSelect"]')
      .or(page.getByText(AGE_GATE_TEXT))
      .first();

    const result = await Promise.any([
      page
        .waitForFunction(
          (sel) => {
            const btn = document.querySelector(sel);
            const text = btn?.textContent?.trim() ?? "";
            return /[ei]/i.test(text) && text.toLowerCase() !== "loading";
          },
          BUY_BUTTON_SELECTOR,
          { timeout: cfg.timeout },
        )
        .then(() => "button" as const),
      ageGate
        .waitFor({ state: "visible", timeout: cfg.timeout })
        .then(() => "age-gate" as const),
    ]);

    if (result === "button") return;
  }

  await page.waitForFunction(
    (sel) => {
      const btn = document.querySelector(sel);
      const text = btn?.textContent?.trim() ?? "";
      return /[ei]/i.test(text) && text.toLowerCase() !== "loading";
    },
    BUY_BUTTON_SELECTOR,
    { timeout: cfg.timeout },
  );
};

const ensureCloudflare = async () => {
  let status = await waitForCloudflare(
    page,
    cfg.login_timeout,
    cloudflareInteractive,
  );
  if (status !== "needs-interactive") return;

  const returnUrl = page.url();
  await context.close();
  context = await chromium.launchPersistentContext(
    cfg.dir.browser,
    epicPersistentOptions({ channel: "chrome", headless: false }),
  );
  handleSIGINT(context);
  if (!cfg.debug) context.setDefaultTimeout(cfg.timeout);
  cloudflareInteractive = true;
  page = context.pages()[0] ?? (await context.newPage());
  await addEpicCookies();
  await page.goto(returnUrl.includes("epicgames") ? returnUrl : URL_CLAIM, {
    waitUntil: "domcontentloaded",
  });
  status = await waitForCloudflare(page, cfg.login_timeout, true);
  if (status !== "ok") {
    throw new Error(
      "Cloudflare challenge still blocking after opening headed Chrome.",
    );
  }
};

if (cfg.debug)
  console.debug(
    await page.evaluate(() => [
      (({ width, height, availWidth, availHeight }) => ({
        width,
        height,
        availWidth,
        availHeight,
      }))(window.screen),
      navigator.userAgent,
      navigator.platform,
      navigator.vendor,
    ]),
  );
if (cfg.debug_network) {
  const filter = (r: Request | Response) =>
    r.url().includes("store.epicgames.com");
  page.on(
    "request",
    (request) =>
      filter(request) && console.log(">>", request.method(), request.url()),
  );
  page.on(
    "response",
    (response) =>
      filter(response) && console.log("<<", response.status(), response.url()),
  );
}

const notify_games: { title: string; url: string; status: string }[] = [];
let user: string | null = null;

try {
  await addEpicCookies();

  await page.goto(URL_CLAIM, { waitUntil: "domcontentloaded" });
  await ensureCloudflare();

  if (cfg.time) console.timeEnd("startup");
  if (cfg.time) console.time("login");

  page
    .locator(AGE_GATE_CONTINUE_SELECTOR)
    .click()
    .catch(() => {});

  while (
    (await page.locator("egs-navigation").getAttribute("isloggedin")) != "true"
  ) {
    console.error(
      "Not signed in anymore. Please login in the browser or here in the terminal.",
    );
    if (cfg.novnc_port)
      console.info(
        `Open http://localhost:${cfg.novnc_port} to login inside the docker container.`,
      );
    if (!cfg.debug) context.setDefaultTimeout(cfg.login_timeout);
    console.info(`Login timeout is ${cfg.login_timeout / 1000} seconds!`);
    await page.goto(URL_LOGIN, { waitUntil: "domcontentloaded" });
    await ensureCloudflare();
    if (cfg.eg_email && cfg.eg_password)
      console.info("Using email and password from environment.");
    else
      console.info(
        "Press ESC to skip the prompts if you want to login in the browser (not possible in headless mode).",
      );
    const notifyBrowserLogin = async () => {
      console.log("Waiting for you to login in the browser.");
      await notify(
        "epic-games: no longer signed in and not enough options set for automatic login.",
      );
    };
    const email = cfg.eg_email || (await prompt({ message: "Enter email" }));
    if (!email) await notifyBrowserLogin();
    else {
      page
        .waitForSelector(".h_captcha_challenge iframe")
        .then(async () => {
          console.error(
            "Got a captcha during login (likely due to too many attempts)! You may solve it in the browser, get a new IP or try again in a few hours.",
          );
          await notify("epic-games: got captcha during login. Please check.");
        })
        .catch(() => {});
      page
        .waitForSelector('p:has-text("Incorrect response.")')
        .then(async () => {
          console.error("Incorrect response for captcha!");
        })
        .catch(() => {});
      await page.fill("#email", email);
      const password =
        email &&
        (cfg.eg_password ||
          (await prompt({ type: "password", message: "Enter password" })));
      if (!password) await notifyBrowserLogin();
      else {
        await page.fill("#password", password);
        await page.click('button[type="submit"]');
      }
      const error = page.locator("#form-error-message");
      error
        .waitFor()
        .then(async () => {
          console.error("Login error:", await error.innerText());
          console.log("Please login in the browser!");
        })
        .catch(() => {});
      page
        .waitForURL("**/id/login/mfa**")
        .then(async () => {
          console.log(
            "Enter the security code to continue - This appears to be a new device, browser or location. A security code has been sent to your email address at ...",
          );
          const otp =
            (cfg.eg_otpkey && authenticator.generate(cfg.eg_otpkey)) ||
            (await prompt({
              type: "text",
              message: "Enter two-factor sign in code",
              validate: (n: string | number) =>
                n.toString().length == 6 || "The code must be 6 digits!",
            }));
          if (!otp) return;
          await page
            .locator('input[name="code-input-0"]')
            .pressSequentially(otp.toString());
          await page.click('button[type="submit"]');
        })
        .catch(() => {});
    }
    await page.waitForURL(URL_CLAIM);
    await ensureCloudflare();
    if (!cfg.debug) context.setDefaultTimeout(cfg.timeout);
  }
  user = await page.locator("egs-navigation").getAttribute("displayname");
  if (!user) throw new Error("Logged in but displayname is missing");
  console.log(`Signed in as ${user}`);
  db.data[user] ||= {};
  if (cfg.time) console.timeEnd("login");
  if (cfg.time) console.time("claim all games");

  const game_loc = page.locator('a:has(span:text-is("Free Now"))');
  await game_loc
    .last()
    .waitFor()
    .catch(() => {
      console.error(
        "Seems like currently there are no free games available in your region...",
      );
    });
  const urlSlugs = await Promise.all(
    (await game_loc.elementHandles()).map((a) => a.getAttribute("href")),
  );
  const urls = urlSlugs
    .filter((s): s is string => Boolean(s))
    .map((s) => (s.startsWith("http") ? s : "https://store.epicgames.com" + s));
  console.log("Free games:", urls);

  for (const url of urls) {
    if (cfg.time) console.time("claim game");
    await page.goto(url);
    await ensureCloudflare();

    // Wait until CTA has real text (not empty / "Loading"). Old chained
    // :has-text("e") locators raced auth redirects and timed out.
    await waitForBuyButtonReady();
    const purchaseBtn = page.locator(BUY_BUTTON_SELECTOR).first();
    const btnText = (await purchaseBtn.innerText()).toLowerCase();

    let title: string;
    let bundle_includes: string[] | undefined;
    if (await page.locator('span:text-is("About Bundle")').count()) {
      title = (
        await page
          .locator(`span:has-text("Buy"):left-of(${BUY_BUTTON_SELECTOR})`)
          .first()
          .innerText()
      ).replace("Buy ", "");
      try {
        bundle_includes = await Promise.all(
          (await page.locator(".product-card-top-row h5").all()).map((b) =>
            b.innerText(),
          ),
        );
      } catch (e) {
        console.error('Failed to get "Bundle Includes":', e);
      }
    } else {
      title = await page.locator("h1").first().innerText();
    }
    const game_id = page.url().split("/").pop() ?? filenamify(title);
    const userGames = db.data[user]!;
    const existedInDb = userGames[game_id];
    userGames[game_id] ||= { title, time: datetime(), url: page.url() };
    const game = userGames[game_id]!;
    console.log("Current free game:", chalk.blue(title));
    if (bundle_includes)
      console.log("  This bundle includes:", bundle_includes);
    const notify_game = { title, url, status: "failed" };
    notify_games.push(notify_game);

    if (btnText == "in library") {
      console.log("  Already in library! Nothing to claim.");
      if (!existedInDb) await notify(`Game already in library: ${url}`);
      notify_game.status = "existed";
      game.status ||= "existed";
      if (game.status.startsWith("failed")) game.status = "manual";
    } else if (btnText == "requires base game") {
      console.log("  Requires base game! Nothing to claim.");
      notify_game.status = "requires base game";
      game.status ||= "failed:requires-base-game";
      const overview = await page
        .locator('a:has-text("Overview")')
        .getAttribute("href");
      if (overview) {
        const baseUrl = overview.startsWith("http")
          ? overview
          : "https://store.epicgames.com" + overview;
        console.log("  Base game:", baseUrl);
        urls.push(baseUrl);
        urls.push(url);
      }
    } else {
      console.log("  Not in library yet! Click", btnText);
      await purchaseBtn.click({ delay: 11 });

      acceptAgeGate().catch(() => {});
      page.click('button:has-text("Yes, buy now")').catch(() => {});

      page
        .locator(':has-text("end user license agreement")')
        .first()
        .waitFor({ state: "visible", timeout: 8000 })
        .then(async () => {
          console.log("  Accept End User License Agreement (only needed once)");
          await page.locator("input#agree").check();
          await page.locator('button:has-text("Accept")').click();
        })
        .catch(() => {
          if (cfg.debug) console.debug("  No EULA prompt (skipped).");
        });

      await page.waitForSelector(CHECKOUT_IFRAME_SELECTOR);
      const iframe = page.frameLocator(CHECKOUT_IFRAME_SELECTOR);
      if (
        (await iframe
          .locator(':has-text("unavailable in your region")')
          .count()) > 0
      ) {
        console.error("  This product is unavailable in your region!");
        game.status = notify_game.status = "unavailable-in-region";
        if (cfg.time) console.timeEnd("claim game");
        continue;
      }

      iframe
        .locator(".payment-pin-code")
        .waitFor()
        .then(async () => {
          if (!cfg.eg_parentalpin) {
            console.error(
              "  EG_PARENTALPIN not set. Need to enter Parental Control PIN manually.",
            );
            notify(
              "epic-games: EG_PARENTALPIN not set. Need to enter Parental Control PIN manually.",
            );
            return;
          }
          await iframe
            .locator("input.payment-pin-code__input")
            .first()
            .pressSequentially(cfg.eg_parentalpin);
          await iframe
            .locator('button:has-text("Continue")')
            .click({ delay: 11 });
        })
        .catch(() => {});

      if (cfg.debug) await page.pause();
      if (cfg.dryrun) {
        console.log("  DRYRUN=1 -> Skip order!");
        notify_game.status = "skipped";
        if (cfg.time) console.timeEnd("claim game");
        continue;
      }

      await iframe
        .locator(
          'button:has-text("Add to library"):not(:has(.payment-loading--loading)), button:has-text("Place Order"):not(:has(.payment-loading--loading))',
        )
        .click({ delay: 11 });

      const btnAgree = iframe.locator('button:has-text("I Accept")');
      btnAgree
        .waitFor()
        .then(() => btnAgree.click())
        .catch(() => {});
      try {
        const captcha = iframe.locator(
          "#h_captcha_challenge_checkout_free_prod iframe",
        );
        captcha
          .waitFor()
          .then(async () => {
            console.error(
              "  Got hcaptcha challenge! Lost trust due to too many login attempts? You can solve the captcha in the browser or get a new IP address.",
            );
            await notify(
              `epic-games: got captcha challenge for.\nGame link: ${url}`,
            );
          })
          .catch(() => {});
        iframe
          .locator(
            '.payment__errors:has-text("Failed to challenge captcha, please try again later.")',
          )
          .waitFor()
          .then(async () => {
            console.error(
              "  Failed to challenge captcha, please try again later.",
            );
            await notify(
              "epic-games: failed to challenge captcha. Please check.",
            );
          })
          .catch(() => {});
        await Promise.any([
          page
            .locator("#launcher-onboard-install-prompt-title")
            .waitFor({ state: "attached" }),
          page
            .locator('button:has-text("Yes, it\'s installed")')
            .waitFor({ state: "attached" }),
          page.locator("text=It's all yours").waitFor({ state: "attached" }),
          page
            .locator("text=Download the Epic Games Launcher to play")
            .waitFor({ state: "attached" }),
          page
            .locator("text=Is Epic Games Launcher installed?")
            .waitFor({ state: "attached" }),
          page.locator("text=Thank you").waitFor({ state: "attached" }),
          page.locator("text=Thanks for your order!").waitFor({
            state: "attached",
          }),
          page
            .locator(BUY_BUTTON_SELECTOR)
            .filter({ hasText: /in library/i })
            .waitFor({ state: "attached" }),
        ]);
        game.status = "claimed";
        game.time = datetime();
        console.log("  Claimed successfully!");
      } catch (e) {
        console.log(e);
        console.error(
          "  Failed to claim! To avoid captchas try to get a new IP address.",
        );
        const p = screenshot(
          "failed",
          `${game_id}_${filenamify(datetime())}.png`,
        );
        if (p) await page.screenshot({ path: p, fullPage: true });
        game.status = "failed";
      }
      notify_game.status = game.status ?? "failed";

      const p = screenshot(`${game_id}.png`);
      if (p && !existsSync(p))
        await page.screenshot({ path: p, fullPage: false });
    }
    if (cfg.time) console.timeEnd("claim game");
  }
  if (cfg.time) console.timeEnd("claim all games");
} catch (error: unknown) {
  process.exitCode ||= 1;
  console.error("--- Exception:");
  console.error(error);
  const message = error instanceof Error ? error.message : String(error);
  if (message && process.exitCode != 130)
    notify(`epic-games failed: ${message.split("\n")[0]}`);
} finally {
  await db.write();
  if (
    notify_games.filter((g) => g.status == "claimed" || g.status == "failed")
      .length
  ) {
    notify(`epic-games (${user}):<br>${html_game_list(notify_games)}`);
  }
}
if (cfg.debug)
  writeFileSync(
    path.resolve(cfg.dir.browser, "cookies.json"),
    JSON.stringify(await context.cookies()),
  );
const video = page.video();
if (video) console.log("Recorded video:", await video.path());
await context.close();
