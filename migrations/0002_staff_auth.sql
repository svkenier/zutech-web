-- migrations/0002_staff_auth.sql — Migración de autenticación de personal y rate-limiting a Cloudflare D1.

CREATE TABLE IF NOT EXISTS staff_users (
  username          TEXT PRIMARY KEY CHECK (length(trim(username)) >= 2 AND username = lower(trim(username))),
  password_hash     TEXT NOT NULL CHECK (length(password_hash) > 0),
  role              TEXT NOT NULL CHECK (role IN ('owner', 'superadmin', 'encargado', 'empleado')),
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_login        TEXT,
  expires_at        TEXT,                -- NULL = sin expiración por inactividad; ISO-8601 = límite de sesión/inactividad
  inactive_purge_at TEXT,                -- Fijado a now + 30 días en logout; NULL al iniciar sesión
  token_version     INTEGER NOT NULL DEFAULT 1 CHECK (token_version >= 1),
  is_protected      INTEGER NOT NULL DEFAULT 0 CHECK (is_protected IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_staff_users_inactive_purge
  ON staff_users(inactive_purge_at)
  WHERE inactive_purge_at IS NOT NULL AND is_protected = 0;

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,           -- Formato: "<scope>:<ip>"
  hits       INTEGER NOT NULL DEFAULT 1 CHECK (hits >= 0),
  reset_at   INTEGER NOT NULL            -- Unix epoch ms de expiración de ventana
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_reset_at
  ON rate_limits(reset_at);

