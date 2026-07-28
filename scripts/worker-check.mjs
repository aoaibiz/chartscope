// Real-runtime gate.
//
// Boots the actual Worker bundle in workerd (through wrangler):
//
//   1. with NO Discord configuration    -> everything must fail closed
//   2. as the MEMBER surface            -> the surface that actually ships:
//                                          guild-gated login, own cookie realm,
//                                          paused-by-default, live API
//   3. as the retained id-list surface  -> NOT deployed. The Worker still
//                                          supports an exact-id gate, and this
//                                          run keeps that path honest so a
//                                          second surface can be restored by
//                                          adding one wrangler env.
//
// Every upstream (Discord, Billboard, YouTube) is served by an in-process
// outbound service, so this gate makes zero real external requests.

import { createServer } from "node:net";
import { fileURLToPath, URLSearchParams } from "node:url";

import { chromium } from "playwright";

import { runUnauthenticatedRuntimeChecks } from "./browser-suite.mjs";
import { buildNextStaticExport } from "./build-pipeline.mjs";
import { QA_YOUTUBE_KEY, qaSigningValue, qaVaultKey } from "./qa-fixtures.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const configPath = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url));
const ownerClientId = "100000000000000004";
// A placeholder Discord application id; replace it with your own. A client
// id is public (it appears in every authorize URL); the implicit grant
// means this project has no client secret at all.
const memberClientId = "100000000000000010";
const ownerUserId = "100000000000000001";
const memberUserId = "100000000000000002";
const strangerUserId = "100000000000000003";
const guildId = "100000000000000011";

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function cookiePair(setCookie) {
  return setCookie.split(";", 1)[0] ?? "";
}

function allSetCookies(response) {
  if (typeof response.headers.getSetCookie === "function") {
    return response.headers.getSetCookie();
  }
  const combined = response.headers.get("set-cookie");
  return combined ? [combined] : [];
}

function namedCookie(response, name) {
  return cookiePair(
    allSetCookies(response).find((value) => value.startsWith(`${name}=`)) ?? "",
  );
}

