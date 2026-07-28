// YouTube quota bookkeeping.
//
// Google resets the daily quota at midnight Pacific Time, and it bills failed
// requests too. So the ledger day is a Pacific day, and units are charged
// before a request is issued rather than after it succeeds.

import {
  YOUTUBE_DAILY_SEARCH_CALL_BUDGET,
  YOUTUBE_DAILY_UNIT_BUDGET,
} from "./youtube";

export type QuotaState = {
  ptDate: string;
  unitsUsed: number;
  searchCalls: number;
};

export type QuotaDecision =
  | { allowed: true }
  | { allowed: false; reason: "units" | "searchCalls"; message: string };

const PACIFIC_FORMATTER = (() => {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      day: "2-digit",
      month: "2-digit",
      timeZone: "America/Los_Angeles",
      year: "numeric",
    });
  } catch {
    return null;
  }
})();

/**
 * The ledger day as `YYYY-MM-DD` in America/Los_Angeles. Falls back to a fixed
 * UTC-8 offset if the runtime has no time-zone data, which can only shift the
 * boundary by an hour during daylight saving — never lose a day.
 */
export function pacificDate(nowMs: number): string {
  if (PACIFIC_FORMATTER) {
    try {
      const parts = PACIFIC_FORMATTER.formatToParts(new Date(nowMs));
      const year = parts.find((part) => part.type === "year")?.value;
      const month = parts.find((part) => part.type === "month")?.value;
      const day = parts.find((part) => part.type === "day")?.value;
      if (year && month && day) {
        return `${year}-${month}-${day}`;
      }
    } catch {
      // fall through to the fixed-offset path
    }
  }
  return new Date(nowMs - 8 * 3_600_000).toISOString().slice(0, 10);
}

export function emptyQuotaState(nowMs: number): QuotaState {
  return { ptDate: pacificDate(nowMs), searchCalls: 0, unitsUsed: 0 };
}

/** Discards a ledger row that belongs to a previous Pacific day. */
export function currentQuotaState(
  stored: QuotaState | null,
  nowMs: number,
): QuotaState {
  const today = pacificDate(nowMs);
  return stored && stored.ptDate === today
    ? stored
    : { ptDate: today, searchCalls: 0, unitsUsed: 0 };
}

export function quotaDecision(
  state: QuotaState,
  units: number,
  searchCalls = 0,
): QuotaDecision {
  if (state.unitsUsed + units > YOUTUBE_DAILY_UNIT_BUDGET) {
    return {
      allowed: false,
      message:
        "本日のYouTube API枠（10,000ユニット）を使い切りました。太平洋時間の0時にリセットされます。",
      reason: "units",
    };
  }
  if (
    searchCalls > 0 &&
    state.searchCalls + searchCalls > YOUTUBE_DAILY_SEARCH_CALL_BUDGET
  ) {
    return {
      allowed: false,
      message:
        "本日の動画検索の回数（1日100回）を使い切りました。動画URLを貼る方法なら続けられます。",
      reason: "searchCalls",
    };
  }
  return { allowed: true };
}

export function chargeQuota(
  state: QuotaState,
  units: number,
  searchCalls = 0,
): QuotaState {
  return {
    ptDate: state.ptDate,
    searchCalls: state.searchCalls + searchCalls,
    unitsUsed: state.unitsUsed + units,
  };
}

export function remainingUnits(state: QuotaState): number {
  return Math.max(0, YOUTUBE_DAILY_UNIT_BUDGET - state.unitsUsed);
}

export function remainingSearchCalls(state: QuotaState): number {
  return Math.max(0, YOUTUBE_DAILY_SEARCH_CALL_BUDGET - state.searchCalls);
}
