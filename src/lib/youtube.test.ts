import { describe, expect, it } from "vitest";

import {
  buildCommentThreadsUrl,
  buildKeyProbeUrl,
  buildSearchUrl,
  buildVideoLookupUrl,
  clampPageSize,
  extractVideoId,
  isYoutubeApiKey,
  mapYoutubeFailure,
  parseCommentThreads,
  parseSearchList,
  plannedPages,
  YOUTUBE_QUOTA_COST,
  YoutubeApiError,
} from "./youtube";

// Assembled rather than written as a literal (see secret-box.test.ts).
const key = ["AI", "za", "Sy", "TEST".repeat(8), "01"].join("");

describe("key and id validation", () => {
  it("accepts a plausible key shape and rejects obvious junk", () => {
    expect(isYoutubeApiKey(key)).toBe(true);
    expect(isYoutubeApiKey("short")).toBe(false);
    expect(isYoutubeApiKey("has space in it 123456789012345678")).toBe(false);
    expect(isYoutubeApiKey(undefined)).toBe(false);
  });

  it.each([
    ["dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10", "dQw4w9WgXcQ"],
    ["https://youtu.be/dQw4w9WgXcQ?si=abc", "dQw4w9WgXcQ"],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["https://m.youtube.com/embed/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
  ])("extracts the video id from %s", (input, expected) => {
    expect(extractVideoId(input)).toBe(expected);
  });

  it.each([
    "https://example.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/watch?v=tooshort",
    "not a url at all",
    "",
  ])("refuses to guess an id from %s", (input) => {
    expect(extractVideoId(input)).toBeNull();
  });
});

describe("request building", () => {
  it("always asks for plain-text comment bodies", () => {
    const url = new URL(
      buildCommentThreadsUrl(key, {
        videoId: "dQw4w9WgXcQ",
        maxResults: 100,
        order: "time",
      }),
    );

    expect(url.origin).toBe("https://www.googleapis.com");
    expect(url.pathname).toBe("/youtube/v3/commentThreads");
    expect(url.searchParams.get("textFormat")).toBe("plainText");
    expect(url.searchParams.get("part")).toBe("snippet");
    expect(url.searchParams.get("maxResults")).toBe("100");
    expect(url.searchParams.get("order")).toBe("time");
    expect(url.searchParams.has("pageToken")).toBe(false);
  });

  it("clamps the page size into the documented 1-100 range", () => {
    expect(clampPageSize(0)).toBe(1);
    expect(clampPageSize(250)).toBe(100);
    expect(clampPageSize(37)).toBe(37);
    expect(
      new URL(
        buildCommentThreadsUrl(key, {
          videoId: "dQw4w9WgXcQ",
          maxResults: 5000,
          order: "relevance",
          pageToken: "TOKEN",
        }),
      ).searchParams.get("maxResults"),
    ).toBe("100");
  });

  it("keeps the probe cheap and video-independent", () => {
    const url = new URL(buildKeyProbeUrl(key));

    expect(url.pathname).toBe("/youtube/v3/videos");
    expect(url.searchParams.get("chart")).toBe("mostPopular");
    expect(url.searchParams.get("part")).toBe("id");
    expect(YOUTUBE_QUOTA_COST.videosList).toBe(1);
  });

  it("prices search a hundred times higher than a lookup", () => {
    expect(YOUTUBE_QUOTA_COST.searchList).toBe(100);
    expect(new URL(buildSearchUrl(key, "曲 アーティスト")).searchParams.get("q")).toBe(
      "曲 アーティスト",
    );
    expect(new URL(buildVideoLookupUrl(key, "dQw4w9WgXcQ")).searchParams.get("id")).toBe(
      "dQw4w9WgXcQ",
    );
  });

  it("charges one unit per page of a collection", () => {
    expect(plannedPages(20)).toBe(1);
    expect(plannedPages(100)).toBe(1);
    expect(plannedPages(101)).toBe(2);
    expect(plannedPages(500)).toBe(5);
  });
});

describe("parseCommentThreads", () => {
  const page = {
    nextPageToken: "NEXT",
    items: [
      {
        snippet: {
          totalReplyCount: 3,
          topLevelComment: {
            id: "comment-1",
            snippet: {
              authorDisplayName: "視聴者A",
              authorChannelId: { value: "UC123" },
              publishedAt: "2026-07-20T10:00:00Z",
              updatedAt: "2026-07-20T10:05:00Z",
              textDisplay: "いい曲",
              likeCount: 12,
            },
          },
        },
      },
    ],
  };

  it("reads textDisplay and unwraps the authorChannelId object", () => {
    const parsed = parseCommentThreads(page);

    expect(parsed.nextPageToken).toBe("NEXT");
    expect(parsed.comments).toEqual([
      {
        id: "comment-1",
        author: "視聴者A",
        authorChannelId: "UC123",
        publishedAt: "2026-07-20T10:00:00Z",
        updatedAt: "2026-07-20T10:05:00Z",
        text: "いい曲",
        likeCount: 12,
        replyCount: 3,
      },
    ]);
  });

  it("distinguishes an empty page from a broken response", () => {
    expect(parseCommentThreads({ items: [] })).toEqual({
      comments: [],
      nextPageToken: null,
    });
    expect(() => parseCommentThreads({})).toThrow(YoutubeApiError);
  });
});

describe("parseSearchList", () => {
  it("keeps candidates as candidates and never marks one official", () => {
    const videos = parseSearchList({
      items: [
        {
          id: { videoId: "dQw4w9WgXcQ" },
          snippet: {
            title: "曲 (Official Video)",
            channelTitle: "Some Channel",
            channelId: "UC999",
            publishedAt: "2026-07-01T00:00:00Z",
          },
        },
        { id: { videoId: "bad" }, snippet: { title: "x" } },
      ],
    });

    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({
      videoId: "dQw4w9WgXcQ",
      channelTitle: "Some Channel",
    });
    expect(Object.keys(videos[0]!)).not.toContain("official");
  });
});

describe("mapYoutubeFailure", () => {
  const withReason = (reason: string) => ({ error: { errors: [{ reason }] } });

  it.each([
    [403, "commentsDisabled", "commentsDisabled"],
    [404, "videoNotFound", "notFound"],
    [403, "quotaExceeded", "quotaExceeded"],
    [400, "keyInvalid", "invalidKey"],
    [403, "ipRefererBlocked", "invalidKey"],
  ])("maps %i/%s to %s", (status, reason, code) => {
    expect(mapYoutubeFailure(status, withReason(reason)).code).toBe(code);
  });

  it("never echoes the provider body back to the caller", () => {
    const failure = mapYoutubeFailure(403, {
      error: {
        message: "API key AIzaSySECRETLEAK not valid",
        errors: [{ reason: "keyInvalid" }],
      },
    });

    expect(failure.message).not.toContain("AIzaSy");
    expect(failure.message).toContain("APIキー");
  });

  it("falls through to a generic message for undocumented reasons", () => {
    expect(mapYoutubeFailure(500, withReason("rateLimitExceeded")).code).toBe(
      "unavailable",
    );
  });
});