async function reserveLocalPort() {
  const server = createServer();
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not reserve a local runtime-test port.");
  }
  await new Promise((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
  return address.port;
}

function sanitizeEnvironment() {
  const safe = {
    CI: "1",
    CLOUDFLARE_INCLUDE_PROCESS_ENV: "false",
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
    NODE_ENV: "development",
    NO_COLOR: "1",
    WRANGLER_LOG_SANITIZE: "true",
    WRANGLER_SEND_ERROR_REPORTS: "false",
    WRANGLER_SEND_METRICS: "false",
  };
  for (const name of ["LANG", "LC_ALL", "LC_CTYPE", "PATH"]) {
    if (typeof process.env[name] === "string") {
      safe[name] = process.env[name];
    }
  }
  for (const name of Object.keys(process.env)) {
    delete process.env[name];
  }
  Object.assign(process.env, safe);
}

sanitizeEnvironment();

const [wrangler, undici] = await Promise.all([
  import("wrangler"),
  import("undici"),
]);
const { Agent, Response: UndiciResponse, fetch: undiciFetch } = undici;
const {
  unstable_convertConfigBindingsToStartWorkerBindings: convertBindings,
  unstable_startWorker: startWorker,
} = wrangler;

const upstream = {
  billboardCalls: 0,
  discordCalls: 0,
  youtubeCalls: 0,
  lastYoutubeUrl: "",
};

const chartDaysFixture =
  '<select name="data[day]" id="day">\n' +
  '<option value="20260720">15日</option>\n' +
  '<option value="20260727">22日</option>\n' +
  "</select>";

// Invented values in real Billboard markup. docs/LIVE-DATA-SPEC.md 1.1 rules
// out redistributing their pages, so no fixture in this repo carries their
// data — only the element and class names the parser depends on.
const chartDetailFixture = [
  '<p class="date">[ 2026/07/22 公開]</p>',
  '<tr class="rank1"><td headers="rank" class="rank_td"><span>1</span>',
  '<span class="new"></span></td><td headers="name">',
  '<p class="musuc_title">ネオンの窓辺</p>',
  '<p class="artist_name"><a href="/x">テスト・オーケストラ</a></p>',
  '<span class="last">前回：-</span></td>',
  '<td headers="times" class="times_td">1</td></tr>',
  '<tr class="rank2"><td headers="rank" class="rank_td"><span>2</span>',
  '<span class="up"></span></td><td headers="name">',
  '<p class="musuc_title">アンダーカレント</p>',
  '<p class="artist_name">Sample Green Apple</p>',
  '<span class="last">前回：4</span></td>',
  '<td headers="times" class="times_td">6</td></tr>',
].join("");

/** Serves every upstream this Worker is allowed to reach — and nothing else. */
function makeOutboundService(surface) {
  return async (request) => {
    const url = new URL(request.url);

    if (url.origin === "https://discord.com") {
      upstream.discordCalls += 1;
      const bearer = request.headers.get("authorization") ?? "";
      const stranger = bearer.includes("stranger");
      if (url.pathname === "/api/v10/oauth2/@me") {
        return UndiciResponse.json({
          application: {
            id: surface === "member" ? memberClientId : ownerClientId,
          },
          expires: "2099-01-01T00:00:00.000000+00:00",
          scopes: surface === "member" ? ["identify", "guilds"] : ["identify"],
          user: {
            avatar: null,
            global_name: stranger ? "Stranger" : "Ao",
            id: stranger
              ? strangerUserId
              : surface === "member"
                ? memberUserId
                : ownerUserId,
            username: stranger ? "stranger" : "owner",
          },
        });
      }
      if (url.pathname === "/api/v10/users/@me/guilds") {
        return UndiciResponse.json(
          stranger ? [] : [{ id: guildId, name: "Your Discord Server" }],
        );
      }
      throw new Error(`Unexpected Discord request: ${url.pathname}`);
    }

    if (url.origin === "https://www.billboard-japan.com") {
      upstream.billboardCalls += 1;
      const body = url.pathname.includes("get_chartdays")
        ? chartDaysFixture
        : chartDetailFixture;
      return new UndiciResponse(body, {
        headers: { "content-type": "text/html; charset=utf-8" },
        status: 200,
      });
    }

    if (url.origin === "https://www.googleapis.com") {
      upstream.youtubeCalls += 1;
      // Record the request WITHOUT its key, so no credential-shaped value can
      // ever reach a log, a console, or a CI transcript.
      const redacted = new URL(request.url);
      redacted.searchParams.set("key", "REDACTED");
      upstream.lastYoutubeUrl = redacted.href;
      if (url.pathname === "/youtube/v3/videos") {
        return UndiciResponse.json({
          items: [
            {
              id: "dQw4w9WgXcQ",
              snippet: {
                title: "ネオンの窓辺 (Official)",
                channelTitle: "テスト・オーケストラ Official",
                channelId: "UCqa",
                publishedAt: "2026-07-01T00:00:00Z",
              },
            },
          ],
        });
      }
      if (url.pathname === "/youtube/v3/commentThreads") {
        return UndiciResponse.json({
          items: [
            {
              snippet: {
                totalReplyCount: 1,
                topLevelComment: {
                  id: "comment-1",
                  snippet: {
                    authorDisplayName: "視聴者A",
                    authorChannelId: { value: "UC1" },
                    publishedAt: "2026-07-22T00:00:00Z",
                    textDisplay: "いい曲",
                    likeCount: 5,
                  },
                },
              },
            },
          ],
        });
      }
      throw new Error(`Unexpected YouTube request: ${url.pathname}`);
    }

    throw new Error(`Worker reached a non-allowlisted origin: ${url.origin}`);
  };
}

function baseDev(port) {
  return {
    experimental: {
      disableDevRegistry: true,
      enableContainers: false,
      forceLocal: true,
    },
    inspector: false,
    local: true,
    logLevel: "none",
    persist: false,
    server: { hostname: "127.0.0.1", port },
    watch: false,
  };
}

function secureDev(port, surface) {
  const base = baseDev(port);
  return {
    ...base,
    origin: { secure: true },
    outboundService: makeOutboundService(surface),
    server: { ...base.server, secure: true },
  };
}

async function login(fetcher, origin, token) {
  const start = await fetcher(`${origin}/auth/discord/start`, {
    headers: { "cf-connecting-ip": "203.0.113.19" },
    redirect: "manual",
  });
  assert(start.status === 302, "login start did not redirect");
  const authorization = new URL(start.headers.get("location") ?? "");
  const oauthCookie = cookiePair(start.headers.get("set-cookie") ?? "");
  await start.arrayBuffer();

  const complete = await fetcher(`${origin}/auth/discord/complete`, {
    body: JSON.stringify({
      accessToken: token,
      scope: authorization.searchParams.get("scope") ?? "identify",
      state: authorization.searchParams.get("state") ?? "",
      tokenType: "Bearer",
    }),
    headers: {
      "cf-connecting-ip": "203.0.113.19",
      "content-type": "application/json",
      cookie: oauthCookie,
      origin,
    },
    method: "POST",
    redirect: "manual",
  });
  return { authorization, complete };
}

/**
 * The check that would have caught the 2026-07-28 member-login bug.
 *
 * A real Chromium performs the whole login against the real Worker: it follows
 * /auth/discord/start, receives the signed transaction cookie, gets the
 * fragment back the way Discord would deliver it, runs the SHIPPED client-side
 * parser in `src/lib/discordImplicit.ts`, posts the completion, and must land
 * on the application with a session.
 *
 * The Discord navigation itself is intercepted in the browser, so no request
 * ever leaves this machine; the Worker's own provider call still goes through
 * the in-process outbound service.
 *
 * Every other check in this file posts the completion JSON straight to the
 * Worker, which is exactly why they all stayed green while every real member
 * was bounced to /login?error=failed.
 */
async function runRealBrowserLogin(origin, expectedScope) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });

    // Hard egress guard. Anything that is not this local Worker is aborted, so
    // this gate physically cannot reach discord.com, Billboard, or Google.
    const blocked = [];
    await context.route("**/*", async (route) => {
      const requestOrigin = new URL(route.request().url()).origin;
      if (requestOrigin !== origin) {
        blocked.push(route.request().url());
        await route.abort();
        return;
      }
      await route.continue();
    });

    const page = await context.newPage();
    const consoleLines = [];
    page.on("console", (message) =>
      consoleLines.push(`${message.type()}: ${message.text()}`),
    );
    page.on("pageerror", (error) =>
      consoleLines.push(`pageerror: ${error.message}`),
    );

    // Step 1: start the login through the real Worker. This shares the browser
    // context's cookie jar, so the signed transaction cookie lands in the same
    // place a real navigation would put it. The 302 to Discord is read, not
    // followed — the browser never contacts Discord.
    const start = await context.request.get(`${origin}/auth/discord/start`, {
      maxRedirects: 0,
    });
    assert(
      start.status() === 302,
      `real browser login: /auth/discord/start returned ${start.status()}`,
    );
    const authorize = new URL(start.headers().location ?? "");
    assert(
      authorize.origin === "https://discord.com",
      "real browser login: login did not start at Discord",
    );
    const authorizeScope = authorize.searchParams.get("scope") ?? "";
    assert(
      authorizeScope === expectedScope,
      `real browser login: Worker asked Discord for "${authorizeScope}", expected "${expectedScope}"`,
    );

    // Step 2: hand the browser exactly what Discord would put in the fragment.
    // From here everything is the shipped code: the client parser in
    // src/lib/discordImplicit.ts, the completion POST, and the real Worker.
    const fragment = new URLSearchParams({
      access_token: "browser-login-access-token",
      expires_in: "604800",
      scope: authorizeScope,
      state: authorize.searchParams.get("state") ?? "",
      token_type: "Bearer",
    }).toString();
    await page.goto(`${origin}/auth/discord/callback#${fragment}`);

    try {
      await page.waitForURL(`${origin}/`, { timeout: 20_000 });
    } catch (error) {
      throw new Error(
        `real browser login never reached the application.\n` +
          `  final url: ${page.url()}\n` +
          `  scope: "${authorizeScope}"\n` +
          `  console: ${consoleLines.join(" | ")}`,
        { cause: error },
      );
    }
    assert(
      !page.url().includes("error="),
      `real browser login: landed on ${page.url()} instead of the application`,
    );
    await page.locator("#chart-heading").waitFor({ timeout: 20_000 });

    const cookies = await context.cookies();
    const session = cookies.find(
      (cookie) => cookie.name === "__Host-chartscope_member_session",
    );
    assert(
      session !== undefined,
      "real browser login: no member session cookie was set in the browser",
    );
    assert(
      session.httpOnly && session.secure && session.path === "/",
      "real browser login: the session cookie lost its protections",
    );
    assert(
      blocked.length === 0,
      `real browser login: the browser tried to leave this machine: ${blocked.join(", ")}`,
    );

    await context.close();
    return {
      authorizeScope,
      externalRequestsBlocked: blocked.length,
      sessionCookie: session.name,
    };
  } finally {
    await browser.close();
  }
}

