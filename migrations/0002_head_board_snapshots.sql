-- One holder each for the single-person Head Board posts.
CREATE UNIQUE INDEX one_holder ON prefects(position) WHERE position IN ('head','games_captain') AND active = 1;
CREATE UNIQUE INDEX one_duty ON assignments(allocation_id, prefect_id);
-- Frozen names, grades and positions for past duty lists.
CREATE TABLE allocation_snapshots (id TEXT PRIMARY KEY, allocation_id TEXT NOT NULL REFERENCES allocations(id),
  data_json TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TRIGGER snapshot_no_update BEFORE UPDATE ON allocation_snapshots BEGIN SELECT RAISE(ABORT,'snapshots are permanent'); END;
CREATE TRIGGER snapshot_no_delete BEFORE DELETE ON allocation_snapshots BEGIN SELECT RAISE(ABORT,'snapshots are permanent'); END;
