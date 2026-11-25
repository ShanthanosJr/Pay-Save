-- C4 · Grace period and optional late fee (docs/COMMERCIAL_MASTER_PLAN.md CF-CE-04).
-- The organizer sets both before the circle starts; they are part of the
-- signed terms. A payment is overdue only once the grace period has passed.
-- A payment recorded after that carries a flat late fee, recorded as its own
-- `late_fee` ledger entry targeting the contribution. The fee goes into that
-- cycle's pot, so the recipient receives it; it never goes to Pay&Save. The
-- organizer may waive it with a correction entry. Expand-only.

ALTER TYPE ledger_entry_type ADD VALUE IF NOT EXISTS 'late_fee';

ALTER TABLE circles ADD COLUMN IF NOT EXISTS grace_days SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE circles ADD COLUMN IF NOT EXISTS late_fee_minor BIGINT NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'circles_grace_late_fee_check') THEN
    ALTER TABLE circles ADD CONSTRAINT circles_grace_late_fee_check CHECK (
      grace_days BETWEEN 0 AND 14
      -- whole rupees, so it splits evenly between two partners of a shared slot
      AND late_fee_minor >= 0 AND late_fee_minor % 100 = 0
      AND late_fee_minor <= contribution_minor
    );
  END IF;
END $$;

-- Same rows and columns as 0019, plus the live late fee of the payment.
-- New enum values cannot be used in the transaction that adds them, so the
-- fee type is compared as text.
CREATE OR REPLACE VIEW v_cycle_member_status AS
WITH contrib AS (
  SELECT e.cycle_id, e.subject_user_id, e.id, e.amount_minor, e.reference, e.created_at
  FROM ledger_entries e
  WHERE e.entry_type = 'contribution_recorded'
    AND NOT EXISTS (SELECT 1 FROM ledger_entries c
                    WHERE c.entry_type = 'correction' AND c.target_entry_id = e.id)
),
verified AS (
  SELECT v.target_entry_id AS contribution_id, max(v.created_at) AS verified_at
  FROM ledger_entries v WHERE v.entry_type = 'contribution_verified'
  GROUP BY v.target_entry_id
),
fee AS (
  SELECT f.target_entry_id AS contribution_id, f.id, f.amount_minor
  FROM ledger_entries f
  WHERE f.entry_type::text = 'late_fee'
    AND NOT EXISTS (SELECT 1 FROM ledger_entries w
                    WHERE w.entry_type = 'correction' AND w.target_entry_id = f.id)
)
SELECT cy.circle_id, cy.id AS cycle_id, cy.number AS cycle_number, cm.user_id,
       c.id AS contribution_id, c.reference, c.amount_minor,
       c.created_at AS recorded_at, v.verified_at,
       CASE
         WHEN v.verified_at IS NOT NULL THEN 'verified'
         WHEN c.id IS NOT NULL          THEN 'recorded'
         WHEN cy.due_date + ci.grace_days < (now() AT TIME ZONE 'Asia/Colombo')::date THEN 'overdue'
         ELSE 'due'
       END AS status,
       CASE WHEN cm.user_id = cy.payout_user_id
              OR cm.user_id IS NOT DISTINCT FROM cy.payout_partner_user_id THEN 0::bigint
            WHEN cm.half_partner_id IS NOT NULL THEN ci.contribution_minor / 2
            ELSE ci.contribution_minor * cm.slots
       END AS due_minor,
       f.id AS late_fee_entry_id,
       f.amount_minor AS late_fee_minor
FROM cycles cy
JOIN circles ci ON ci.id = cy.circle_id
JOIN circle_members cm ON cm.circle_id = cy.circle_id
     AND cm.role IN ('member', 'organizer')
     AND cm.joined_cycle <= cy.number
     AND (cm.left_cycle IS NULL OR cm.left_cycle > cy.number)
LEFT JOIN contrib  c ON c.cycle_id = cy.id AND c.subject_user_id = cm.user_id
LEFT JOIN verified v ON v.contribution_id = c.id
LEFT JOIN fee      f ON f.contribution_id = c.id
-- the receivers owe nothing this cycle; a payment they recorded before this
-- rule existed stays visible so old totals still add up
WHERE (cm.user_id IS DISTINCT FROM cy.payout_user_id
       AND cm.user_id IS DISTINCT FROM cy.payout_partner_user_id)
   OR c.id IS NOT NULL;
