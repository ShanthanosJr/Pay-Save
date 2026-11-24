-- C4 · Shared half slots, "half seettu" (docs/COMMERCIAL_MASTER_PLAN.md CF-CE-03).
-- Two members share one slot: each pays half a contribution every cycle,
-- and on their turn the pot is split equally between them, each confirming
-- their own half. A member who shares a slot holds only that half
-- (slots = 0). Changes relax rules, never remove what the previous release
-- reads: slots may now be 0 for a partner, a turn may belong to two people,
-- and one column is appended to the status view.

ALTER TABLE circle_members ADD COLUMN IF NOT EXISTS half_partner_id UUID REFERENCES users(id);

ALTER TABLE circle_members DROP CONSTRAINT IF EXISTS circle_members_slots_check;
ALTER TABLE circle_members ADD CONSTRAINT circle_members_slots_check CHECK (
  slots BETWEEN 0 AND 5
  -- a partner holds exactly the half: no whole slots besides it
  AND (half_partner_id IS NULL) = (slots >= 1)
  AND half_partner_id IS DISTINCT FROM user_id
);

-- Both partners of a shared turn have the same first turn.
ALTER TABLE circle_members DROP CONSTRAINT IF EXISTS circle_members_circle_id_payout_position_key;

-- The second recipient of a shared turn.
ALTER TABLE cycles ADD COLUMN IF NOT EXISTS payout_partner_user_id UUID REFERENCES users(id);

-- One confirmation per person per payout (each partner confirms their half).
CREATE UNIQUE INDEX IF NOT EXISTS ledger_entries_one_payout_confirmation_idx
  ON ledger_entries (target_entry_id, subject_user_id) WHERE entry_type = 'payout_confirmed';

-- Same rows and columns as 0018. Receivers of the cycle (either partner of a
-- shared turn) owe nothing; a partner otherwise owes half a contribution.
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
       CASE WHEN cm.user_id = cy.payout_user_id
              OR cm.user_id IS NOT DISTINCT FROM cy.payout_partner_user_id THEN 0::bigint
            WHEN cm.half_partner_id IS NOT NULL THEN ci.contribution_minor / 2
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
-- the receivers owe nothing this cycle; a payment they recorded before this
-- rule existed stays visible so old totals still add up
WHERE (cm.user_id IS DISTINCT FROM cy.payout_user_id
       AND cm.user_id IS DISTINCT FROM cy.payout_partner_user_id)
   OR c.id IS NOT NULL;
