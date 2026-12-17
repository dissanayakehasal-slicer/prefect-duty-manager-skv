ALTER TABLE allocation_snapshots
  ADD COLUMN allocation_version INTEGER NOT NULL DEFAULT 0;
