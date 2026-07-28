// YouTube Data API v3 contract — pure functions only.
//
// The browser never talks to Google; the Worker does. Keys only ever appear as
// an argument here and are never logged, echoed, or written into an error.
// See `docs/LIVE-DATA-SPEC.md` §2.

export const YOUTUBE_API_ORIGIN = "https://www.googleapis.com";

/** Documented unit costs. Failed requests are billed too, so we charge first. */
export const YOUTUBE_QUOTA_COST = Object.freeze({
  commentThreadsList: 1,
  searchList: 100,
  videosList: 1,
});

export const YOUTUBE_DAILY_UNIT_BUDGET = 10_000;
/** `search.list` has its own separate daily ceiling of 100 calls. */
export const YOUTUBE_DAILY_SEARCH_CALL_BUDGET = 100;

export const YOUTUBE_MAX_PAGE_SIZE = 100;
export const YOUTUBE_MAX_COLLECTION = 500;

export type CommentOrder = "time" | "relevance";

export type YoutubeComment = {
  id: string;
  author: string;
  authorChannelId: string | null;
  publishedAt: string;
  updatedAt: string | null;
  text: string;
  likeCount: number;
  replyCount: number;
};

export type YoutubeVideo = {
  videoId: string;
  title: string;
  channelTitle: string;
  channelId: string;
  publishedAt: string;
};

export type YoutubeFailureCode =
  | "commentsDisabled"
  | "invalidKey"
  | "notFound"
  | "quotaExceeded"
  | "rejected"
  | "unavailable";

export class YoutubeApiError extends Error {
  readonly code: YoutubeFailureCode;

  constructor(code: YoutubeFailureCode, message: string) {
    super(message);
    this.name = "YoutubeApiError";
    this.code = code;
  }
}

/**
 * Google API keys are 39 characters today, but the shape is not contractually
 * fixed, so this stays a conservative sanity check rather than a hard format.
 */
export function isYoutubeApiKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{30,80}$/u.test(value);
}

export function isVideoId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{11}$/u.test(value);
}

/** Accepts a bare id or any of the public YouTube URL shapes. */
export function extractVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (isVideoId(trimmed)) {
    return trimmed;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./u, "").toLowerCase();
  if (host === "youtu.be") {
    const candidate = url.pathname.slice(1).split("/")[0] ?? "";
    return isVideoId(candidate) ? candidate : null;
  }
  if (host !== "youtube.com" && host !== "m.youtube.com") {
    return null;
  }
  const queryId = url.searchParams.get("v");
  if (isVideoId(queryId)) {
    return queryId;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (
    segments.length >= 2 &&
    (segments[0] === "shorts" || segments[0] === "embed" || segments[0] === "live")
  ) {
    return isVideoId(segments[1]) ? segments[1] : null;
  }
  return null;
}

export function clampPageSize(requested: number): number {
  if (!Number.isSafeInteger(requested) || requested < 1) {
    return 1;
  }
  return Math.min(requested, YOUTUBE_MAX_PAGE_SIZE);
}

function apiUrl(path: string, key: string): URL {
  const url = new URL(path, YOUTUBE_API_ORIGIN);
  url.searchParams.set("key", key);
  return url;
}

/**
 * Connectivity probe used when a key is registered: one unit, and it depends on
 * no particular video existing.
 */
export function buildKeyProbeUrl(key: string): string {
  const url = apiUrl("/youtube/v3/videos", key);
  url.searchParams.set("part", "id");
  url.searchParams.set("chart", "mostPopular");
  url.searchParams.set("regionCode", "JP");
  url.searchParams.set("maxResults", "1");
  return url.href;
}

export function buildVideoLookupUrl(key: string, videoId: string): string {
  const url = apiUrl("/youtube/v3/videos", key);
  url.searchParams.set("part", "snippet");
  url.searchParams.set("id", videoId);
  url.searchParams.set("maxResults", "1");
  return url.href;
}

export function buildSearchUrl(
  key: string,
  query: string,
  maxResults = 8,
): string {
  const url = apiUrl("/youtube/v3/search", key);
  url.searchParams.set("part", "snippet");
  url.searchParams.set("type", "video");
  url.searchParams.set("q", query);
  url.searchParams.set("maxResults", String(clampPageSize(maxResults)));
  return url.href;
}

export function buildCommentThreadsUrl(
  key: string,
  options: {
    videoId: string;
    maxResults: number;
    order: CommentOrder;
    pageToken?: string | null;
  },
): string {
  const url = apiUrl("/youtube/v3/commentThreads", key);
  url.searchParams.set("part", "snippet");
  url.searchParams.set("videoId", options.videoId);
  url.searchParams.set("maxResults", String(clampPageSize(options.maxResults)));
  url.searchParams.set("order", options.order);
  // Without this the body arrives as HTML with entities and markup.
  url.searchParams.set("textFormat", "plainText");
  if (options.pageToken) {
    url.searchParams.set("pageToken", options.pageToken);
  }
  return url.href;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asCount(value: unknown): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && /^\d{1,12}$/u.test(value)) {
    return Number(value);
  }
  return 0;
}

