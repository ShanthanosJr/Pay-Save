-- C4 · Default workflow and evidence pack (docs/COMMERCIAL_MASTER_PLAN.md CF-CE-11).
-- Missed → reminders → overdue (after grace) → the organizer marks a default
-- with a note: a `default_marked` ledger entry for what is owed. It is
-- withdrawn, never edited, with a correction entry (e.g. settled later).
-- An evidence pack (PDF: agreement + ledger + reminders sent) can be issued
-- for a Mediation Board or the police; each issue is recorded as an
-- `evidence_pack_issued` entry holding the PDF's SHA-256, so a printed copy
-- can be checked against the shared record. Expand-only.

ALTER TYPE ledger_entry_type ADD VALUE IF NOT EXISTS 'default_marked';
ALTER TYPE ledger_entry_type ADD VALUE IF NOT EXISTS 'evidence_pack_issued';

-- Defaults of a member, live ones first looked up by (circle, subject).
CREATE INDEX IF NOT EXISTS ledger_entries_circle_subject_idx
  ON ledger_entries (circle_id, subject_user_id);
