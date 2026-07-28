// Server-side YouTube access: the credential vault, the quota ledger, and the
// three calls the product makes.
//
// The key belongs to the person who registered it. It is decrypted for the
// duration of one request, used, and dropped. It is never returned to the
// browser, never logged, and never placed in an error message.

import type { ChartScopeAuthEnv } from "./auth";
import { UpstreamError } from "./errors";
import {
  deleteCredential,
  readCredential,
  readQuota,
  writeCredential,
  writeQuota,
} from "./store";
import {
  chargeQuota,
  currentQuotaState,
  pacificDate,
  quotaDecision,
  remainingSearchCalls,
  remainingUnits,
  type QuotaState,
} from "@/lib/quota";
import {
  buildCommentThreadsUrl,
  buildKeyProbeUrl,
  buildSearchUrl,
  buildVideoLookupUrl,
  isYoutubeApiKey,
  mapYoutubeFailure,
  parseCommentThreads,
  parseSearchList,
  parseVideoList,
  plannedPages,
  YOUTUBE_MAX_COLLECTION,
  YOUTUBE_MAX_PAGE_SIZE,
  YOUTUBE_QUOTA_COST,
  YoutubeApiError,
  type CommentOrder,
  type YoutubeComment,
  type YoutubeVideo,
} from "@/lib/youtube";
import {
  decryptSecret,
  encryptSecret,
  fingerprintSecret,
  isEncryptionAvailable,
  maskSecret,
} from "@/lib/secret-box";

const PROVIDER = "youtube";
const REQUEST_TIMEOUT_MS = 15_000;

export type YoutubeDependencies = {
  fetch?: typeof fetch;
  now?: () => number;
};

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

function quotaView(state: QuotaState): QuotaView {
  return {
    ptDate: state.ptDate,
    remainingSearchCalls: remainingSearchCalls(state),
    remainingUnits: remainingUnits(state),
    searchCalls: state.searchCalls,
    unitsUsed: state.unitsUsed,
  };
}

async function loadQuota(
  env: ChartScopeAuthEnv,
  ownerId: string,
  nowMs: number,
): Promise<QuotaState> {
  const ptDate = pacificDate(nowMs);
  const stored = await readQuota(env.DB, ownerId, PROVIDER, ptDate);
  return currentQuotaState(stored, nowMs);
}

/**
 * Units are charged before the request goes out, because Google bills failed
 * requests too. Refusing locally is always cheaper than discovering the
 * ceiling from a 403.
 */
async function reserveQuota(
  env: ChartScopeAuthEnv,
  ownerId: string,
  nowMs: number,
  units: number,
  searchCalls = 0,
): Promise<QuotaState> {
  const state = await loadQuota(env, ownerId, nowMs);
  const decision = quotaDecision(state, units, searchCalls);
  if (!decision.allowed) {
    throw new UpstreamError(429, decision.message, `quota_${decision.reason}`);
  }
  const charged = chargeQuota(state, units, searchCalls);
  await writeQuota(
    env.DB,
    ownerId,
    PROVIDER,
    charged,
    Math.floor(nowMs / 1_000),
  );
  return charged;
}

