-- C4 · Daily and custom intervals (docs/COMMERCIAL_MASTER_PLAN.md CF-CE-02).
-- Market traders run daily seettu; some groups pay every 10 days. Expand-only:
-- two new enum values and one nullable column.
--
-- scripts/migrate.mjs runs each file in one transaction. Postgres allows
-- ADD VALUE inside a transaction but not using the new value in the same
-- one, so the check below compares the enum as text.

ALTER TYPE circle_interval ADD VALUE IF NOT EXISTS 'daily';
ALTER TYPE circle_interval ADD VALUE IF NOT EXISTS 'custom';

-- Days between due dates; only for 'custom', never for the others.
ALTER TABLE circles ADD COLUMN IF NOT EXISTS interval_days SMALLINT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'circles_interval_days_check') THEN
    ALTER TABLE circles ADD CONSTRAINT circles_interval_days_check CHECK (
      (interval::text = 'custom') = (interval_days IS NOT NULL)
      AND (interval_days IS NULL OR interval_days BETWEEN 2 AND 60)
    );
  END IF;
END $$;
