// D1 access for the live-data features.
//
// Every persisted row is scoped by `owner_id` — the Discord user id from the
// verified session — so the member surface is tenant-separated by
// construction, and the owner surface stores Ao's rows in the same shape.
//
// The whole module degrades honestly when `DB` is not bound: reads return
// null, writes are skipped, and the API tells the interface that caching and
// credential storage are unavailable rather than pretending they worked.

import type { D1DatabaseBinding } from "./auth";
import {
  CHARTSCOPE_CHART_CACHE_SCHEMA,
  CHARTSCOPE_CREDENTIALS_SCHEMA,
  CHARTSCOPE_FETCH_BUDGET_SCHEMA,
  CHARTSCOPE_QUOTA_LEDGER_SCHEMA,
} from "../../db/schema";
import type { QuotaState } from "@/lib/quota";

export type StoredCredential = {
  ciphertext: string;
  createdAt: number;
  fingerprint: string;
  last4: string;
  verifiedAt: number;
};

const readySchemas = new WeakSet<D1DatabaseBinding>();

/**
 * Migrations are applied out of band with `wrangler d1 migrations apply`. This
 * is the belt-and-braces path so a database that has not been migrated yet
 * produces working behaviour instead of a 500 on every call.
 */
export async function ensureLiveSchema(
  database: D1DatabaseBinding | undefined,
): Promise<boolean> {
  if (!database) {
    return false;
  }
  if (readySchemas.has(database)) {
    return true;
  }
  try {
    const results = await database.batch([
      database.prepare(CHARTSCOPE_CHART_CACHE_SCHEMA),
      database.prepare(CHARTSCOPE_CREDENTIALS_SCHEMA),
      database.prepare(CHARTSCOPE_QUOTA_LEDGER_SCHEMA),
      database.prepare(CHARTSCOPE_FETCH_BUDGET_SCHEMA),
    ]);
    if (results.some((result) => result.success !== true)) {
      return false;
    }
    readySchemas.add(database);
    return true;
  } catch {
    return false;
  }
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return value;
  }
  if (typeof value === "string" && /^-?\d{1,15}$/u.test(value)) {
    return Number(value);
  }
  return null;
}

export async function readChartCache(
  database: D1DatabaseBinding | undefined,
  cacheKey: string,
  nowSeconds: number,
): Promise<{ fetchedAt: number; payload: string } | null> {
  if (!(await ensureLiveSchema(database)) || !database) {
    return null;
  }
  try {
    const row = await database
      .prepare(
        "SELECT payload, fetched_at, expires_at " +
          "FROM chartscope_chart_cache WHERE cache_key = ?1",
      )
      .bind(cacheKey)
      .first();
    if (!row) {
      return null;
    }
    const expiresAt = asInteger(row.expires_at);
    if (expiresAt !== null && expiresAt <= nowSeconds) {
      return null;
    }
    const payload = asString(row.payload);
    const fetchedAt = asInteger(row.fetched_at);
    return payload && fetchedAt !== null ? { fetchedAt, payload } : null;
  } catch {
    return null;
  }
}

export async function writeChartCache(
  database: D1DatabaseBinding | undefined,
  cacheKey: string,
  payload: string,
  nowSeconds: number,
  expiresAt: number | null,
): Promise<void> {
  if (!(await ensureLiveSchema(database)) || !database) {
    return;
  }
  try {
    await database
      .prepare(
        "INSERT INTO chartscope_chart_cache " +
          "(cache_key, payload, fetched_at, expires_at) " +
          "VALUES (?1, ?2, ?3, ?4) " +
          "ON CONFLICT(cache_key) DO UPDATE SET " +
          "payload = excluded.payload, " +
          "fetched_at = excluded.fetched_at, " +
          "expires_at = excluded.expires_at",
      )
      .bind(cacheKey, payload, nowSeconds, expiresAt)
      .run();
  } catch {
    // A cache write failure must never fail the request that produced data.
  }
}

export async function readCredential(
  database: D1DatabaseBinding | undefined,
  ownerId: string,
  provider: string,
): Promise<StoredCredential | null> {
  if (!(await ensureLiveSchema(database)) || !database) {
    return null;
  }
  try {
    const row = await database
      .prepare(
        "SELECT ciphertext, fingerprint, last4, created_at, verified_at " +
          "FROM chartscope_credentials " +
          "WHERE owner_id = ?1 AND provider = ?2",
      )
      .bind(ownerId, provider)
      .first();
    if (!row) {
      return null;
    }
    const ciphertext = asString(row.ciphertext);
    const fingerprint = asString(row.fingerprint);
    const last4 = asString(row.last4);
    const createdAt = asInteger(row.created_at);
    const verifiedAt = asInteger(row.verified_at);
    if (
      !ciphertext ||
      !fingerprint ||
      last4 === null ||
      createdAt === null ||
      verifiedAt === null
    ) {
      return null;
    }
    return { ciphertext, createdAt, fingerprint, last4, verifiedAt };
  } catch {
    return null;
  }
}

