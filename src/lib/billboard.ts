// Billboard JAPAN chart access — pure functions only.
//
// Nothing in this module performs I/O, and nothing here ever hands HTML to the
// interface. It turns two public pages into typed values; the Worker does the
// fetching and the React tree renders text. See `docs/LIVE-DATA-SPEC.md` §1.

export const BILLBOARD_ORIGIN = "https://www.billboard-japan.com";

/**
 * Billboard gets a fixed, identifiable User-Agent with a way to reach whoever
 * is running this instance. The contact is per-deployment (Worker var
 * `CHARTSCOPE_CONTACT`), never hard-coded, so a self-hosted copy identifies
 * its own operator instead of ours.
 */
export function billboardUserAgent(contact?: string): string {
  const trimmed = (contact ?? "").trim();
  // Printable ASCII only, and none of the characters that would break the
  // parenthesised comment in a User-Agent header.
  const usable =
    trimmed.length > 0 &&
    trimmed.length <= 120 &&
    /^[\u0020-\u007e]+$/u.test(trimmed) &&
    !/[()<>\\"]/u.test(trimmed);
  return usable
    ? `ChartScopeBot/1.0 (+personal research; contact: ${trimmed})`
    : "ChartScopeBot/1.0 (+personal research)";
}

export const CHART_KINDS = Object.freeze({
  hot100: { id: "hot100", label: "Hot 100" },
} as const);

export type ChartKind = keyof typeof CHART_KINDS;

export type ChartMovement = "new" | "up" | "down" | "same" | "unknown";

export type ChartEntry = {
  rank: number;
  title: string;
  artist: string;
  movement: ChartMovement;
  previousRank: number | null;
  weeksOnChart: number | null;
};

export type ChartWeekRef = {
  /** Billboard's own 8-digit chart date, e.g. "20260727". */
  chartDate: string;
  /** ISO chart date, e.g. "2026-07-27". */
  chartDateIso: string;
  /** The day-of-month label Billboard prints, e.g. "22日". */
  publishedLabel: string;
  /** ISO publication date when it can be derived and self-checks, else null. */
  publishedDateIso: string | null;
};

export type ChartDetail = {
  publishedDateIso: string | null;
  entries: ChartEntry[];
};

export class ChartParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChartParseError";
  }
}

const NAMED_ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
  ["yen", "¥"],
  ["hellip", "…"],
  ["mdash", "—"],
  ["ndash", "–"],
]);

export function decodeEntities(value: string): string {
  return value.replace(
    /&(#x[0-9A-Fa-f]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/gu,
    (match, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isSafeInteger(code) && code > 0 && code <= 0x10_ffff
          ? String.fromCodePoint(code)
          : match;
      }
      if (entity.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isSafeInteger(code) && code > 0 && code <= 0x10_ffff
          ? String.fromCodePoint(code)
          : match;
      }
      return NAMED_ENTITIES.get(entity) ?? match;
    },
  );
}

/**
 * Removes markup and collapses whitespace. Four of one hundred artist cells
 * carry no `<a>` wrapper, so tags are stripped rather than matched.
 */
export function toPlainText(fragment: string): string {
  return decodeEntities(
    fragment
      .replace(/<script\b[\s\S]*?<\/script>/giu, " ")
      .replace(/<style\b[\s\S]*?<\/style>/giu, " ")
      .replace(/<br\s*\/?>/giu, " ")
      .replace(/<[^>]*>/gu, ""),
  )
    .replace(/\s+/gu, " ")
    .trim();
}

export function isChartKind(value: unknown): value is ChartKind {
  return typeof value === "string" && Object.hasOwn(CHART_KINDS, value);
}

/** `YYYY-MM`, restricted to plausible Billboard history. */
export function isChartMonth(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(value)) {
    return false;
  }
  const year = Number(value.slice(0, 4));
  return year >= 2008 && year <= 2100;
}

