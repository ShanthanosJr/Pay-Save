-- C4 · Turn swap (docs/COMMERCIAL_MASTER_PLAN.md CF-CE-05).
-- A member asks to trade one of their open turns for another member's open
-- turn. The other member consents, then the organizer approves (when the
-- organizer is one of the two, both consenting is enough). Only then do the
-- two cycles trade recipients, recorded in the ledger as `turn_swapped`.
-- Turns with payments already recorded, and shared half-slot turns, cannot
-- be swapped. Expand-only.

ALTER TYPE ledger_entry_type ADD VALUE IF NOT EXISTS 'turn_swapped';

CREATE TABLE IF NOT EXISTS turn_swaps (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  circle_id      UUID NOT NULL REFERENCES circles(id),
  requested_by   UUID NOT NULL REFERENCES users(id),
  from_cycle_id  UUID NOT NULL REFERENCES cycles(id) ON DELETE CASCADE,  -- the requester's turn
  to_user_id     UUID NOT NULL REFERENCES users(id),
  to_cycle_id    UUID NOT NULL REFERENCES cycles(id) ON DELETE CASCADE,  -- the turn they ask for
  status         TEXT NOT NULL DEFAULT 'requested'
                   CHECK (status IN ('requested', 'accepted', 'approved', 'declined', 'rejected', 'cancelled')),
  note           TEXT CHECK (char_length(note) <= 200),                 -- reason for a decline or rejection
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  responded_at   TIMESTAMPTZ,                                           -- the other member accepted or declined
  decided_at     TIMESTAMPTZ,                                           -- approved, rejected or cancelled
  decided_by     UUID REFERENCES users(id),
  CHECK (requested_by <> to_user_id),
  CHECK (from_cycle_id <> to_cycle_id)
);
CREATE INDEX IF NOT EXISTS turn_swaps_open_idx
  ON turn_swaps (circle_id) WHERE status IN ('requested', 'accepted');
