-- C3 · Fraud rules v1 (docs/COMMERCIAL_MASTER_PLAN.md CF-OP-02, §5.2)
-- A scheduled scan turns patterns from the scam playbook into signals for
-- the safety team. A signal never changes anything for the person: staff
-- read it, look closer, and act through the existing tools (suspend, ban).

CREATE TABLE IF NOT EXISTS risk_signals (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule          TEXT NOT NULL CHECK (rule IN (
                  'new_organizer_big_pot',     -- young account organizes a large pot
                  'payout_change_active',      -- way to be paid changed in a running circle
                  'many_reports',              -- several people reported the same target
                  'organizer_velocity',        -- many circles created in a few days
                  'reused_receipt_reference')),-- the same bank reference on different payments
  severity      TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  subject_type  TEXT NOT NULL CHECK (subject_type IN ('user', 'circle')),
  subject_id    UUID NOT NULL,
  -- time of the newest evidence behind it. A rule raises the same subject
  -- again only for evidence newer than this, so a dismissed signal stays
  -- dismissed until something new happens.
  evidence_at   TIMESTAMPTZ NOT NULL,
  -- numbers and ids only, never names, phones, NICs or account numbers
  details       JSONB NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  handled_by_staff UUID REFERENCES staff_accounts(id),
  handled_at    TIMESTAMPTZ,
  resolution    TEXT CHECK (char_length(resolution) <= 500)
);
-- at most one open signal per rule and subject, so a busy target is one row
CREATE UNIQUE INDEX IF NOT EXISTS risk_signals_open_idx
  ON risk_signals (rule, subject_type, subject_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS risk_signals_queue_idx ON risk_signals (created_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS risk_signals_subject_idx
  ON risk_signals (rule, subject_type, subject_id, evidence_at DESC);

-- Rule inputs that had no index yet.
CREATE INDEX IF NOT EXISTS circles_created_by_idx ON circles (created_by, created_at DESC);
CREATE INDEX IF NOT EXISTS ledger_receipt_reference_idx
  ON ledger_entries (upper(regexp_replace(receipt_reference, '[^A-Za-z0-9]', '', 'g')))
  WHERE entry_type = 'contribution_recorded' AND receipt_reference IS NOT NULL;

-- Staff reads and decisions on signals are audited like everything else.
-- Widening the allowed values keeps every existing row valid.
ALTER TABLE admin_access_log DROP CONSTRAINT IF EXISTS admin_access_log_target_type_check;
ALTER TABLE admin_access_log ADD CONSTRAINT admin_access_log_target_type_check
  CHECK (target_type IN ('user', 'circle', 'kyc_check', 'report', 'promo', 'grant', 'staff', 'risk_signal'));
