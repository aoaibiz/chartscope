import { createServer } from "node:http";
import { extname, relative, resolve, sep } from "node:path";

import { readSafeTree } from "./safe-tree.mjs";

const contentTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

function sendText(response, statusCode, text) {
  response.writeHead(statusCode, {
    "Cache-Control": "no-store",
    "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(text);
}

function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

function toAssetKey(rootDirectory, assetPath) {
  return relative(rootDirectory, assetPath).split(sep).join("/");
}

async function loadAssetSnapshot(outputDirectory) {
  const { files } = await readSafeTree(outputDirectory);
  const assets = new Map();
  for (const file of files) {
    assets.set(file.path, {
      body: file.content,
      contentType:
        contentTypes.get(extname(file.path)) ?? "application/octet-stream",
    });
  }
  const indexAsset = assets.get("index.html");
  if (!indexAsset || indexAsset.body.byteLength === 0) {
    throw new Error("Static server requires a non-empty regular index.html.");
  }
  return assets;
}

function getSafeAssetKey(requestUrl, outputDirectory) {
  const pathname = decodeURIComponent(
    new URL(requestUrl ?? "/", "http://127.0.0.1").pathname,
  );
  const relativePath =
    pathname === "/"
      ? "index.html"
      : pathname.endsWith("/")
        ? `${pathname.slice(1)}index.html`
        : pathname.slice(1);
  const assetPath = resolve(outputDirectory, relativePath);
  const rootPrefix = `${outputDirectory}${sep}`;

  return assetPath.startsWith(rootPrefix)
    ? toAssetKey(outputDirectory, assetPath)
    : null;
}

// Deterministic fixtures for the local browser gate. This server exists only
// for QA: it lets the real interface run its real code paths without any
// outbound request to Billboard or YouTube. It is never deployed.
const qaWeeks = [
  {
    chartDate: "20260720",
    chartDateIso: "2026-07-20",
    publishedLabel: "15日",
    publishedDateIso: "2026-07-15",
  },
  {
    chartDate: "20260727",
    chartDateIso: "2026-07-27",
    publishedLabel: "22日",
    publishedDateIso: "2026-07-22",
  },
];

// Invented songs. The QA harness must never carry Billboard's actual data
// (docs/LIVE-DATA-SPEC.md 1.1), and a screenshot taken from this harness must
// never be mistaken for a real chart.
const qaEntries = [
  ["ネオンの窓辺", "テスト・オーケストラ", "new", null, 1],
  ["アンダーカレント", "Sample Green Apple", "up", 4, 6],
  ["Paper Planes", "The Placeholder Four", "down", 1, 3],
  ["ひかりのあと", "かりそめ楽団", "same", 4, 9],
  ["Slow Parade", "Fixture★Boys", "new", null, 1],
  ["真夜中のロビー", "架空 太郎, 仮名 花子", "up", 9, 2],
  ["サイレント・ハイウェイ", "Demo Signal", "down", 5, 11],
  ["朝焼けディスコ", "QAバンド", "same", 8, 5],
].map(([title, artist, movement, previousRank, weeksOnChart], index) => ({
  rank: index + 1,
  title,
  artist,
  movement,
  previousRank,
  weeksOnChart,
}));

const qaComments = Array.from({ length: 20 }, (_, index) => ({
  id: `qa-comment-${index + 1}`,
  author: `視聴者${String(index + 1).padStart(3, "0")}`,
  authorChannelId: `UCqa${index}`,
  publishedAt: new Date(
    Date.UTC(2026, 6, 22, 3, 0, 0) - index * 60_000,
  ).toISOString(),
  updatedAt: null,
  text: `テスト用のコメント${index + 1}`,
  likeCount: index,
  replyCount: 0,
}));

const qaQuota = {
  ptDate: "2026-07-27",
  remainingSearchCalls: 99,
  remainingUnits: 9_899,
  searchCalls: 1,
  unitsUsed: 101,
};

let qaCredentialConnected = false;

function qaCredentialStatus() {
  return {
    connected: qaCredentialConnected,
    createdAt: qaCredentialConnected ? 1_785_000_000 : null,
    encryptionAvailable: true,
    last4: qaCredentialConnected ? "9Z01" : null,
    quota: qaQuota,
    storageAvailable: true,
    verifiedAt: qaCredentialConnected ? 1_785_000_000 : null,
  };
}

function readJsonBody(request) {
  return new Promise((resolve) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(body));
      } catch {
        resolve(null);
      }
    });
    request.on("error", () => resolve(null));
  });
}