async function callYoutube(
  url: string,
  dependencies: YoutubeDependencies,
): Promise<unknown> {
  const fetcher = dependencies.fetch ?? fetch;
  let response: Response;
  try {
    // "manual" (not "follow"): a Google endpoint has no reason to redirect,
    // and a redirect must never carry the key to another host. workerd does
    // not implement redirect: "error", so the 3xx case is checked below.
    response = await fetcher(url, {
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new UpstreamError(
      502,
      "YouTubeに接続できませんでした。時間をおいて、もう一度お試しください。",
      "youtube_unavailable",
    );
  }
  if (response.status >= 300 && response.status < 400) {
    throw new UpstreamError(
      502,
      "YouTubeから予期しない応答が返りました。",
      "youtube_unexpected_redirect",
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const mapped = mapYoutubeFailure(response.status, body);
    throw new UpstreamError(
      mapped.code === "quotaExceeded" ? 429 : 502,
      mapped.message,
      `youtube_${mapped.code}`,
    );
  }
  return body;
}

function asUpstream(error: unknown): UpstreamError {
  if (error instanceof UpstreamError) {
    return error;
  }
  if (error instanceof YoutubeApiError) {
    return new UpstreamError(502, error.message, `youtube_${error.code}`);
  }
  return new UpstreamError(
    502,
    "YouTubeの応答を読み取れませんでした。",
    "youtube_unavailable",
  );
}

async function loadKey(
  env: ChartScopeAuthEnv,
  ownerId: string,
): Promise<string> {
  const stored = await readCredential(env.DB, ownerId, PROVIDER);
  if (!stored) {
    throw new UpstreamError(
      409,
      "YouTubeのAPIキーが未登録です。接続設定から登録してください。",
      "credential_missing",
    );
  }
  try {
    const key = await decryptSecret(env.CHARTSCOPE_CREDENTIAL_KEY, stored.ciphertext);
    if (!isYoutubeApiKey(key)) {
      throw new Error("stored key failed its shape check");
    }
    return key;
  } catch {
    throw new UpstreamError(
      409,
      "保存されたAPIキーを復号できませんでした。お手数ですが、登録し直してください。",
      "credential_unreadable",
    );
  }
}

export async function credentialStatus(
  env: ChartScopeAuthEnv,
  ownerId: string,
  dependencies: YoutubeDependencies = {},
): Promise<CredentialStatus> {
  const nowMs = (dependencies.now ?? Date.now)();
  const stored = await readCredential(env.DB, ownerId, PROVIDER);
  const state = await loadQuota(env, ownerId, nowMs);
  return {
    connected: Boolean(stored),
    createdAt: stored?.createdAt ?? null,
    encryptionAvailable: isEncryptionAvailable(env.CHARTSCOPE_CREDENTIAL_KEY),
    last4: stored?.last4 ?? null,
    quota: quotaView(state),
    storageAvailable: Boolean(env.DB),
    verifiedAt: stored?.verifiedAt ?? null,
  };
}

/**
 * Registration proves the key with exactly one `videos.list` call before it is
 * stored, so an invalid key never lands in the vault. The browser learns only
 * whether the key worked.
 */
export async function saveCredential(
  env: ChartScopeAuthEnv,
  ownerId: string,
  apiKey: string,
  dependencies: YoutubeDependencies = {},
): Promise<CredentialStatus> {
  const nowMs = (dependencies.now ?? Date.now)();
  if (!isYoutubeApiKey(apiKey)) {
    throw new UpstreamError(
      400,
      "APIキーの形式が正しくありません。Google Cloudで発行したキーをそのまま貼り付けてください。",
      "credential_invalid_shape",
    );
  }
  if (!env.DB) {
    throw new UpstreamError(
      503,
      "保存先のデータベースが接続されていないため、いまは登録できません。",
      "storage_unavailable",
    );
  }
  if (!isEncryptionAvailable(env.CHARTSCOPE_CREDENTIAL_KEY)) {
    // Fail closed. A key is never written without encryption.
    throw new UpstreamError(
      503,
      "暗号化キーが設定されていないため、APIキーを保存できません。管理者にご連絡ください。",
      "encryption_unavailable",
    );
  }

  await reserveQuota(env, ownerId, nowMs, YOUTUBE_QUOTA_COST.videosList);
  try {
    await callYoutube(buildKeyProbeUrl(apiKey), dependencies);
  } catch (error) {
    throw asUpstream(error);
  }

  const nowSeconds = Math.floor(nowMs / 1_000);
  const existing = await readCredential(env.DB, ownerId, PROVIDER);
  const saved = await writeCredential(env.DB, ownerId, PROVIDER, {
    ciphertext: await encryptSecret(env.CHARTSCOPE_CREDENTIAL_KEY, apiKey),
    createdAt: existing?.createdAt ?? nowSeconds,
    fingerprint: await fingerprintSecret(apiKey),
    last4: maskSecret(apiKey),
    verifiedAt: nowSeconds,
  });
  if (!saved) {
    throw new UpstreamError(
      503,
      "APIキーを保存できませんでした。時間をおいて、もう一度お試しください。",
      "storage_unavailable",
    );
  }
  return credentialStatus(env, ownerId, dependencies);
}

export async function removeCredential(
  env: ChartScopeAuthEnv,
  ownerId: string,
  dependencies: YoutubeDependencies = {},
): Promise<CredentialStatus> {
  if (!env.DB) {
    throw new UpstreamError(
      503,
      "保存先のデータベースが接続されていないため、いまは解除できません。",
      "storage_unavailable",
    );
  }
  await deleteCredential(env.DB, ownerId, PROVIDER);
  return credentialStatus(env, ownerId, dependencies);
}

export async function lookupVideo(
  env: ChartScopeAuthEnv,
  ownerId: string,
  videoId: string,
  dependencies: YoutubeDependencies = {},
): Promise<{ quota: QuotaView; video: YoutubeVideo }> {
  const nowMs = (dependencies.now ?? Date.now)();
  const key = await loadKey(env, ownerId);
  const state = await reserveQuota(
    env,
    ownerId,
    nowMs,
    YOUTUBE_QUOTA_COST.videosList,
  );
  let videos: YoutubeVideo[];
  try {
    videos = parseVideoList(
      await callYoutube(buildVideoLookupUrl(key, videoId), dependencies),
    );
  } catch (error) {
    throw asUpstream(error);
  }
  const video = videos[0];
  if (!video) {
    throw new UpstreamError(
      404,
      "動画が見つかりませんでした。URLをもう一度ご確認ください。",
      "youtube_notFound",
    );
  }
  return { quota: quotaView(state), video };
}

export async function searchVideos(
  env: ChartScopeAuthEnv,
  ownerId: string,
  query: string,
  dependencies: YoutubeDependencies = {},
): Promise<{ candidates: YoutubeVideo[]; quota: QuotaView }> {
  const nowMs = (dependencies.now ?? Date.now)();
  const key = await loadKey(env, ownerId);
  const state = await reserveQuota(
    env,
    ownerId,
    nowMs,
    YOUTUBE_QUOTA_COST.searchList,
    1,
  );
  try {
    return {
      candidates: parseSearchList(
        await callYoutube(buildSearchUrl(key, query, 8), dependencies),
      ),
      quota: quotaView(state),
    };
  } catch (error) {
    throw asUpstream(error);
  }
}

export type CollectionResult = {
  comments: YoutubeComment[];
  collected: number;
  incompleteReason: string | null;
  pagesFetched: number;
  quota: QuotaView;
  requested: number;
};

/**
 * Collects up to `requested` comments. The result always reports requested vs
 * collected, and when they differ it says why — "0 comments" and "could not
 * collect" are never merged into one state.
 */
export async function collectComments(
  env: ChartScopeAuthEnv,
  ownerId: string,
  options: { order: CommentOrder; requested: number; videoId: string },
  dependencies: YoutubeDependencies = {},
): Promise<CollectionResult> {
  const nowMs = (dependencies.now ?? Date.now)();
  const requested = Math.min(
    Math.max(Math.trunc(options.requested), 1),
    YOUTUBE_MAX_COLLECTION,
  );
  const key = await loadKey(env, ownerId);
  const pages = plannedPages(requested);
  await reserveQuota(
    env,
    ownerId,
    nowMs,
    pages * YOUTUBE_QUOTA_COST.commentThreadsList,
  );

  const comments: YoutubeComment[] = [];
  let pageToken: string | null = null;
  let pagesFetched = 0;
  let incompleteReason: string | null = null;

  try {
    while (comments.length < requested && pagesFetched < pages) {
      const pageSize = Math.min(
        YOUTUBE_MAX_PAGE_SIZE,
        requested - comments.length,
      );
      const body = await callYoutube(
        buildCommentThreadsUrl(key, {
          maxResults: pageSize,
          order: options.order,
          pageToken,
          videoId: options.videoId,
        }),
        dependencies,
      );
      const page = parseCommentThreads(body);
      pagesFetched += 1;
      comments.push(...page.comments);
      pageToken = page.nextPageToken;
      if (!pageToken) {
        if (comments.length < requested) {
          incompleteReason =
            comments.length === 0
              ? "この動画にはまだコメントがありません。"
              : "この動画のコメントは、これで全部です。";
        }
        break;
      }
    }
  } catch (error) {
    const upstream = asUpstream(error);
    if (comments.length === 0) {
      throw upstream;
    }
    // Partial results are returned, clearly labelled as partial.
    incompleteReason = upstream.message;
  }

  const trimmed = comments.slice(0, requested);
  const state = await loadQuota(env, ownerId, nowMs);
  return {
    collected: trimmed.length,
    comments: trimmed,
    incompleteReason,
    pagesFetched,
    quota: quotaView(state),
    requested,
  };
}
