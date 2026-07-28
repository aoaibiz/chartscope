// The application API. Every route here runs behind the session gate in
// `auth.ts` (no `/api/*` path is in PUBLIC_PATHS), and every state-changing
// route additionally requires an exact Origin plus the session CSRF token.
//
// Request bodies are capped and validated by exact-key schemas: an unknown key
// is a rejection, not something to ignore.

import {
  csrfAccepted,
  json,
  parseConfig,
  readSession,
  type ChartScopeAuthEnv,
  type ChartScopeSession,
} from "./auth";
import { loadChartDetail, loadChartWeeks } from "./billboard-service";
import { UpstreamError } from "./errors";
import {
  collectComments,
  credentialStatus,
  lookupVideo,
  removeCredential,
  saveCredential,
  searchVideos,
} from "./youtube-service";
import {
  isChartDate,
  isChartKind,
  isChartMonth,
  buildChartDetailUrl,
  type ChartKind,
} from "@/lib/billboard";
import {
  extractVideoId,
  YOUTUBE_MAX_COLLECTION,
  type CommentOrder,
} from "@/lib/youtube";

const MAX_BODY_BYTES = 4096;

type RouteDependencies = {
  fetch?: typeof fetch;
  now?: () => number;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return (
    actual.length === sorted.length &&
    actual.every((key, index) => key === sorted[index])
  );
}

async function readJsonBody(
  request: Request,
): Promise<
  { kind: "ok"; value: unknown } | { kind: "invalid" } | { kind: "too-large" }
> {
  const mediaType = (request.headers.get("content-type") ?? "")
    .split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (mediaType !== "application/json") {
    return { kind: "invalid" };
  }
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    if (!/^\d+$/u.test(declared)) {
      return { kind: "invalid" };
    }
    if (Number(declared) > MAX_BODY_BYTES) {
      return { kind: "too-large" };
    }
  }
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return { kind: "invalid" };
  }
  if (raw.length > MAX_BODY_BYTES) {
    return { kind: "too-large" };
  }
  try {
    return { kind: "ok", value: JSON.parse(raw) as unknown };
  } catch {
    return { kind: "invalid" };
  }
}

function failure(error: unknown): Response {
  if (error instanceof UpstreamError) {
    return json({ code: error.code, error: error.message }, error.status);
  }
  return json(
    {
      code: "internal_error",
      error: "処理できませんでした。時間をおいて、もう一度お試しください。",
    },
    500,
  );
}

function chartKindFrom(url: URL): ChartKind {
  const raw = url.searchParams.get("kind") ?? "hot100";
  if (!isChartKind(raw)) {
    throw new UpstreamError(
      400,
      "対応していないチャートです。",
      "bad_request",
    );
  }
  return raw;
}

async function handleChartWeeks(
  request: Request,
  env: ChartScopeAuthEnv,
  dependencies: RouteDependencies,
): Promise<Response> {
  const url = new URL(request.url);
  const kind = chartKindFrom(url);
  const month = url.searchParams.get("month") ?? "";
  if (!isChartMonth(month)) {
    throw new UpstreamError(
      400,
      "対象の月を正しく指定してください。",
      "bad_request",
    );
  }
  const result = await loadChartWeeks(env, kind, month, dependencies);
  return json(
    {
      cached: result.cached,
      fetchedAt: result.fetchedAt,
      kind,
      month,
      weeks: result.weeks,
    },
    200,
  );
}

