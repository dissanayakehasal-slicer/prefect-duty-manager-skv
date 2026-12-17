ALTER TABLE allocations ADD COLUMN name TEXT;
CREATE TABLE allocation_purge_guard (allocation_id TEXT PRIMARY KEY);
DROP TRIGGER snapshot_no_delete;
CREATE TRIGGER snapshot_no_delete BEFORE DELETE ON allocation_snapshots
WHEN NOT EXISTS (SELECT 1 FROM allocation_purge_guard WHERE allocation_id=OLD.allocation_id)
BEGIN SELECT RAISE(ABORT,'allocation snapshots are permanent outside explicit list deletion'); END;
