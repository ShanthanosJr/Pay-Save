-- C4 · More than one slot per person (docs/COMMERCIAL_MASTER_PLAN.md CF-CE-03).
-- A member may hold up to 5 slots. Each slot is one turn and one
-- contribution per cycle, paid as one payment of unit × slots. In a cycle
-- the member receives, none of their slots pays: nobody pays themself, so
-- their pot is unit × (all slots − their slots). Expand-only: one column with
-- a default of 1 (every existing member keeps exactly one slot) and one
-- column appended to the status view.

ALTER TABLE circle_members ADD COLUMN IF NOT EXISTS slots SMALLINT NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'circle_members_slots_check') THEN
    ALTER TABLE circle_members ADD CONSTRAINT circle_members_slots_check
      CHECK (slots BETWEEN 1 AND 5);
  END IF;
END $$;

-- Same rows and columns as 0009, plus what the member owes this cycle.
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
)
SELECT cy.circle_id, cy.id AS cycle_id, cy.number AS cycle_number, cm.user_id,
       c.id AS contribution_id, c.reference, c.amount_minor,
       c.created_at AS recorded_at, v.verified_at,
       CASE
         WHEN v.verified_at IS NOT NULL THEN 'verified'
         WHEN c.id IS NOT NULL          THEN 'recorded'
         WHEN cy.due_date < (now() AT TIME ZONE 'Asia/Colombo')::date THEN 'overdue'
         ELSE 'due'
       END AS status,
       CASE WHEN cm.user_id = cy.payout_user_id THEN 0::bigint
            ELSE ci.contribution_minor * cm.slots
       END AS due_minor
FROM cycles cy
JOIN circles ci ON ci.id = cy.circle_id
JOIN circle_members cm ON cm.circle_id = cy.circle_id
     AND cm.role IN ('member', 'organizer')
     AND cm.joined_cycle <= cy.number
     AND (cm.left_cycle IS NULL OR cm.left_cycle > cy.number)
LEFT JOIN contrib  c ON c.cycle_id = cy.id AND c.subject_user_id = cm.user_id
LEFT JOIN verified v ON v.contribution_id = c.id
-- the receiver owes nothing this cycle; a payment they recorded before this
-- rule existed stays visible so old totals still add up
WHERE cm.user_id IS DISTINCT FROM cy.payout_user_id OR c.id IS NOT NULL;