export async function writeCredential(
  database: D1DatabaseBinding | undefined,
  ownerId: string,
  provider: string,
  credential: StoredCredential,
): Promise<boolean> {
  if (!(await ensureLiveSchema(database)) || !database) {
    return false;
  }
  try {
    const result = await database
      .prepare(
        "INSERT INTO chartscope_credentials " +
          "(owner_id, provider, ciphertext, fingerprint, last4, " +
          "created_at, verified_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) " +
          "ON CONFLICT(owner_id, provider) DO UPDATE SET " +
          "ciphertext = excluded.ciphertext, " +
          "fingerprint = excluded.fingerprint, " +
          "last4 = excluded.last4, " +
          "verified_at = excluded.verified_at",
      )
      .bind(
        ownerId,
        provider,
        credential.ciphertext,
        credential.fingerprint,
        credential.last4,
        credential.createdAt,
        credential.verifiedAt,
      )
      .run();
    return result.success !== false;
  } catch {
    return false;
  }
}

export async function deleteCredential(
  database: D1DatabaseBinding | undefined,
  ownerId: string,
  provider: string,
): Promise<boolean> {
  if (!(await ensureLiveSchema(database)) || !database) {
    return false;
  }
  try {
    const result = await database
      .prepare(
        "DELETE FROM chartscope_credentials " +
          "WHERE owner_id = ?1 AND provider = ?2",
      )
      .bind(ownerId, provider)
      .run();
    return result.success !== false;
  } catch {
    return false;
  }
}

export async function readQuota(
  database: D1DatabaseBinding | undefined,
  ownerId: string,
  provider: string,
  ptDate: string,
): Promise<QuotaState | null> {
  if (!(await ensureLiveSchema(database)) || !database) {
    return null;
  }
  try {
    const row = await database
      .prepare(
        "SELECT pt_date, units_used, search_calls " +
          "FROM chartscope_quota_ledger " +
          "WHERE owner_id = ?1 AND provider = ?2 AND pt_date = ?3",
      )
      .bind(ownerId, provider, ptDate)
      .first();
    if (!row) {
      return null;
    }
    const storedDate = asString(row.pt_date);
    const unitsUsed = asInteger(row.units_used);
    const searchCalls = asInteger(row.search_calls);
    if (!storedDate || unitsUsed === null || searchCalls === null) {
      return null;
    }
    return { ptDate: storedDate, searchCalls, unitsUsed };
  } catch {
    return null;
  }
}

export async function writeQuota(
  database: D1DatabaseBinding | undefined,
  ownerId: string,
  provider: string,
  state: QuotaState,
  nowSeconds: number,
): Promise<void> {
  if (!(await ensureLiveSchema(database)) || !database) {
    return;
  }
  try {
    await database
      .prepare(
        "INSERT INTO chartscope_quota_ledger " +
          "(owner_id, provider, pt_date, units_used, search_calls, " +
          "updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) " +
          "ON CONFLICT(owner_id, provider, pt_date) DO UPDATE SET " +
          "units_used = excluded.units_used, " +
          "search_calls = excluded.search_calls, " +
          "updated_at = excluded.updated_at",
      )
      .bind(
        ownerId,
        provider,
        state.ptDate,
        state.unitsUsed,
        state.searchCalls,
        nowSeconds,
      )
      .run();
  } catch {
    // Losing one ledger write must not break the user's request; the next
    // read simply sees a slightly lower count.
  }
}

/**
 * Politeness budget for outbound Billboard requests. Backed by D1 when it is
 * available so the budget survives isolate churn; otherwise the isolate-local
 * fallback in `billboard-service.ts` still applies the one-per-second floor.
 */
export async function consumeFetchBudget(
  database: D1DatabaseBinding | undefined,
  budgetKey: string,
  nowMs: number,
  perMinute: number,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  if (!(await ensureLiveSchema(database)) || !database) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  const window = Math.floor(nowMs / 60_000);
  try {
    const row = await database
      .prepare(
        "INSERT INTO chartscope_fetch_budget " +
          "(budget_key, window_start, request_count, last_request_at) " +
          "VALUES (?1, ?2, 1, ?3) " +
          "ON CONFLICT(budget_key) DO UPDATE SET " +
          "request_count = CASE WHEN chartscope_fetch_budget.window_start = ?2 " +
          "THEN chartscope_fetch_budget.request_count + 1 ELSE 1 END, " +
          "window_start = ?2, " +
          "last_request_at = ?3 " +
          "RETURNING request_count",
      )
      .bind(budgetKey, window, nowMs)
      .first();
    const count = asInteger(row?.request_count);
    if (count === null) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (count <= perMinute) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil(((window + 1) * 60_000 - nowMs) / 1_000),
      ),
    };
  } catch {
    return { allowed: true, retryAfterSeconds: 0 };
  }
}
