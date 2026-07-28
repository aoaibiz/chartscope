import { access, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { URLSearchParams } from "node:url";

import { chromium } from "playwright";

import { QA_YOUTUBE_KEY } from "./qa-fixtures.mjs";

const evidenceDir = resolve("evidence");

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function assertNoOverflow(page, label) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));

  assert(
    dimensions.scrollWidth <= dimensions.clientWidth,
    `${label}: horizontal overflow ${dimensions.scrollWidth}/${dimensions.clientWidth}`,
  );
}

function watchOrigin(page, expectedOrigin, externalRequests) {
  page.on("request", (request) => {
    const url = request.url();
    if (
      !url.startsWith("data:") &&
      !url.startsWith("blob:") &&
      new URL(url).origin !== expectedOrigin
    ) {
      externalRequests.push(url);
    }
  });
}

async function testLoginScreens(browser, baseUrl, evidenceSuffix) {
  const loginUrl = new URL("/login", baseUrl).href;
  const desktopContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const desktop = await desktopContext.newPage();
  const desktopErrors = [];
  desktop.on("console", (message) => {
    if (message.type() === "error") {
      desktopErrors.push(message.text());
    }
  });
  desktop.on("pageerror", (error) => desktopErrors.push(error.message));
  await desktop.goto(loginUrl, { waitUntil: "networkidle" });
  await desktop.getByRole("heading", {
    name: "ChartScopeにログイン",
  }).waitFor();
  const loginAction = desktop.getByRole("link", {
    name: "Discordでログイン",
  });
  assert(
    (await loginAction.getAttribute("href")) === "/auth/discord/start",
    "login: Discord start URL is not same-origin",
  );
  assert(
    (await desktop
      .locator('input[type="password"], input[type="email"]')
      .count()) === 0,
    "login: credential fields must not exist on the door",
  );
  const iconHref = await desktop
    .locator('link[rel="icon"][sizes="32x32"]')
    .getAttribute("href");
  assert(
    iconHref && new URL(iconHref, loginUrl).pathname === "/favicon-32.png",
    "login: ChartScope favicon metadata is missing",
  );
  const iconResponse = await desktopContext.request.get(
    new URL(iconHref, loginUrl).href,
  );
  assert(iconResponse.ok(), "login: ChartScope favicon did not load");
  assert(
    iconResponse.headers()["content-type"]?.startsWith("image/png"),
    "login: ChartScope favicon content type is not PNG",
  );
  await assertNoOverflow(desktop, "desktop login");
  await desktop.screenshot({
    path: resolve(evidenceDir, `chartscope-login-pc-1440${evidenceSuffix}.png`),
  });
  assert(
    desktopErrors.length === 0,
    `desktop login: console errors: ${desktopErrors.join(" | ")}`,
  );
  await desktopContext.close();

  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const mobile = await mobileContext.newPage();
  const mobileErrors = [];
  mobile.on("console", (message) => {
    if (message.type() === "error") {
      mobileErrors.push(message.text());
    }
  });
  mobile.on("pageerror", (error) => mobileErrors.push(error.message));
  await mobile.goto(`${loginUrl}?error=forbidden`, {
    waitUntil: "networkidle",
  });
  await mobile.locator(".login-error").waitFor();
  assert(
    (await mobile.locator(".login-error").textContent())?.includes(
      "利用権限がありません",
    ),
    "mobile login: safe authorization error is missing",
  );
  await assertNoOverflow(mobile, "mobile login");
  await mobile.screenshot({
    path: resolve(
      evidenceDir,
      `chartscope-login-mobile-390${evidenceSuffix}.png`,
    ),
    fullPage: true,
  });
  assert(
    mobileErrors.length === 0,
    `mobile login: console errors: ${mobileErrors.join(" | ")}`,
  );
  await mobileContext.close();
  return { desktop: "1440x1000", mobile: "390x844" };
}

async function testImplicitCallback(browser, baseUrl, scope = "identify") {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  const errors = [];
  let completionBody = null;
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/auth/discord/complete") {
      completionBody = request.postDataJSON();
    }
  });

  const callback = new URL("/auth/discord/callback", baseUrl);
  callback.hash = new URLSearchParams({
    access_token: "browser-test-token",
    expires_in: "604800",
    scope,
    state: "a".repeat(43),
    token_type: "Bearer",
  }).toString();
  await page.goto(callback.href);
  await page.waitForURL(new URL("/", baseUrl).href);
  await page.locator(".mobile-row-action").first().waitFor();
  assert(
    page.url() === new URL("/", baseUrl).href,
    "implicit callback: token fragment remained in browser URL",
  );
  assert(
    JSON.stringify(completionBody) ===
      JSON.stringify({
        accessToken: "browser-test-token",
        scope,
        state: "a".repeat(43),
        tokenType: "Bearer",
      }),
    `implicit callback: completion payload was not exact for scope "${scope}"`,
  );
  assert(
    errors.length === 0,
    `implicit callback: console warnings/errors: ${errors.join(" | ")}`,
  );
  await context.close();
  return { fragment: "removed-before-app", sameOriginCompletion: true, scope };
}