async function handleChartDetail(
  request: Request,
  env: ChartScopeAuthEnv,
  dependencies: RouteDependencies,
): Promise<Response> {
  const url = new URL(request.url);
  const kind = chartKindFrom(url);
  const month = url.searchParams.get("month") ?? "";
  const date = url.searchParams.get("date") ?? "";
  if (!isChartMonth(month) || !isChartDate(date)) {
    throw new UpstreamError(
      400,
      "対象の週を正しく指定してください。",
      "bad_request",
    );
  }

  // Fail closed: only a date Billboard itself offered for this month may be
  // requested. Unknown dates answer 404 upstream and must never be probed.
  const weeks = await loadChartWeeks(env, kind, month, dependencies);
  if (!weeks.weeks.some((week) => week.chartDate === date)) {
    throw new UpstreamError(
      400,
      "その週はこの月の一覧にありません。",
      "bad_request",
    );
  }

  const result = await loadChartDetail(env, kind, date, dependencies);
  return json(
    {
      cached: result.cached,
      chartDate: date,
      entries: result.detail.entries,
      fetchedAt: result.fetchedAt,
      kind,
      month,
      publishedDateIso: result.detail.publishedDateIso,
      sourceUrl: buildChartDetailUrl(kind, date),
    },
    200,
  );
}

async function handleCredentialGet(
  env: ChartScopeAuthEnv,
  session: ChartScopeSession,
  dependencies: RouteDependencies,
): Promise<Response> {
  return json(
    { ...(await credentialStatus(env, session.discordId, dependencies)) },
    200,
  );
}

async function handleCredentialPost(
  request: Request,
  env: ChartScopeAuthEnv,
  session: ChartScopeSession,
  dependencies: RouteDependencies,
): Promise<Response> {
  const body = await readJsonBody(request);
  if (body.kind === "too-large") {
    throw new UpstreamError(413, "送信内容が大きすぎます。", "bad_request");
  }
  if (
    body.kind !== "ok" ||
    !isPlainObject(body.value) ||
    !hasExactKeys(body.value, ["apiKey"]) ||
    typeof body.value.apiKey !== "string"
  ) {
    throw new UpstreamError(400, "入力内容が正しくありません。", "bad_request");
  }
  const status = await saveCredential(
    env,
    session.discordId,
    body.value.apiKey.trim(),
    dependencies,
  );
  return json({ ...status }, 200);
}

async function handleVideoLookup(
  request: Request,
  env: ChartScopeAuthEnv,
  session: ChartScopeSession,
  dependencies: RouteDependencies,
): Promise<Response> {
  const body = await readJsonBody(request);
  if (body.kind === "too-large") {
    throw new UpstreamError(413, "送信内容が大きすぎます。", "bad_request");
  }
  if (
    body.kind !== "ok" ||
    !isPlainObject(body.value) ||
    !hasExactKeys(body.value, ["input"]) ||
    typeof body.value.input !== "string" ||
    body.value.input.length > 300
  ) {
    throw new UpstreamError(400, "入力内容が正しくありません。", "bad_request");
  }
  const videoId = extractVideoId(body.value.input);
  if (!videoId) {
    throw new UpstreamError(
      400,
      "YouTubeの動画URL、または動画IDを貼り付けてください。",
      "bad_request",
    );
  }
  return json(
    { ...(await lookupVideo(env, session.discordId, videoId, dependencies)) },
    200,
  );
}

async function handleVideoSearch(
  request: Request,
  env: ChartScopeAuthEnv,
  session: ChartScopeSession,
  dependencies: RouteDependencies,
): Promise<Response> {
  const body = await readJsonBody(request);
  if (body.kind === "too-large") {
    throw new UpstreamError(413, "送信内容が大きすぎます。", "bad_request");
  }
  if (
    body.kind !== "ok" ||
    !isPlainObject(body.value) ||
    !hasExactKeys(body.value, ["query"]) ||
    typeof body.value.query !== "string" ||
    body.value.query.trim().length === 0 ||
    body.value.query.length > 200
  ) {
    throw new UpstreamError(400, "検索する言葉を入力してください。", "bad_request");
  }
  return json(
    {
      ...(await searchVideos(
        env,
        session.discordId,
        body.value.query.trim(),
        dependencies,
      )),
    },
    200,
  );
}

