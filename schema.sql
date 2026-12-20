CREATE TABLE IF NOT EXISTS rsvps (
  email      TEXT PRIMARY KEY,          -- lowercased; one RSVP per email
  name       TEXT NOT NULL,
  diets      TEXT NOT NULL,             -- comma list: jain,vegetarian,vegan | none
  guests     INTEGER NOT NULL,          -- party size including the guest
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  edit_hash  TEXT                       -- SHA-256 of the private edit token
);
CREATE UNIQUE INDEX IF NOT EXISTS rsvps_edit_hash ON rsvps (edit_hash);

-- Rate-limit ledger. key is an HMAC of the client IP, never the raw IP.
CREATE TABLE IF NOT EXISTS attempts (
  kind TEXT NOT NULL,                   -- 'rsvp' | 'login_fail'
  key  TEXT NOT NULL,
  ts   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attempts_idx ON attempts (kind, key, ts);