async function runSurfaceChecks(fetcher, origin, surface) {
  const sessionCookieName =
    surface === "member"
      ? "__Host-chartscope_member_session"
      : "__Host-chartscope_session";

  const anonymous = await fetcher(`${origin}/`, { redirect: "manual" });
  assert(
    anonymous.status === 302 &&
      anonymous.headers.get("location") === `${origin}/login`,
    `${surface}: anonymous root was not gated`,
  );
  await anonymous.arrayBuffer();

  const anonymousApi = await fetcher(
    `${origin}/api/chart/weeks?kind=hot100&month=2026-07`,
  );
  assert(
    anonymousApi.status === 401,
    `${surface}: anonymous API call was not denied (${anonymousApi.status})`,
  );
  await anonymousApi.arrayBuffer();

  const { authorization, complete } = await login(
    fetcher,
    origin,
    "runtime-test-access-token",
  );
  assert(
    authorization.searchParams.get("scope") ===
      (surface === "member" ? "identify guilds" : "identify"),
    `${surface}: requested the wrong Discord scope`,
  );
  const session = namedCookie(complete, sessionCookieName);
  assert(
    complete.status === 302 && session.startsWith(`${sessionCookieName}=`),
    `${surface}: login did not mint a ${sessionCookieName} cookie`,
  );
  await complete.arrayBuffer();

  const identity = await fetcher(`${origin}/auth/me`, {
    headers: { cookie: session },
  });
  const identityBody = await identity.json();
  assert(
    identity.status === 200 &&
      identityBody.authenticated === true &&
      identityBody.surface === surface,
    `${surface}: /auth/me did not report this surface`,
  );
  const csrf = identityBody.csrfToken;

  const weeks = await fetcher(
    `${origin}/api/chart/weeks?kind=hot100&month=2026-07`,
    { headers: { cookie: session } },
  );
  const weeksBody = await weeks.json();
  assert(
    weeks.status === 200 && weeksBody.weeks?.length === 2,
    `${surface}: chart weeks did not come back from the Worker`,
  );
  assert(
    weeksBody.weeks[1].chartDate === "20260727" &&
      weeksBody.weeks[1].publishedDateIso === "2026-07-22",
    `${surface}: the option value was not treated as the chart date`,
  );

  const detail = await fetcher(
    `${origin}/api/chart/detail?kind=hot100&month=2026-07&date=20260727`,
    { headers: { cookie: session } },
  );
  const detailBody = await detail.json();
  assert(
    detail.status === 200 &&
      detailBody.entries?.[0]?.title === "ネオンの窓辺" &&
      detailBody.entries?.[1]?.artist === "Sample Green Apple",
    `${surface}: chart detail was not parsed into typed values`,
  );

  const unlisted = await fetcher(
    `${origin}/api/chart/detail?kind=hot100&month=2026-07&date=20260706`,
    { headers: { cookie: session } },
  );
  assert(
    unlisted.status === 400,
    `${surface}: a date Billboard never offered was not refused (${unlisted.status})`,
  );
  await unlisted.arrayBuffer();

  // Credential flow: CSRF required, key stored encrypted, never echoed back.
  const noCsrf = await fetcher(`${origin}/api/youtube/credential`, {
    body: JSON.stringify({ apiKey: QA_YOUTUBE_KEY }),
    headers: { "content-type": "application/json", cookie: session, origin },
    method: "POST",
  });
  assert(
    noCsrf.status === 403,
    `${surface}: a credential POST without CSRF was accepted`,
  );
  await noCsrf.arrayBuffer();

  const saved = await fetcher(`${origin}/api/youtube/credential`, {
    body: JSON.stringify({ apiKey: QA_YOUTUBE_KEY }),
    headers: {
      "content-type": "application/json",
      cookie: session,
      origin,
      "x-csrf-token": csrf,
    },
    method: "POST",
  });
  const savedBody = await saved.json();
  assert(
    saved.status === 200 && savedBody.connected === true,
    `${surface}: the API key was not stored (${saved.status} ${JSON.stringify(savedBody)})`,
  );
  assert(
    savedBody.last4 === QA_YOUTUBE_KEY.slice(-4) &&
      !JSON.stringify(savedBody).includes(QA_YOUTUBE_KEY),
    `${surface}: the stored key was echoed back to the client`,
  );
  assert(
    upstream.lastYoutubeUrl.includes("chart=mostPopular"),
    `${surface}: the key was stored without a one-unit probe`,
  );

  const collected = await fetcher(`${origin}/api/youtube/comments`, {
    body: JSON.stringify({
      order: "time",
      requested: 20,
      videoId: "dQw4w9WgXcQ",
    }),
    headers: {
      "content-type": "application/json",
      cookie: session,
      origin,
      "x-csrf-token": csrf,
    },
    method: "POST",
  });
  const collectedBody = await collected.json();
  assert(
    collected.status === 200 &&
      collectedBody.requested === 20 &&
      collectedBody.collected === 1,
    `${surface}: requested/collected were not both reported`,
  );
  assert(
    collectedBody.incompleteReason !== null,
    `${surface}: a short result was not explained`,
  );
  assert(
    upstream.lastYoutubeUrl.includes("textFormat=plainText"),
    `${surface}: comments were requested without textFormat=plainText`,
  );

  const removed = await fetcher(`${origin}/api/youtube/credential`, {
    headers: { cookie: session, origin, "x-csrf-token": csrf },
    method: "DELETE",
  });
  const removedBody = await removed.json();
  assert(
    removed.status === 200 && removedBody.connected === false,
    `${surface}: the key could not be removed`,
  );

  const afterRemoval = await fetcher(`${origin}/api/youtube/comments`, {
    body: JSON.stringify({
      order: "time",
      requested: 20,
      videoId: "dQw4w9WgXcQ",
    }),
    headers: {
      "content-type": "application/json",
      cookie: session,
      origin,
      "x-csrf-token": csrf,
    },
    method: "POST",
  });
  assert(
    afterRemoval.status === 409,
    `${surface}: collection continued after the key was removed`,
  );
  await afterRemoval.arrayBuffer();

  return { sessionCookieName };
}

