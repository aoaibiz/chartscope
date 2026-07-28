import { describe, expect, it } from "vitest";

import {
  chargeQuota,
  currentQuotaState,
  pacificDate,
  quotaDecision,
  remainingSearchCalls,
  remainingUnits,
} from "./quota";

describe("pacificDate", () => {
  it("uses the Pacific day, not the UTC day", () => {
    // 2026-07-28T05:00Z is still 2026-07-27 in Los Angeles.
    expect(pacificDate(Date.parse("2026-07-28T05:00:00Z"))).toBe("2026-07-27");
    expect(pacificDate(Date.parse("2026-07-28T08:00:00Z"))).toBe("2026-07-28");
  });

  it("rolls over at Pacific midnight in winter too", () => {
    expect(pacificDate(Date.parse("2026-01-15T07:59:00Z"))).toBe("2026-01-14");
    expect(pacificDate(Date.parse("2026-01-15T08:01:00Z"))).toBe("2026-01-15");
  });
});

describe("currentQuotaState", () => {
  const now = Date.parse("2026-07-28T20:00:00Z");

  it("keeps today's ledger row", () => {
    const stored = { ptDate: pacificDate(now), searchCalls: 3, unitsUsed: 900 };

    expect(currentQuotaState(stored, now)).toBe(stored);
  });

  it("discards a row from a previous Pacific day", () => {
    const stored = { ptDate: "2026-07-27", searchCalls: 99, unitsUsed: 9_999 };

    expect(currentQuotaState(stored, now)).toEqual({
      ptDate: "2026-07-28",
      searchCalls: 0,
      unitsUsed: 0,
    });
  });

  it("starts empty when nothing is stored", () => {
    expect(currentQuotaState(null, now)).toEqual({
      ptDate: "2026-07-28",
      searchCalls: 0,
      unitsUsed: 0,
    });
  });
});

describe("quotaDecision", () => {
  const base = { ptDate: "2026-07-28", searchCalls: 0, unitsUsed: 0 };

  it("allows a request that fits", () => {
    expect(quotaDecision(base, 1)).toEqual({ allowed: true });
    expect(quotaDecision({ ...base, unitsUsed: 9_999 }, 1)).toEqual({
      allowed: true,
    });
  });

  it("refuses locally instead of burning the last units", () => {
    const decision = quotaDecision({ ...base, unitsUsed: 10_000 }, 1);

    expect(decision.allowed).toBe(false);
    expect(decision.allowed === false && decision.reason).toBe("units");
    expect(decision.allowed === false && decision.message).toContain("10,000");
  });

  it("enforces the separate daily search ceiling", () => {
    const decision = quotaDecision({ ...base, searchCalls: 100 }, 100, 1);

    expect(decision.allowed).toBe(false);
    expect(decision.allowed === false && decision.reason).toBe("searchCalls");
    expect(decision.allowed === false && decision.message).toContain("URL");
  });

  it("does not charge a search call against a comment page", () => {
    expect(quotaDecision({ ...base, searchCalls: 100 }, 1)).toEqual({
      allowed: true,
    });
  });
});

describe("chargeQuota", () => {
  it("adds units and search calls without mutating the input", () => {
    const before = { ptDate: "2026-07-28", searchCalls: 1, unitsUsed: 10 };
    const after = chargeQuota(before, 100, 1);

    expect(after).toEqual({
      ptDate: "2026-07-28",
      searchCalls: 2,
      unitsUsed: 110,
    });
    expect(before).toEqual({
      ptDate: "2026-07-28",
      searchCalls: 1,
      unitsUsed: 10,
    });
    expect(remainingUnits(after)).toBe(9_890);
    expect(remainingSearchCalls(after)).toBe(98);
  });

  it("never reports a negative remainder", () => {
    const spent = { ptDate: "2026-07-28", searchCalls: 200, unitsUsed: 20_000 };

    expect(remainingUnits(spent)).toBe(0);
    expect(remainingSearchCalls(spent)).toBe(0);
  });
});