async function testDesktop(browser, baseUrl, evidenceSuffix) {
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1440, height: 1100 },
  });
  const page = await context.newPage();
  const consoleErrors = [];
  const externalRequests = [];

  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  watchOrigin(page, new URL(baseUrl).origin, externalRequests);

  await page.goto(baseUrl, { waitUntil: "networkidle" });
  assert(
    (await page.title()).includes("ChartScope"),
    "desktop: page title is missing",
  );
  await page.locator(".desktop-table-wrap tbody tr").first().waitFor();
  assert(
    (await page.locator(".desktop-table-wrap tbody tr").count()) === 8,
    "desktop: expected the eight ranked songs the API returned",
  );
  await page.getByText("Ao", { exact: true }).waitFor();
  assert(
    (await page.locator(".status-live").first().textContent())?.includes(
      "実データ",
    ),
    "desktop: chart screen does not declare that it shows real data",
  );
  await assertNoOverflow(page, "desktop chart");
  await page.screenshot({
    path: resolve(evidenceDir, `chartscope-pc-1440${evidenceSuffix}.png`),
  });

  await page.keyboard.press("Tab");
  assert(
    (await page.evaluate(() => document.activeElement?.tagName)) !== "BODY",
    "desktop: keyboard focus did not enter the interface",
  );

  await page.getByLabel("ブルーに変更").click();
  assert(
    (await page.locator("html").getAttribute("data-theme")) === "blue",
    "desktop: theme did not change",
  );
  await page.reload({ waitUntil: "networkidle" });
  assert(
    (await page.locator("html").getAttribute("data-theme")) === "blue",
    "desktop: theme did not persist",
  );

  // Not connected yet: the comment screen must say so, and must not invent
  // sample comments to fill the space.
  await page.locator(".desktop-table-wrap .row-action").first().click();
  await page.waitForSelector("#comments-heading");
  await page.getByRole("heading", { name: "YouTubeが未接続です" }).waitFor();
  assert(
    (await page.locator(".comment-card, .comments-table tbody tr").count()) === 0,
    "desktop: an unconnected comment screen showed comment rows",
  );

  // Register a key through the real form.
  await page.getByRole("button", { name: "接続設定へ" }).click();
  await page.waitForSelector("#connection-heading");
  const keyField = page.locator("#youtube-api-key");
  await keyField.waitFor();
  assert(
    (await keyField.getAttribute("type")) === "password",
    "desktop: the API key field is not a password field",
  );
  assert(
    (await keyField.getAttribute("autocomplete")) === "off",
    "desktop: the API key field does not disable autocomplete",
  );
  const credentialRequests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/youtube/credential") {
      credentialRequests.push({
        method: request.method(),
        url: request.url(),
      });
    }
  });
  await keyField.fill(QA_YOUTUBE_KEY);
  await page.getByRole("button", { name: "キーを確認して保存" }).click();
  await page.getByRole("heading", { name: `••••••••9Z01` }).waitFor();
  assert(
    credentialRequests.some(
      (request) => request.method === "POST" && !request.url.includes(QA_YOUTUBE_KEY),
    ),
    "desktop: the API key was not sent by POST, or leaked into the URL",
  );
  assert(
    (await page.locator("#youtube-api-key").count()) === 0,
    "desktop: the key field is still present after a successful save",
  );
  assert(
    !(await page.content()).includes(QA_YOUTUBE_KEY),
    "desktop: the saved key is still readable in the page",
  );
  await page.getByRole("button", { name: "接続を解除" }).waitFor();
  await assertNoOverflow(page, "desktop connection");
  await page.screenshot({
    path: resolve(
      evidenceDir,
      `chartscope-pc-1440-connection${evidenceSuffix}.png`,
    ),
  });

  // Now the wizard, one step per screen.
  await page.getByRole("button", { name: "チャート" }).click();
  await page.waitForSelector("#chart-heading");
  await page.locator(".desktop-table-wrap .row-action").first().click();
  await page.waitForSelector("#comments-heading");
  assert(
    (await page.locator(".stepper-item").count()) === 4,
    "desktop: the comment flow is not a four-step wizard",
  );
  assert(
    (await page.locator(".stepper-item-current").textContent())?.includes(
      "曲を確認",
    ),
    "desktop: the wizard did not start on step one",
  );
  assert(
    (await page.locator("#video-input").count()) === 0,
    "desktop: a later step is visible during step one",
  );

  await page.getByRole("button", { name: "次へ" }).click();
  await page.locator("#video-input").waitFor();
  await page.locator("#video-input").fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await page.getByRole("button", { name: "この動画にする" }).click();
  await page.getByRole("heading", { name: "取得件数" }).waitFor().catch(() => {});
  await page.getByLabel("20件").check();
  await page.getByRole("button", { name: "コメントを取得" }).click();
  await page.waitForSelector("#result-heading");
  await page.waitForFunction(
    () => document.querySelectorAll(".comments-table tbody tr").length === 20,
    undefined,
    { timeout: 5_000 },
  );
  const resultCount = await page.locator(".result-count").textContent();
  assert(
    resultCount?.includes("要求 20件") && resultCount?.includes("取得 20件"),
    `desktop: requested/collected counts are not both shown (${resultCount})`,
  );

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV保存" }).click();
  const download = await downloadPromise;
  const downloadPath = resolve(
    evidenceDir,
    `chartscope-comments${evidenceSuffix}.csv`,
  );
  await download.saveAs(downloadPath);
  const csv = await readFile(downloadPath);
  assert(
    csv.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
    "desktop: CSV is missing a UTF-8 BOM",
  );
  const csvText = csv.toString("utf8");
  const csvRowCount = csvText.split(/\r?\n/u).filter(Boolean).length;
  assert(
    csvRowCount === 21,
    `desktop: CSV row count is not header plus 20 comments (${csvRowCount})`,
  );
  assert(
    csvText.includes("要求件数,取得件数") && !csvText.includes("デモ"),
    "desktop: CSV does not record the honest requested/collected columns",
  );

  await page.route("**/auth/logout", async (route) => {
    await route.fulfill({
      body: JSON.stringify({ error: "temporary" }),
      contentType: "application/json",
      status: 200,
    });
  });
  await page.locator(".account-logout").click();
  const logoutError = page.locator(".logout-error[role='alert']");
  await logoutError.waitFor();
  assert(
    (await logoutError.textContent())?.includes("ログアウトできませんでした"),
    "desktop: failed logout did not show an error",
  );
  assert(
    new URL(page.url()).pathname !== "/login",
    "desktop: failed logout falsely navigated to login",
  );
  await page.unroute("**/auth/logout");
  assert(
    externalRequests.length === 0,
    `desktop: unexpected external requests: ${externalRequests.join(", ")}`,
  );
  assert(
    consoleErrors.length === 0,
    `desktop: console errors: ${consoleErrors.join(" | ")}`,
  );
  await context.close();
  return {
    consoleErrorCount: consoleErrors.length,
    csvRows: csvRowCount - 1,
    externalRequestCount: externalRequests.length,
  };
}

