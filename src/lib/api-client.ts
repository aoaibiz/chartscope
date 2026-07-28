// Browser-side client for the ChartScope API.
//
// Only same-origin `/api/*` calls happen here. The browser never contacts
// Billboard or YouTube — the page CSP (`connect-src 'self'`) enforces that even
// if this file were wrong.

import type { ChartEntry, ChartWeekRef } from "./billboard";
import type { CommentOrder, YoutubeComment, YoutubeVideo } from "./youtube";

export type QuotaView = {
  ptDate: string;
  remainingSearchCalls: number;
  remainingUnits: number;
  searchCalls: number;
  unitsUsed: number;
};

export type CredentialStatus = {
  connected: boolean;
  createdAt: number | null;
  encryptionAvailable: boolean;
  last4: string | null;
  quota: QuotaView;
  storageAvailable: boolean;
  verifiedAt: number | null;
};

export type ChartWeeksResponse = {
  cached: boolean;
  fetchedAt: number;
  kind: string;
  month: string;
  weeks: ChartWeekRef[];
};

export type ChartDetailResponse = {
  cached: boolean;
  chartDate: string;
  entries: ChartEntry[];
  fetchedAt: number;
  kind: string;
  month: string;
  publishedDateIso: string | null;
  sourceUrl: string;
};

export type CommentCollection = {
  collected: number;
  comments: YoutubeComment[];
  incompleteReason: string | null;
  pagesFetched: number;
  quota: QuotaView;
  requested: number;
  videoId: string;
};

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  csrfToken?: string,
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  if (init.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  if (csrfToken) {
    headers.set("x-csrf-token", csrfToken);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      credentials: "same-origin",
      headers,
    });
  } catch {
    throw new ApiError(
      0,
      "network",
      "通信できませんでした。接続を確認して、もう一度お試しください。",
    );
  }

  if (response.status === 401) {
    // The session ended. Send the person back to the door rather than showing
    // an empty screen that looks like "no data".
    window.location.replace("/login");
    throw new ApiError(401, "unauthenticated", "ログインが必要です。");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const detail =
      typeof body === "object" && body !== null
        ? (body as { code?: unknown; error?: unknown })
        : {};
    throw new ApiError(
      response.status,
      typeof detail.code === "string" ? detail.code : "error",
      typeof detail.error === "string"
        ? detail.error
        : "処理できませんでした。",
    );
  }
  return body as T;
}

export function fetchChartWeeks(month: string): Promise<ChartWeeksResponse> {
  return request<ChartWeeksResponse>(
    `/api/chart/weeks?kind=hot100&month=${encodeURIComponent(month)}`,
  );
}

export function fetchChartDetail(
  month: string,
  chartDate: string,
): Promise<ChartDetailResponse> {
  return request<ChartDetailResponse>(
    `/api/chart/detail?kind=hot100&month=${encodeURIComponent(month)}` +
      `&date=${encodeURIComponent(chartDate)}`,
  );
}

export function fetchCredentialStatus(): Promise<CredentialStatus> {
  return request<CredentialStatus>("/api/youtube/credential");
}

export function saveApiKey(
  apiKey: string,
  csrfToken: string,
): Promise<CredentialStatus> {
  return request<CredentialStatus>(
    "/api/youtube/credential",
    { body: JSON.stringify({ apiKey }), method: "POST" },
    csrfToken,
  );
}

export function deleteApiKey(csrfToken: string): Promise<CredentialStatus> {
  return request<CredentialStatus>(
    "/api/youtube/credential",
    { method: "DELETE" },
    csrfToken,
  );
}

export function lookupVideo(
  input: string,
  csrfToken: string,
): Promise<{ quota: QuotaView; video: YoutubeVideo }> {
  return request(
    "/api/youtube/video",
    { body: JSON.stringify({ input }), method: "POST" },
    csrfToken,
  );
}

export function searchVideos(
  query: string,
  csrfToken: string,
): Promise<{ candidates: YoutubeVideo[]; quota: QuotaView }> {
  return request(
    "/api/youtube/search",
    { body: JSON.stringify({ query }), method: "POST" },
    csrfToken,
  );
}

export function collectComments(
  options: { order: CommentOrder; requested: number; videoId: string },
  csrfToken: string,
): Promise<CommentCollection> {
  return request<CommentCollection>(
    "/api/youtube/comments",
    { body: JSON.stringify(options), method: "POST" },
    csrfToken,
  );
}