/**
 * Maps a provider failure onto an honest, non-leaking message. The provider
 * body is never forwarded to the browser.
 */
export function mapYoutubeFailure(
  status: number,
  body: unknown,
): YoutubeApiError {
  const error = asRecord(asRecord(body)?.error);
  const errors = Array.isArray(error?.errors) ? error.errors : [];
  const reason = asString(asRecord(errors[0])?.reason) ?? "";

  if (reason === "commentsDisabled") {
    return new YoutubeApiError(
      "commentsDisabled",
      "この動画はコメントが無効になっています。",
    );
  }
  if (reason === "videoNotFound" || status === 404) {
    return new YoutubeApiError("notFound", "動画が見つかりませんでした。");
  }
  if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
    return new YoutubeApiError(
      "quotaExceeded",
      "本日のYouTube API枠を使い切りました（太平洋時間の0時にリセットされます）。",
    );
  }
  if (
    reason === "keyInvalid" ||
    reason === "keyExpired" ||
    reason === "ipRefererBlocked" ||
    status === 400
  ) {
    return new YoutubeApiError(
      "invalidKey",
      "APIキーが拒否されました。キーの制限設定を確認してください。",
    );
  }
  if (status === 401 || status === 403) {
    return new YoutubeApiError(
      "rejected",
      "YouTubeがこのリクエストを拒否しました。",
    );
  }
  return new YoutubeApiError(
    "unavailable",
    "YouTubeに接続できませんでした。時間をおいて、もう一度お試しください。",
  );
}

export function parseVideoList(body: unknown): YoutubeVideo[] {
  const items = asRecord(body)?.items;
  if (!Array.isArray(items)) {
    throw new YoutubeApiError(
      "unavailable",
      "YouTubeの応答を読み取れませんでした。",
    );
  }
  const videos: YoutubeVideo[] = [];
  for (const raw of items) {
    const item = asRecord(raw);
    const snippet = asRecord(item?.snippet);
    const videoId = asString(item?.id) ?? asString(asRecord(item?.id)?.videoId);
    if (!isVideoId(videoId) || !snippet) {
      continue;
    }
    videos.push({
      videoId,
      title: asString(snippet.title) ?? "(タイトルなし)",
      channelTitle: asString(snippet.channelTitle) ?? "(チャンネル不明)",
      channelId: asString(snippet.channelId) ?? "",
      publishedAt: asString(snippet.publishedAt) ?? "",
    });
  }
  return videos;
}

/**
 * v3 exposes no field that marks an official artist channel, so these stay
 * candidates for a human to confirm. Nothing here auto-selects.
 */
export function parseSearchList(body: unknown): YoutubeVideo[] {
  return parseVideoList(body);
}

export function parseCommentThreads(body: unknown): {
  comments: YoutubeComment[];
  nextPageToken: string | null;
} {
  const root = asRecord(body);
  const items = root?.items;
  if (!Array.isArray(items)) {
    throw new YoutubeApiError(
      "unavailable",
      "YouTubeの応答を読み取れませんでした。",
    );
  }
  const comments: YoutubeComment[] = [];
  for (const raw of items) {
    const thread = asRecord(raw);
    const threadSnippet = asRecord(thread?.snippet);
    const top = asRecord(threadSnippet?.topLevelComment);
    const snippet = asRecord(top?.snippet);
    const id = asString(top?.id) ?? asString(thread?.id);
    if (!snippet || !id) {
      continue;
    }
    // `textOriginal` is not returned to third-party readers; `textDisplay`
    // with textFormat=plainText is the readable body.
    const text = asString(snippet.textDisplay) ?? "";
    // `authorChannelId` is an object, not a string.
    const authorChannelId = asString(
      asRecord(snippet.authorChannelId)?.value,
    );
    comments.push({
      id,
      author: asString(snippet.authorDisplayName) ?? "(名前なし)",
      authorChannelId,
      publishedAt: asString(snippet.publishedAt) ?? "",
      updatedAt: asString(snippet.updatedAt),
      text,
      likeCount: asCount(snippet.likeCount),
      replyCount: asCount(threadSnippet?.totalReplyCount),
    });
  }
  return {
    comments,
    nextPageToken: asString(root?.nextPageToken),
  };
}

/** Pages needed — and therefore units charged — for a collection request. */
export function plannedPages(requested: number): number {
  const wanted = Math.min(Math.max(requested, 1), YOUTUBE_MAX_COLLECTION);
  return Math.ceil(wanted / YOUTUBE_MAX_PAGE_SIZE);
}