async function testMobile(browser, baseUrl, evidenceSuffix) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  const consoleErrors = [];
  const externalRequests = [];

  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  watchOrigin(page, new URL(baseUrl).origin, externalRequests);

  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.locator(".mobile-row-action").first().waitFor();
  await assertNoOverflow(page, "mobile chart");
  assert(
    (await page.locator(".mobile-row-action").count()) === 8,
    "mobile: expected eight song cards",
  );
  const navPosition = await page
    .locator(".main-nav")
    .evaluate((element) => getComputedStyle(element).position);
  assert(navPosition === "fixed", "mobile: bottom navigation is not fixed");
  await page.screenshot({
    path: resolve(
      evidenceDir,
      `chartscope-mobile-390-chart${evidenceSuffix}.png`,
    ),
  });

  // The QA harness keeps credential state for the whole run, so this works
  // whether or not the desktop pass already registered a key.
  await page.getByRole("button", { name: "接続設定" }).click();
  await page.waitForSelector("#connection-heading");
  if ((await page.locator("#youtube-api-key").count()) > 0) {
    await page.locator("#youtube-api-key").fill(QA_YOUTUBE_KEY);
    await page.getByRole("button", { name: "キーを確認して保存" }).click();
  }
  await page.getByRole("button", { name: "接続を解除" }).waitFor();
  await assertNoOverflow(page, "mobile connection");

  await page.getByRole("button", { name: "チャート" }).click();
  await page.locator(".mobile-row-action").first().click();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.locator("#video-input").fill("dQw4w9WgXcQ");
  await page.getByRole("button", { name: "この動画にする" }).click();
  await page.getByLabel("20件").check();
  await page.getByRole("button", { name: "コメントを取得" }).click();
  await page.waitForSelector("#result-heading");
  assert(
    (await page.locator(".comment-card").count()) === 20,
    "mobile: expected 20 comment cards",
  );
  await assertNoOverflow(page, "mobile comments");
  await page.locator("#result-heading").evaluate((element) => {
    element.scrollIntoView({ block: "start" });
    window.scrollBy(0, -88);
  });
  await page.waitForTimeout(80);
  await page.screenshot({
    path: resolve(
      evidenceDir,
      `chartscope-mobile-390-comments${evidenceSuffix}.png`,
    ),
  });
  assert(
    consoleErrors.length === 0,
    `mobile: console errors: ${consoleErrors.join(" | ")}`,
  );
  assert(
    externalRequests.length === 0,
    `mobile: unexpected external requests: ${externalRequests.join(", ")}`,
  );
  await context.close();
  return {
    consoleErrorCount: consoleErrors.length,
    externalRequestCount: externalRequests.length,
  };
}

