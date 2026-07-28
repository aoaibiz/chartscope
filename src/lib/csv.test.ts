import { describe, expect, it } from "vitest";

import { commentsToCsv, escapeCsvCell } from "./csv";
import type { YoutubeComment } from "./youtube";

const comments: YoutubeComment[] = [
  {
    id: "c1",
    author: "視聴者001",
    authorChannelId: "UC001",
    publishedAt: "2026-07-22T12:00:00Z",
    updatedAt: null,
    text: "サビが好き",
    likeCount: 8,
    replyCount: 1,
  },
  {
    id: "c2",
    author: "視聴者002",
    authorChannelId: null,
    publishedAt: "2026-07-22T11:00:00Z",
    updatedAt: "2026-07-22T11:30:00Z",
    text: "また聴きたい",
    likeCount: 3,
    replyCount: 0,
  },
];

const base = {
  artist: "テスト歌手",
  collectedAt: "2026-07-28T00:00:00Z",
  collected: 2,
  comments,
  requested: 100,
  songTitle: "テスト曲",
  videoId: "dQw4w9WgXcQ",
  videoTitle: "テスト曲 (Official)",
};

describe("escapeCsvCell", () => {
  it("quotes commas, line breaks, and double quotes", () => {
    expect(escapeCsvCell('サビ, "最高"\nまた聴く')).toBe(
      '"サビ, ""最高""\nまた聴く"',
    );
  });

  it("neutralizes spreadsheet formulas", () => {
    expect(escapeCsvCell("=1+1")).toBe("'=1+1");
    expect(escapeCsvCell("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
    expect(escapeCsvCell(" \t=1+1")).toBe("' \t=1+1");
  });

  it("neutralizes a formula that arrives inside a real comment", () => {
    expect(escapeCsvCell("=HYPERLINK(\"http://evil\",\"click\")")).toBe(
      "\"'=HYPERLINK(\"\"http://evil\"\",\"\"click\"\")\"",
    );
  });
});

describe("commentsToCsv", () => {
  const csv = commentsToCsv(base);

  it("adds a UTF-8 BOM and one row per collected comment", () => {
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv.split("\r\n").filter(Boolean)).toHaveLength(3);
  });

  it("records requested and collected counts so a short result stays honest", () => {
    expect(csv).toContain("要求件数,取得件数");
    expect(csv).toContain(",100,2,");
  });

  it("records the real video identity instead of a data-kind label", () => {
    expect(csv).toContain("dQw4w9WgXcQ");
    expect(csv).toContain("テスト曲 (Official)");
    expect(csv).not.toContain("デモ");
  });

  it("keeps an absent author channel empty rather than inventing one", () => {
    const rows = csv.split("\r\n");

    expect(rows[1]).toContain("UC001");
    expect(rows[2]).toContain(",,");
  });
});
