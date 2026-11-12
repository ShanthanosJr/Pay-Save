-- Closes C2/C1 gaps (docs/COMMERCIAL_MASTER_PLAN.md §8.0):
--  * nightly ledger export to the write-once bucket, with a full chain re-walk (CNFR-02/03)
--  * an organizer can cancel a circle that has not started

-- ---------- nightly ledger export ----------
-- One row per Sri Lanka calendar day. The row is the lock: several API
-- containers run the same cron, and only the one that claims the day exports it.
CREATE TABLE IF NOT EXISTS ledger_exports (
  day             DATE PRIMARY KEY,
  state           TEXT NOT NULL CHECK (state IN ('running', 'done', 'failed')),
  attempts        SMALLINT NOT NULL DEFAULT 1,
  started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at     TIMESTAMPTZ,
  entry_count     INT,
  circle_count    INT,
  -- where the files went: s3://bucket/key, or 'none' when no bucket is configured (dev)
  location        TEXT,
  entries_sha256  TEXT,
  -- circles whose hash chain failed the re-walk, with the first bad seq
  broken_circles  JSONB NOT NULL DEFAULT '[]',
  error           TEXT CHECK (char_length(error) <= 2000)
);

-- ---------- cancel a draft circle ----------
ALTER TYPE circle_status ADD VALUE IF NOT EXISTS 'cancelled';
ALTER TYPE ledger_entry_type ADD VALUE IF NOT EXISTS 'circle_cancelled';

-- the export reads one day at a time
CREATE INDEX IF NOT EXISTS ledger_entries_created_at_idx ON ledger_entries (created_at);
