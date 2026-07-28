// Server-side Billboard access: politeness budget, cache, fetch, parse.
//
// The browser never reaches Billboard (the page CSP also says `connect-src
// 'self'`). Fetched HTML is parsed here and only typed values leave.

import type { ChartScopeAuthEnv } from "./auth";
import { UpstreamError } from "./errors";
import {
  consumeFetchBudget,
  readChartCache,
  writeChartCache,
} from "./store";
import {
  billboardUserAgent,
  buildChartDaysUrl,
  buildChartDetailUrl,
  ChartParseError,
  chartDateToUtcMs,
  parseChartDays,
  parseChartDetail,
  type ChartDetail,
  type ChartKind,
  type ChartWeekRef,
} from "@/lib/billboard";

const WEEK_LIST_TTL_SECONDS = 6 * 60 * 60;
const UNSETTLED_DETAIL_TTL_SECONDS = 6 * 60 * 60;
const MINIMUM_REQUEST_GAP_MS = 1_000;
const REQUESTS_PER_MINUTE = 20;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_HTML_BYTES = 2_000_000;

export type BillboardDependencies = {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
};

// Isolate-local floor. D1 carries the per-minute budget across isolates; this
// keeps back-to-back calls inside one isolate at most one per second.
let lastRequestAt = 0;

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function politeFetch(
  env: ChartScopeAuthEnv,
  url: string,
  dependencies: BillboardDependencies,
): Promise<string> {
  const now = dependencies.now ?? Date.now;
  const sleep = dependencies.sleep ?? defaultSleep;
  const fetcher = dependencies.fetch ?? fetch;

  const budget = await consumeFetchBudget(
    env.DB,
    "billboard-japan.com",
    now(),
    REQUESTS_PER_MINUTE,
  );
  if (!budget.allowed) {
    throw new UpstreamError(
      429,
      `Billboardへの問い合わせが多すぎます。${budget.retryAfterSeconds}秒ほど待ってから、もう一度お試しください。`,
    );
  }

  const waitFor = lastRequestAt + MINIMUM_REQUEST_GAP_MS - now();
  if (waitFor > 0) {
    await sleep(Math.min(waitFor, MINIMUM_REQUEST_GAP_MS));
  }
  lastRequestAt = now();

  let response: Response;
  try {
    response = await fetcher(url, {
      headers: {
        accept: "text/html,application/xhtml+xml",
        "accept-language": "ja",
        "user-agent": billboardUserAgent(env.CHARTSCOPE_CONTACT),
      },
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new UpstreamError(
      502,
      "Billboardに接続できませんでした。時間をおいて、もう一度お試しください。",
    );
  }

  // A 404 means Billboard has no such page. It is never retried.
  if (response.status === 404) {
    throw new UpstreamError(
      404,
      "その週のチャートは公開されていません。",
    );
  }
  if (!response.ok) {
    throw new UpstreamError(
      502,
      `Billboardが応答しませんでした（${response.status}）。`,
    );
  }

  const html = await response.text();
  if (html.length > MAX_HTML_BYTES) {
    throw new UpstreamError(
      502,
      "Billboardの応答が想定より大きすぎます。",
    );
  }
  return html;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A cache row is untrusted input like any other: it may be stale, truncated,
 * or written by an older version of this code. Both readers validate the shape
 * before use and fall through to a refetch instead of rendering rubbish.
 */
function parseCachedWeeks(payload: string): ChartWeekRef[] | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return null;
    }
    const valid = parsed.every(
      (week) =>
        isRecord(week) &&
        typeof week.chartDate === "string" &&
        typeof week.chartDateIso === "string" &&
        typeof week.publishedLabel === "string" &&
        (week.publishedDateIso === null ||
          typeof week.publishedDateIso === "string"),
    );
    return valid ? (parsed as ChartWeekRef[]) : null;
  } catch {
    return null;
  }
}

