CREATE TABLE history_guard (ok INTEGER NOT NULL CHECK (ok = 1));
CREATE INDEX change_events_at ON change_events(at);
CREATE INDEX change_events_batch ON change_events(batch_id, seq);
CREATE INDEX audit_logs_at ON audit_logs(at);
