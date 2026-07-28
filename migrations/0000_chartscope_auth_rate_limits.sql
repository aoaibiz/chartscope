CREATE TABLE IF NOT EXISTS chartscope_auth_rate_limits (
  bucket TEXT PRIMARY KEY,
  request_count INTEGER NOT NULL CHECK (request_count > 0),
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS chartscope_auth_rate_limits_expires_at_idx
  ON chartscope_auth_rate_limits (expires_at);