/** `YYYYMMDD` that is also a real calendar date. */
export function isChartDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{8}$/u.test(value)) {
    return false;
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  if (year < 2008 || year > 2100 || month < 1 || month > 12) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function chartDateToIso(chartDate: string): string {
  return `${chartDate.slice(0, 4)}-${chartDate.slice(4, 6)}-${chartDate.slice(6, 8)}`;
}

export function chartDateToUtcMs(chartDate: string): number {
  return Date.UTC(
    Number(chartDate.slice(0, 4)),
    Number(chartDate.slice(4, 6)) - 1,
    Number(chartDate.slice(6, 8)),
  );
}

/**
 * Billboard prints the publication day-of-month as the option label and the
 * chart date as the option value, five days apart. The derived publication
 * date is only returned when its day-of-month matches the printed label, so a
 * changed convention degrades to "unknown" instead of to a wrong date.
 */
export function derivePublishedDateIso(
  chartDate: string,
  publishedLabel: string,
): string | null {
  const labelDay = Number(/^(\d{1,2})日$/u.exec(publishedLabel)?.[1] ?? "");
  if (!Number.isInteger(labelDay)) {
    return null;
  }
  const published = new Date(chartDateToUtcMs(chartDate) - 5 * 86_400_000);
  if (published.getUTCDate() !== labelDay) {
    return null;
  }
  return published.toISOString().slice(0, 10);
}

export function buildChartDaysUrl(kind: ChartKind, month: string): string {
  if (!isChartKind(kind) || !isChartMonth(month)) {
    throw new ChartParseError("Unsupported chart request.");
  }
  const url = new URL("/charts/get_chartdays", BILLBOARD_ORIGIN);
  url.searchParams.set("a", CHART_KINDS[kind].id);
  url.searchParams.set("year", month.slice(0, 4));
  url.searchParams.set("month", month.slice(5, 7));
  return url.href;
}

export function buildChartDetailUrl(
  kind: ChartKind,
  chartDate: string,
): string {
  if (!isChartKind(kind) || !isChartDate(chartDate)) {
    throw new ChartParseError("Unsupported chart request.");
  }
  const url = new URL("/charts/detail", BILLBOARD_ORIGIN);
  url.searchParams.set("a", CHART_KINDS[kind].id);
  url.searchParams.set("year", chartDate.slice(0, 4));
  url.searchParams.set("month", chartDate.slice(4, 6));
  url.searchParams.set("day", chartDate.slice(6, 8));
  return url.href;
}

/**
 * `get_chartdays` answers with a bare `<select>` fragment. The option value is
 * the authoritative chart date and may belong to a different month or year
 * than the query, so the request parameters are never reused here.
 */
export function parseChartDays(html: string): ChartWeekRef[] {
  const weeks: ChartWeekRef[] = [];
  const seen = new Set<string>();
  const pattern =
    /<option\b[^>]*\bvalue\s*=\s*["']?(\d{8})["']?[^>]*>([\s\S]*?)<\/option>/giu;

  for (const match of html.matchAll(pattern)) {
    const chartDate = match[1];
    if (!isChartDate(chartDate) || seen.has(chartDate)) {
      continue;
    }
    seen.add(chartDate);
    const publishedLabel = toPlainText(match[2] ?? "");
    weeks.push({
      chartDate,
      chartDateIso: chartDateToIso(chartDate),
      publishedLabel,
      publishedDateIso: derivePublishedDateIso(chartDate, publishedLabel),
    });
  }

  if (weeks.length === 0) {
    throw new ChartParseError("チャートの週一覧を読み取れませんでした。");
  }
  return weeks.sort((left, right) =>
    left.chartDate.localeCompare(right.chartDate),
  );
}

function parseMovement(rankCell: string): ChartMovement {
  if (/<span[^>]*\bclass\s*=\s*["'][^"']*\bnew\b/iu.test(rankCell)) {
    return "new";
  }
  if (/<span[^>]*\bclass\s*=\s*["'][^"']*\bup\b/iu.test(rankCell)) {
    return "up";
  }
  if (/<span[^>]*\bclass\s*=\s*["'][^"']*\bdown\b/iu.test(rankCell)) {
    return "down";
  }
  if (/<span[^>]*\bclass\s*=\s*["'][^"']*\bcont\b/iu.test(rankCell)) {
    return "same";
  }
  return "unknown";
}

function firstGroup(source: string, pattern: RegExp): string | null {
  const match = pattern.exec(source);
  return match ? (match[1] ?? null) : null;
}

/**
 * Row extraction for `/charts/detail`. The row count is not fixed at 100 —
 * Top Singles Sales publishes 104 — so every `tr.rankN` is read.
 */
export function parseChartDetail(html: string): ChartDetail {
  const publishedRaw = firstGroup(
    html,
    /<p\b[^>]*\bclass\s*=\s*["'][^"']*\bdate\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/iu,
  );
  const publishedMatch = publishedRaw
    ? /(\d{4})\/(\d{1,2})\/(\d{1,2})/u.exec(toPlainText(publishedRaw))
    : null;
  const publishedDateIso = publishedMatch
    ? `${publishedMatch[1]}-${publishedMatch[2].padStart(2, "0")}-${publishedMatch[3].padStart(2, "0")}`
    : null;

  const entries: ChartEntry[] = [];
  const rowPattern =
    /<tr\b[^>]*\bclass\s*=\s*["'][^"']*\brank(\d+)\b[^"']*["'][^>]*>([\s\S]*?)<\/tr>/giu;

  for (const rowMatch of html.matchAll(rowPattern)) {
    const row = rowMatch[2] ?? "";
    const rankCell =
      firstGroup(
        row,
        /<td\b[^>]*headers\s*=\s*["']rank["'][^>]*>([\s\S]*?)<\/td>/iu,
      ) ?? "";
    const rankText = firstGroup(rankCell, /<span[^>]*>([\s\S]*?)<\/span>/iu);
    const rank = Number(toPlainText(rankText ?? ""));
    // `p.musuc_title` is Billboard's own spelling; `music_title` does not exist.
    const titleRaw = firstGroup(
      row,
      /<p\b[^>]*\bclass\s*=\s*["'][^"']*\bmusuc_title\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/iu,
    );
    const artistRaw = firstGroup(
      row,
      /<p\b[^>]*\bclass\s*=\s*["'][^"']*\bartist_name\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/iu,
    );
    const title = toPlainText(titleRaw ?? "");
    const artist = toPlainText(artistRaw ?? "");

    if (!Number.isInteger(rank) || rank < 1 || !title || !artist) {
      throw new ChartParseError(
        "チャートの行を読み取れませんでした（サイトの構造が変わった可能性があります）。",
      );
    }

    const lastRaw = firstGroup(
      row,
      /<span\b[^>]*\bclass\s*=\s*["'][^"']*\blast\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/iu,
    );
    const previousDigits = /(\d+)/u.exec(toPlainText(lastRaw ?? ""))?.[1];
    const timesRaw = firstGroup(
      row,
      /<td\b[^>]*headers\s*=\s*["']times["'][^>]*>([\s\S]*?)<\/td>/iu,
    );
    const timesDigits =
      /(\d+)/u.exec(toPlainText(timesRaw ?? ""))?.[1] ??
      /チャートイン：\s*(\d+)/u.exec(toPlainText(row))?.[1];

    entries.push({
      rank,
      title,
      artist,
      movement: parseMovement(rankCell),
      previousRank: previousDigits ? Number(previousDigits) : null,
      weeksOnChart: timesDigits ? Number(timesDigits) : null,
    });
  }

  if (entries.length === 0) {
    throw new ChartParseError(
      "チャートの内容を読み取れませんでした（サイトの構造が変わった可能性があります）。",
    );
  }

  entries.sort((left, right) => left.rank - right.rank);
  return { publishedDateIso, entries };
}