function parseCachedDetail(payload: string): ChartDetail | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (
      !isRecord(parsed) ||
      !Array.isArray(parsed.entries) ||
      parsed.entries.length === 0 ||
      (parsed.publishedDateIso !== null &&
        typeof parsed.publishedDateIso !== "string")
    ) {
      return null;
    }
    const valid = parsed.entries.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.rank === "number" &&
        Number.isSafeInteger(entry.rank) &&
        typeof entry.title === "string" &&
        entry.title.length > 0 &&
        typeof entry.artist === "string" &&
        entry.artist.length > 0,
    );
    return valid ? (parsed as ChartDetail) : null;
  } catch {
    return null;
  }
}

export async function loadChartWeeks(
  env: ChartScopeAuthEnv,
  kind: ChartKind,
  month: string,
  dependencies: BillboardDependencies = {},
): Promise<{ cached: boolean; fetchedAt: number; weeks: ChartWeekRef[] }> {
  const now = dependencies.now ?? Date.now;
  const nowSeconds = Math.floor(now() / 1_000);
  const cacheKey = `weeks:${kind}:${month}`;

  const cached = await readChartCache(env.DB, cacheKey, nowSeconds);
  const cachedWeeks = cached ? parseCachedWeeks(cached.payload) : null;
  if (cached && cachedWeeks) {
    return { cached: true, fetchedAt: cached.fetchedAt, weeks: cachedWeeks };
  }

  const html = await politeFetch(
    env,
    buildChartDaysUrl(kind, month),
    dependencies,
  );
  let weeks: ChartWeekRef[];
  try {
    weeks = parseChartDays(html);
  } catch (error) {
    throw new UpstreamError(
      502,
      error instanceof ChartParseError
        ? error.message
        : "チャートの週一覧を読み取れませんでした。",
    );
  }

  await writeChartCache(
    env.DB,
    cacheKey,
    JSON.stringify(weeks),
    nowSeconds,
    nowSeconds + WEEK_LIST_TTL_SECONDS,
  );
  return { cached: false, fetchedAt: nowSeconds, weeks };
}

export async function loadChartDetail(
  env: ChartScopeAuthEnv,
  kind: ChartKind,
  chartDate: string,
  dependencies: BillboardDependencies = {},
): Promise<{ cached: boolean; detail: ChartDetail; fetchedAt: number }> {
  const now = dependencies.now ?? Date.now;
  const nowMs = now();
  const nowSeconds = Math.floor(nowMs / 1_000);
  const cacheKey = `detail:${kind}:${chartDate}`;

  const cached = await readChartCache(env.DB, cacheKey, nowSeconds);
  const cachedDetail = cached ? parseCachedDetail(cached.payload) : null;
  if (cached && cachedDetail) {
    return {
      cached: true,
      detail: cachedDetail,
      fetchedAt: cached.fetchedAt,
    };
  }

  const html = await politeFetch(
    env,
    buildChartDetailUrl(kind, chartDate),
    dependencies,
  );
  let detail: ChartDetail;
  try {
    detail = parseChartDetail(html);
  } catch (error) {
    throw new UpstreamError(
      502,
      error instanceof ChartParseError
        ? error.message
        : "チャートを読み取れませんでした。",
    );
  }

  // A week whose chart date has passed is a settled historical fact, so it is
  // cached permanently. The current week keeps a short expiry.
  const settled = chartDateToUtcMs(chartDate) + 86_400_000 < nowMs;
  await writeChartCache(
    env.DB,
    cacheKey,
    JSON.stringify(detail),
    nowSeconds,
    settled ? null : nowSeconds + UNSETTLED_DETAIL_TTL_SECONDS,
  );
  return { cached: false, detail, fetchedAt: nowSeconds };
}

/** Test seam: forget the isolate-local rate floor. */
export function resetBillboardPacing(): void {
  lastRequestAt = 0;
}