export async function runBrowserChecks({ baseUrl, evidenceSuffix }) {
  try {
    await access(chromium.executablePath());
  } catch {
    throw new Error(
      "Playwright-managed Chromium is missing. Run: npx playwright install chromium",
    );
  }

  await mkdir(evidenceDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });

  try {
    const login = await testLoginScreens(browser, baseUrl, evidenceSuffix);
    const implicitCallback = await testImplicitCallback(browser, baseUrl);
    // The member surface asks for `identify guilds`, so Discord returns both
    // scopes in the fragment. This is the case that used to fail for every
    // real member while every server-side test stayed green.
    const memberImplicitCallback = await testImplicitCallback(
      browser,
      baseUrl,
      "identify guilds",
    );
    const desktop = await testDesktop(browser, baseUrl, evidenceSuffix);
    const mobile = await testMobile(browser, baseUrl, evidenceSuffix);
    return {
      ok: true,
      login,
      implicitCallback,
      memberImplicitCallback,
      desktop: "1440x1100",
      mobile: "390x844",
      csvRows: desktop.csvRows,
      externalRequests:
        desktop.externalRequestCount + mobile.externalRequestCount,
      consoleErrors: desktop.consoleErrorCount + mobile.consoleErrorCount,
    };
  } finally {
    await browser.close();
  }
}

/**
 * Runs against a real Worker that has NO Discord configuration, proving the
 * gate is fail-closed rather than fail-open.
 */
export async function runUnauthenticatedRuntimeChecks({
  baseUrl,
  evidenceSuffix,
}) {
  try {
    await access(chromium.executablePath());
  } catch {
    throw new Error(
      "Playwright-managed Chromium is missing. Run: npx playwright install chromium",
    );
  }

  await mkdir(evidenceDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    const response = await page.goto(baseUrl, { waitUntil: "networkidle" });
    assert(response?.ok(), "runtime auth gate: login page did not load");
    assert(
      new URL(page.url()).pathname === "/login",
      "runtime auth gate: unauthenticated root did not redirect to /login",
    );
    await page.getByRole("link", { name: "Discordでログイン" }).waitFor();
    await assertNoOverflow(page, "runtime login");
    await page.screenshot({
      path: resolve(
        evidenceDir,
        `chartscope-login-pc-1440${evidenceSuffix}.png`,
      ),
    });

    const protectedResponse = await context.request.get(
      new URL("/comments", baseUrl).href,
      { maxRedirects: 0 },
    );
    assert(
      protectedResponse.status() === 302 &&
        protectedResponse.headers().location === "/login",
      "runtime auth gate: protected path did not fail closed",
    );
    const me = await context.request.get(new URL("/auth/me", baseUrl).href);
    assert(
      me.status() === 503,
      "runtime auth gate: missing configuration did not return unavailable",
    );
    const start = await context.request.get(
      new URL("/auth/discord/start", baseUrl).href,
      { maxRedirects: 0 },
    );
    assert(
      start.status() === 302 &&
        start.headers().location === "/login?error=unavailable",
      "runtime auth gate: missing provider configuration did not fail closed",
    );

    // The API must never be reachable without a session, and must answer with
    // JSON rather than an HTML redirect.
    for (const path of [
      "/api/chart/weeks?kind=hot100&month=2026-07",
      "/api/youtube/credential",
    ]) {
      const api = await context.request.get(new URL(path, baseUrl).href, {
        maxRedirects: 0,
      });
      assert(
        api.status() === 401 || api.status() === 503,
        `runtime auth gate: ${path} was not denied (${api.status()})`,
      );
      assert(
        (api.headers()["content-type"] ?? "").includes("application/json"),
        `runtime auth gate: ${path} did not answer with JSON`,
      );
    }
    const apiPost = await context.request.post(
      new URL("/api/youtube/credential", baseUrl).href,
      {
        data: { apiKey: QA_YOUTUBE_KEY },
        maxRedirects: 0,
      },
    );
    assert(
      apiPost.status() === 401 || apiPost.status() === 503,
      `runtime auth gate: anonymous credential POST was not denied (${apiPost.status()})`,
    );

    await context.close();
    return {
      ok: true,
      root: "redirected-to-login",
      protectedPath: "redirected-to-login",
      api: "json-denied",
      provider: "fail-closed-unavailable",
    };
  } finally {
    await browser.close();
  }
}