function handleApiHarness(request, response, pathname) {
  if (!pathname.startsWith("/api/")) {
    return false;
  }
  if (
    request.method !== "GET" &&
    request.headers["x-csrf-token"] !== "static-qa-csrf"
  ) {
    sendJson(response, 403, { code: "forbidden", error: "forbidden" });
    return true;
  }

  if (pathname === "/api/chart/weeks") {
    sendJson(response, 200, {
      cached: true,
      fetchedAt: 1_785_000_000,
      kind: "hot100",
      month: "2026-07",
      weeks: qaWeeks,
    });
    return true;
  }
  if (pathname === "/api/chart/detail") {
    sendJson(response, 200, {
      cached: true,
      chartDate: "20260727",
      entries: qaEntries,
      fetchedAt: 1_785_000_000,
      kind: "hot100",
      month: "2026-07",
      publishedDateIso: "2026-07-22",
      sourceUrl:
        "https://www.billboard-japan.com/charts/detail?a=hot100&year=2026&month=07&day=27",
    });
    return true;
  }
  if (pathname === "/api/youtube/credential") {
    if (request.method === "GET") {
      sendJson(response, 200, qaCredentialStatus());
      return true;
    }
    if (request.method === "POST") {
      void readJsonBody(request).then((body) => {
        if (typeof body?.apiKey !== "string" || body.apiKey.length < 30) {
          sendJson(response, 400, {
            code: "credential_invalid_shape",
            error: "APIキーの形式が正しくありません。",
          });
          return;
        }
        qaCredentialConnected = true;
        sendJson(response, 200, qaCredentialStatus());
      });
      return true;
    }
    if (request.method === "DELETE") {
      qaCredentialConnected = false;
      sendJson(response, 200, qaCredentialStatus());
      return true;
    }
  }
  if (pathname === "/api/youtube/video" && request.method === "POST") {
    void readJsonBody(request).then(() => {
      sendJson(response, 200, {
        quota: qaQuota,
        video: {
          videoId: "dQw4w9WgXcQ",
          title: "ネオンの窓辺 (Official Music Video)",
          channelTitle: "テスト・オーケストラ Official",
          channelId: "UCqaChannel",
          publishedAt: "2026-07-01T00:00:00Z",
        },
      });
    });
    return true;
  }
  if (pathname === "/api/youtube/comments" && request.method === "POST") {
    void readJsonBody(request).then((body) => {
      const requested =
        typeof body?.requested === "number" ? body.requested : 20;
      const comments = qaComments.slice(0, Math.min(requested, qaComments.length));
      sendJson(response, 200, {
        collected: comments.length,
        comments,
        incompleteReason:
          comments.length < requested
            ? "この動画のコメントは、これで全部です。"
            : null,
        pagesFetched: 1,
        quota: qaQuota,
        requested,
        videoId: "dQw4w9WgXcQ",
      });
    });
    return true;
  }

  sendJson(response, 404, { code: "not_found", error: "not found" });
  return true;
}

function resetApiHarness() {
  qaCredentialConnected = false;
}

