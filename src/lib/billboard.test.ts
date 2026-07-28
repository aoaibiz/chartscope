import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  billboardUserAgent,
  buildChartDaysUrl,
  buildChartDetailUrl,
  ChartParseError,
  chartDateToIso,
  derivePublishedDateIso,
  isChartDate,
  isChartKind,
  isChartMonth,
  parseChartDays,
  parseChartDetail,
  toPlainText,
} from "./billboard";

function fixture(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)),
    "utf8",
  );
}

const chartDays = fixture("billboard-chartdays-202607.html");
const detail = fixture("billboard-hot100-20260727.html");

describe("input allowlists", () => {
  it("accepts only the declared chart families", () => {
    expect(isChartKind("hot100")).toBe(true);
    expect(isChartKind("toString")).toBe(false);
    expect(isChartKind("top_singles_sales")).toBe(false);
  });

  it("accepts only well-formed months", () => {
    expect(isChartMonth("2026-07")).toBe(true);
    expect(isChartMonth("2026-13")).toBe(false);
    expect(isChartMonth("2026-7")).toBe(false);
    expect(isChartMonth("1999-01")).toBe(false);
  });

  it("rejects calendar dates that do not exist", () => {
    expect(isChartDate("20260727")).toBe(true);
    expect(isChartDate("20260231")).toBe(false);
    expect(isChartDate("2026072")).toBe(false);
    expect(isChartDate("20260732")).toBe(false);
  });
});

describe("URL building", () => {
  it("builds the week-list URL from the requested month", () => {
    expect(buildChartDaysUrl("hot100", "2026-07")).toBe(
      "https://www.billboard-japan.com/charts/get_chartdays?a=hot100&year=2026&month=07",
    );
  });

  it("decomposes the 8-digit chart value instead of reusing the query month", () => {
    // A December query can return a January value; the value wins.
    expect(buildChartDetailUrl("hot100", "20260105")).toBe(
      "https://www.billboard-japan.com/charts/detail?a=hot100&year=2026&month=01&day=05",
    );
  });

  it("refuses to build a URL for a date Billboard never offered", () => {
    expect(() => buildChartDetailUrl("hot100", "20260231")).toThrow(
      ChartParseError,
    );
  });
});

describe("parseChartDays", () => {
  it("reads every option value as the chart date, not the label", () => {
    const weeks = parseChartDays(chartDays);

    expect(weeks.map((week) => week.chartDate)).toEqual([
      "20260706",
      "20260713",
      "20260720",
      "20260727",
    ]);
    expect(weeks[3]).toMatchObject({
      chartDate: "20260727",
      chartDateIso: "2026-07-27",
      publishedLabel: "22日",
      publishedDateIso: "2026-07-22",
    });
  });

  it("derives the publication date across a month and year boundary", () => {
    const weeks = parseChartDays(
      '<select><option value="20260105">31日</option></select>',
    );

    expect(weeks[0]?.publishedDateIso).toBe("2025-12-31");
    expect(chartDateToIso(weeks[0]!.chartDate)).toBe("2026-01-05");
  });

  it("reports an unknown publication date instead of guessing", () => {
    expect(derivePublishedDateIso("20260727", "1日")).toBeNull();
    expect(derivePublishedDateIso("20260727", "不明")).toBeNull();
  });

  it("fails closed when the fragment holds no dates", () => {
    expect(() => parseChartDays("<select></select>")).toThrow(ChartParseError);
  });
});

describe("parseChartDetail", () => {
  const parsed = parseChartDetail(detail);

  it("reads the publication date printed on the page", () => {
    expect(parsed.publishedDateIso).toBe("2026-07-22");
  });

  it("extracts rank, title and artist for every row present", () => {
    expect(parsed.entries).toHaveLength(6);
    expect(parsed.entries[0]).toMatchObject({
      rank: 1,
      title: "ネオンの窓辺",
      artist: "テスト・オーケストラ",
      movement: "new",
      previousRank: null,
      weeksOnChart: 1,
    });
  });

  // 4 of the 100 rows on the real page wrap the artist in no <a> at all.
  it("reads an artist cell that has no anchor element", () => {
    expect(parsed.entries[1]).toMatchObject({
      rank: 2,
      title: "アンダーカレント",
      artist: "Sample Green Apple",
    });
  });

  it("keeps a comma inside one artist cell as one artist string", () => {
    expect(parsed.entries[5]?.artist).toBe("架空 太郎, 仮名 花子");
  });

  it("does not assume a fixed row count", () => {
    const single = parseChartDetail(
      [
        '<tr class="rank1">',
        '<td headers="rank" class="rank_td"><span>1</span><span class="up"></span></td>',
        '<td headers="name"><p class="musuc_title">曲</p>',
        '<p class="artist_name">歌手</p>',
        '<span class="last">前回：4</span></td>',
        '<td headers="times" class="times_td">12</td>',
        "</tr>",
      ].join(""),
    );

    expect(single.entries).toEqual([
      {
        rank: 1,
        title: "曲",
        artist: "歌手",
        movement: "up",
        previousRank: 4,
        weeksOnChart: 12,
      },
    ]);
  });

  it("fails closed rather than returning a partial chart", () => {
    expect(() => parseChartDetail("<table></table>")).toThrow(ChartParseError);
    expect(() =>
      parseChartDetail(
        '<tr class="rank1"><td headers="rank"><span>1</span></td>' +
          '<td headers="name"><p class="musuc_title">曲</p></td></tr>',
      ),
    ).toThrow(ChartParseError);
  });
});

describe("toPlainText", () => {
  it("removes markup and decodes entities without executing anything", () => {
    expect(
      toPlainText('<a href="#">A &amp; B</a><script>alert(1)</script>'),
    ).toBe("A & B");
    expect(toPlainText("&#x266B;&#9835;")).toBe("♫♫");
  });
});

describe("billboardUserAgent", () => {
  it("identifies the bot and carries the operator's contact", () => {
    expect(billboardUserAgent("ops@example.com")).toBe(
      "ChartScopeBot/1.0 (+personal research; contact: ops@example.com)",
    );
  });

  it("still identifies the bot when no contact is configured", () => {
    // A self-hosted copy must never send someone else's address by default.
    expect(billboardUserAgent()).toBe("ChartScopeBot/1.0 (+personal research)");
    expect(billboardUserAgent("   ")).toBe(
      "ChartScopeBot/1.0 (+personal research)",
    );
  });

  it.each(["a".repeat(200), "bad(paren)", "new\nline", "日本語"])(
    "drops an unusable contact rather than sending a broken header",
    (contact) => {
      expect(billboardUserAgent(contact)).toBe(
        "ChartScopeBot/1.0 (+personal research)",
      );
    },
  );
});