await buildNextStaticExport(projectRoot);

const port = await reserveLocalPort();
const localTlsAgent = new Agent({ connect: { rejectUnauthorized: false } });
const configuredOrigin = `https://127.0.0.1:${port}`;
const secureFetch = (input, init = {}) =>
  undiciFetch(input, { ...init, dispatcher: localTlsAgent });

const report = { unconfigured: null, member: null, retainedIdListSurface: null };
let worker;

try {
  // 1. No Discord configuration at all.
  worker = await startWorker({
    config: configPath,
    envFiles: ["/dev/null"],
    dev: baseDev(port),
  });
  await worker.ready;
  const plainUrl = await worker.url;
  assert(
    plainUrl.hostname === "127.0.0.1" && Number(plainUrl.port) === port,
    "QA Worker escaped its fixed loopback endpoint.",
  );
  report.unconfigured = await runUnauthenticatedRuntimeChecks({
    baseUrl: plainUrl.href,
    evidenceSuffix: "-runtime",
  });
  await worker.dispose();
  worker = undefined;

  // 2. The retained exact-id-list surface. Not deployed; kept honest so the
  //    code path is ready if a second surface is ever asked for again.
  worker = await startWorker({
    bindings: convertBindings({
      vars: {
        CHARTSCOPE_ALLOWED_DISCORD_USER_IDS: ownerUserId,
        CHARTSCOPE_CREDENTIAL_KEY: qaVaultKey(5),
        CHARTSCOPE_DISCORD_CLIENT_ID: ownerClientId,
        CHARTSCOPE_PUBLIC_ORIGIN: configuredOrigin,
        CHARTSCOPE_SESSION_SECRET: qaSigningValue("owner"),
        CHARTSCOPE_SURFACE: "owner",
      },
    }),
    config: configPath,
    envFiles: ["/dev/null"],
    dev: secureDev(port, "owner"),
  });
  await worker.ready;
  const ownerResult = await runSurfaceChecks(
    secureFetch,
    configuredOrigin,
    "owner",
  );
  report.retainedIdListSurface = {
    cookie: ownerResult.sessionCookieName,
    deployed: false,
    ok: true,
  };
  await worker.dispose();
  worker = undefined;

  // 3. The member surface — the one that ships. Guild-gated, its own cookie
  //    realm, paused by default.
  const memberVars = {
    CHARTSCOPE_CREDENTIAL_KEY: qaVaultKey(9),
    CHARTSCOPE_DISCORD_CLIENT_ID: memberClientId,
    CHARTSCOPE_MEMBER_ACCESS_MODE: "closed",
    CHARTSCOPE_PUBLIC_ORIGIN: configuredOrigin,
    CHARTSCOPE_REQUIRED_GUILD_ID: guildId,
    CHARTSCOPE_SESSION_SECRET: qaSigningValue("member"),
    CHARTSCOPE_SURFACE: "member",
  };
  worker = await startWorker({
    bindings: convertBindings({ vars: memberVars }),
    config: configPath,
    envFiles: ["/dev/null"],
    dev: secureDev(port, "member"),
  });
  await worker.ready;
  const paused = await secureFetch(`${configuredOrigin}/auth/discord/start`, {
    headers: { "cf-connecting-ip": "203.0.113.19" },
    redirect: "manual",
  });
  assert(
    paused.status === 302 &&
      paused.headers.get("location") ===
        `${configuredOrigin}/login?error=closed`,
    "member: the paused-by-default gate did not refuse login",
  );
  await paused.arrayBuffer();
  await worker.dispose();
  worker = undefined;

  worker = await startWorker({
    bindings: convertBindings({
      vars: { ...memberVars, CHARTSCOPE_MEMBER_ACCESS_MODE: "open" },
    }),
    config: configPath,
    envFiles: ["/dev/null"],
    dev: secureDev(port, "member"),
  });
  await worker.ready;
  const memberResult = await runSurfaceChecks(
    secureFetch,
    configuredOrigin,
    "member",
  );
  assert(
    memberResult.sessionCookieName !== "__Host-chartscope_session",
    "member: the member surface reused the owner cookie name",
  );

  // The real thing: a browser, the shipped client bundle, the real Worker.
  const browserLogin = await runRealBrowserLogin(
    configuredOrigin,
    "identify guilds",
  );

  const stranger = await login(
    secureFetch,
    configuredOrigin,
    "runtime-stranger-access-token",
  );
  assert(
    stranger.complete.status === 302 &&
      stranger.complete.headers.get("location") ===
        `${configuredOrigin}/login?error=forbidden`,
    "member: a non-guild account was not rejected",
  );
  assert(
    namedCookie(stranger.complete, "__Host-chartscope_member_session") === "",
    "member: a rejected login still received a session",
  );
  await stranger.complete.arrayBuffer();
  report.member = {
    cookie: memberResult.sessionCookieName,
    deployed: false,
    ok: true,
    pausedByDefault: true,
    realBrowserLogin: browserLogin,
  };
} finally {
  await worker?.dispose();
  await localTlsAgent.close();
}

process.stdout.write(`${JSON.stringify({ ok: true, upstream, ...report })}\n`);