async function handleComments(
  request: Request,
  env: ChartScopeAuthEnv,
  session: ChartScopeSession,
  dependencies: RouteDependencies,
): Promise<Response> {
  const body = await readJsonBody(request);
  if (body.kind === "too-large") {
    throw new UpstreamError(413, "送信内容が大きすぎます。", "bad_request");
  }
  if (
    body.kind !== "ok" ||
    !isPlainObject(body.value) ||
    !hasExactKeys(body.value, ["order", "requested", "videoId"]) ||
    typeof body.value.videoId !== "string" ||
    typeof body.value.requested !== "number" ||
    !Number.isSafeInteger(body.value.requested) ||
    body.value.requested < 1 ||
    body.value.requested > YOUTUBE_MAX_COLLECTION ||
    (body.value.order !== "time" && body.value.order !== "relevance")
  ) {
    throw new UpstreamError(400, "入力内容が正しくありません。", "bad_request");
  }
  const videoId = extractVideoId(body.value.videoId);
  if (!videoId) {
    throw new UpstreamError(400, "動画IDが正しくありません。", "bad_request");
  }
  return json(
    {
      ...(await collectComments(
        env,
        session.discordId,
        {
          order: body.value.order as CommentOrder,
          requested: body.value.requested,
          videoId,
        },
        dependencies,
      )),
      videoId,
    },
    200,
  );
}

/**
 * Returns null for a path this module does not own, so the caller can fall
 * through to the static assets.
 */
export async function handleApiRequest(
  request: Request,
  env: ChartScopeAuthEnv,
  dependencies: RouteDependencies = {},
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/")) {
    return null;
  }

  const config = parseConfig(env);
  const session = config
    ? await readSession(request, env, (dependencies.now ?? Date.now)())
    : null;
  // Defence in depth: the gate already refused an anonymous caller.
  if (!config || !session) {
    return json({ code: "unauthenticated", error: "unauthenticated" }, 401);
  }

  const mutating = request.method !== "GET" && request.method !== "HEAD";
  if (mutating && !(await csrfAccepted(request, config, session))) {
    return json({ code: "forbidden", error: "forbidden" }, 403);
  }

  try {
    if (url.pathname === "/api/chart/weeks") {
      return request.method === "GET"
        ? await handleChartWeeks(request, env, dependencies)
        : json({ code: "method_not_allowed", error: "GET only" }, 405);
    }
    if (url.pathname === "/api/chart/detail") {
      return request.method === "GET"
        ? await handleChartDetail(request, env, dependencies)
        : json({ code: "method_not_allowed", error: "GET only" }, 405);
    }
    if (url.pathname === "/api/youtube/credential") {
      if (request.method === "GET") {
        return await handleCredentialGet(env, session, dependencies);
      }
      if (request.method === "POST") {
        return await handleCredentialPost(request, env, session, dependencies);
      }
      if (request.method === "DELETE") {
        return json(
          {
            ...(await removeCredential(env, session.discordId, dependencies)),
          },
          200,
        );
      }
      return json(
        { code: "method_not_allowed", error: "GET, POST or DELETE" },
        405,
      );
    }
    if (url.pathname === "/api/youtube/video") {
      return request.method === "POST"
        ? await handleVideoLookup(request, env, session, dependencies)
        : json({ code: "method_not_allowed", error: "POST only" }, 405);
    }
    if (url.pathname === "/api/youtube/search") {
      return request.method === "POST"
        ? await handleVideoSearch(request, env, session, dependencies)
        : json({ code: "method_not_allowed", error: "POST only" }, 405);
    }
    if (url.pathname === "/api/youtube/comments") {
      return request.method === "POST"
        ? await handleComments(request, env, session, dependencies)
        : json({ code: "method_not_allowed", error: "POST only" }, 405);
    }
  } catch (error) {
    return failure(error);
  }

  return json({ code: "not_found", error: "not found" }, 404);
}
