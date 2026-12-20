ALTER TABLE rsvps ADD COLUMN edit_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS rsvps_edit_hash ON rsvps (edit_hash);
