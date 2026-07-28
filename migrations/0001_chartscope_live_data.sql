-- ChartScope live-data schema.
--
-- Every row that belongs to a person is scoped by owner_id (the Discord user
-- id of the signed-in account) from the very first migration, so the member
-- surface never needs a retro-fitted tenant column. The owner surface stores
-- Ao's rows under the same shape — Ao is simply user number one.

CREATE TABLE IF NOT EXISTS chartscope_chart_cache (
  cache_key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER
);

CREATE INDEX IF NOT EXISTS chartscope_chart_cache_expires_at_idx
  ON chartscope_chart_cache (expires_at);

CREATE TABLE IF NOT EXISTS chartscope_credentials (
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  last4 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  verified_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, provider)
);

CREATE TABLE IF NOT EXISTS chartscope_quota_ledger (
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  pt_date TEXT NOT NULL,
  units_used INTEGER NOT NULL CHECK (units_used >= 0),
  search_calls INTEGER NOT NULL CHECK (search_calls >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, provider, pt_date)
);

CREATE INDEX IF NOT EXISTS chartscope_quota_ledger_owner_idx
  ON chartscope_quota_ledger (owner_id, pt_date);

CREATE TABLE IF NOT EXISTS chartscope_fetch_budget (
  budget_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count > 0),
  last_request_at INTEGER NOT NULL
);
