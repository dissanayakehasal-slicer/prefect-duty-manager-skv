BEGIN;
ALTER TABLE allocations ADD COLUMN IF NOT EXISTS name TEXT;
CREATE TABLE IF NOT EXISTS allocation_purge_guard (allocation_id TEXT PRIMARY KEY);

DROP TRIGGER IF EXISTS snapshot_no_update ON allocation_snapshots;
CREATE TRIGGER snapshot_no_update BEFORE UPDATE ON allocation_snapshots
  FOR EACH ROW EXECUTE FUNCTION prevent_immutable_row_mutations();

CREATE OR REPLACE FUNCTION prevent_snapshot_delete_unless_purging() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM allocation_purge_guard WHERE allocation_id=OLD.allocation_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'allocation snapshots are permanent outside explicit list deletion';
END;
$$;
DROP TRIGGER IF EXISTS snapshot_no_delete ON allocation_snapshots;
CREATE TRIGGER snapshot_no_delete BEFORE DELETE ON allocation_snapshots
  FOR EACH ROW EXECUTE FUNCTION prevent_snapshot_delete_unless_purging();
COMMIT;
