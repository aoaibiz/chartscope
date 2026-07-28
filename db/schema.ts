// Runtime statements. These mirror `migrations/*.sql` exactly so a Worker can
// self-heal a missing table (D1 migrations are applied out of band with
// `wrangler d1 migrations apply`, and a half-applied database must not turn
// into a silent 500).

export const CHARTSCOPE_AUTH_RATE_LIMIT_SCHEMA =
  "CREATE TABLE IF NOT EXISTS chartscope_auth_rate_limits (" +
  "bucket TEXT PRIMARY KEY, " +
  "request_count INTEGER NOT NULL CHECK (request_count > 0), " +
  "expires_at INTEGER NOT NULL" +
  ")";

export const CHARTSCOPE_AUTH_RATE_LIMIT_EXPIRES_INDEX =
  "CREATE INDEX IF NOT EXISTS " +
  "chartscope_auth_rate_limits_expires_at_idx " +
  "ON chartscope_auth_rate_limits (expires_at)";

export const CHARTSCOPE_CHART_CACHE_SCHEMA =
  "CREATE TABLE IF NOT EXISTS chartscope_chart_cache (" +
  "cache_key TEXT PRIMARY KEY, " +
  "payload TEXT NOT NULL, " +
  "fetched_at INTEGER NOT NULL, " +
  "expires_at INTEGER" +
  ")";

export const CHARTSCOPE_CREDENTIALS_SCHEMA =
  "CREATE TABLE IF NOT EXISTS chartscope_credentials (" +
  "owner_id TEXT NOT NULL, " +
  "provider TEXT NOT NULL, " +
  "ciphertext TEXT NOT NULL, " +
  "fingerprint TEXT NOT NULL, " +
  "last4 TEXT NOT NULL, " +
  "created_at INTEGER NOT NULL, " +
  "verified_at INTEGER NOT NULL, " +
  "PRIMARY KEY (owner_id, provider)" +
  ")";

export const CHARTSCOPE_QUOTA_LEDGER_SCHEMA =
  "CREATE TABLE IF NOT EXISTS chartscope_quota_ledger (" +
  "owner_id TEXT NOT NULL, " +
  "provider TEXT NOT NULL, " +
  "pt_date TEXT NOT NULL, " +
  "units_used INTEGER NOT NULL CHECK (units_used >= 0), " +
  "search_calls INTEGER NOT NULL CHECK (search_calls >= 0), " +
  "updated_at INTEGER NOT NULL, " +
  "PRIMARY KEY (owner_id, provider, pt_date)" +
  ")";

export const CHARTSCOPE_FETCH_BUDGET_SCHEMA =
  "CREATE TABLE IF NOT EXISTS chartscope_fetch_budget (" +
  "budget_key TEXT PRIMARY KEY, " +
  "window_start INTEGER NOT NULL, " +
  "request_count INTEGER NOT NULL CHECK (request_count > 0), " +
  "last_request_at INTEGER NOT NULL" +
  ")";

export const CHARTSCOPE_LIVE_DATA_SCHEMA: readonly string[] = [
  CHARTSCOPE_CHART_CACHE_SCHEMA,
  CHARTSCOPE_CREDENTIALS_SCHEMA,
  CHARTSCOPE_QUOTA_LEDGER_SCHEMA,
  CHARTSCOPE_FETCH_BUDGET_SCHEMA,
];