function handleAuthHarness(request, response) {
  const pathname = new URL(
    request.url ?? "/",
    "http://127.0.0.1",
  ).pathname;
  if (handleApiHarness(request, response, pathname)) {
    return true;
  }
  if (pathname === "/auth/me" && request.method === "GET") {
    sendJson(response, 200, {
      authenticated: true,
      csrfToken: "static-qa-csrf",
      user: {
        avatar: null,
        discordId: "100000000000000001",
        displayName: "Ao",
      },
    });
    return true;
  }
  if (pathname === "/auth/logout" && request.method === "POST") {
    if (request.headers["x-csrf-token"] !== "static-qa-csrf") {
      sendJson(response, 403, { error: "forbidden" });
      return true;
    }
    response.writeHead(204, {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end();
    return true;
  }
  if (
    pathname === "/auth/discord/complete" &&
    request.method === "POST"
  ) {
    if (
      request.headers["content-type"] !== "application/json"
    ) {
      sendText(response, 415, "Unsupported media type");
      return true;
    }
    let body = "";
    let tooLarge = false;
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
      if (Buffer.byteLength(body) > 6144) {
        tooLarge = true;
      }
    });
    request.on("end", () => {
      if (tooLarge) {
        sendText(response, 413, "Payload too large");
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        sendText(response, 400, "Bad request");
        return;
      }
      // Accepts either surface's scope, exactly as the Worker does. Pinning
      // this to "identify" is what hid the 2026-07-28 member-login bug.
      const acceptedScopes = new Set([
        "identify",
        "identify guilds",
        "guilds identify",
      ]);
      if (
        parsed?.accessToken !== "browser-test-token" ||
        !acceptedScopes.has(parsed?.scope) ||
        parsed?.state !== "a".repeat(43) ||
        parsed?.tokenType !== "Bearer"
      ) {
        sendText(response, 400, "Bad request");
        return;
      }
      response.writeHead(302, {
        "Cache-Control": "no-store",
        Location: "/",
        "X-Content-Type-Options": "nosniff",
      });
      response.end();
    });
    request.on("error", () => {
      if (!response.headersSent) {
        sendText(response, 400, "Bad request");
      }
    });
    return true;
  }
  return false;
}

function handleRequest(
  request,
  response,
  outputDirectory,
  assets,
  authHarness,
) {
  if (authHarness && handleAuthHarness(request, response)) {
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    sendText(response, 405, "Method not allowed");
    return;
  }

  let assetKey;
  try {
    assetKey = getSafeAssetKey(request.url, outputDirectory);
  } catch {
    sendText(response, 400, "Bad request");
    return;
  }

  if (!assetKey) {
    sendText(response, 403, "Forbidden");
    return;
  }

  const asset =
    assets.get(assetKey) ??
    (extname(assetKey) === ""
      ? assets.get(`${assetKey}.html`)
      : undefined);
  if (!asset) {
    sendText(response, 404, "Not found");
    return;
  }

  response.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Type": asset.contentType,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  });
  response.end(request.method === "HEAD" ? undefined : asset.body);
}

export async function startStaticServer(options = {}) {
  if (
    typeof options.outputDirectory !== "string" ||
    options.outputDirectory.length === 0
  ) {
    throw new TypeError("Static server outputDirectory is required.");
  }
  const outputDirectory = resolve(options.outputDirectory);
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  const authHarness = options.authHarness === true;
  const assets = await loadAssetSnapshot(outputDirectory);
  if (authHarness) {
    resetApiHarness();
  }

  const server = createServer((request, response) => {
    handleRequest(
      request,
      response,
      outputDirectory,
      assets,
      authHarness,
    );
  });

  await new Promise((resolveListening, rejectListening) => {
    server.once("error", rejectListening);
    server.listen(port, host, () => {
      server.off("error", rejectListening);
      resolveListening();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Static server did not expose a TCP address.");
  }

  return {
    origin: `http://${host}:${address.port}`,
    close: () =>
      new Promise((resolveClose) => {
        server.close(() => resolveClose());
      }),
  };
}
