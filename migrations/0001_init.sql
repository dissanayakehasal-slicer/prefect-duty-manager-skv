PRAGMA foreign_keys = ON;
CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('super_admin','admin','duty_editor','visitor')),
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX one_super_admin ON users(role) WHERE role = 'super_admin';
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL);
CREATE TABLE login_attempts (key TEXT NOT NULL, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX login_attempts_key ON login_attempts(key, at);
CREATE TABLE sections (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, head TEXT, co_head TEXT);
CREATE TABLE prefects (id TEXT PRIMARY KEY, full_name TEXT NOT NULL, grade INTEGER NOT NULL CHECK (grade BETWEEN 1 AND 13),
  class TEXT NOT NULL, section_id TEXT REFERENCES sections(id),
  position TEXT CHECK (position IN ('head','deputy_head','games_captain','deputy_games_captain')),
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE venues (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, section_id TEXT REFERENCES sections(id),
  grade INTEGER, min_prefects INTEGER NOT NULL CHECK (min_prefects >= 0),
  max_prefects INTEGER NOT NULL CHECK (max_prefects >= min_prefects), active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE allocations (id TEXT PRIMARY KEY, academic_year TEXT NOT NULL, term TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','confirmed','archived')), version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE assignments (allocation_id TEXT NOT NULL REFERENCES allocations(id), venue_id TEXT NOT NULL REFERENCES venues(id),
  prefect_id TEXT NOT NULL REFERENCES prefects(id), source TEXT NOT NULL CHECK (source IN ('manual','auto')),
  PRIMARY KEY (allocation_id, venue_id, prefect_id));
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE assets (id TEXT PRIMARY KEY, r2_key TEXT NOT NULL, mime TEXT NOT NULL);
-- Append-only history: undo, redo and rewind add new rows and never edit old ones.
CREATE TABLE change_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
  category TEXT NOT NULL, table_name TEXT NOT NULL, record_id TEXT NOT NULL, before_json TEXT, after_json TEXT,
  reverts_batch TEXT, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, action TEXT NOT NULL, entity TEXT,
  result TEXT NOT NULL, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TRIGGER history_no_update BEFORE UPDATE ON change_events BEGIN SELECT RAISE(ABORT,'history is append-only'); END;
CREATE TRIGGER history_no_delete BEFORE DELETE ON change_events BEGIN SELECT RAISE(ABORT,'history is append-only'); END;
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
