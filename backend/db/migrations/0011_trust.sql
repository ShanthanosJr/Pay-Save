-- C1 · Trust foundation (docs/COMMERCIAL_MASTER_PLAN.md §5, §8 C1)
-- Identity tiers, signed circle agreements, payout confirmation,
-- payout-detail change protection, reports, bans and account deletion.

-- New ledger facts. (ADD VALUE cannot be used in the same transaction,
-- so nothing below references them.)
ALTER TYPE ledger_entry_type ADD VALUE IF NOT EXISTS 'agreement_signed';
ALTER TYPE ledger_entry_type ADD VALUE IF NOT EXISTS 'payout_confirmed';

-- ---------- identity ----------
-- birth_date comes from the NIC, never from the person.
-- kyc_tier: 0 = phone verified, 1 = NIC photo + selfie matched, 2 = bank / national e-KYC.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS birth_date      DATE,
  ADD COLUMN IF NOT EXISTS kyc_tier        SMALLINT NOT NULL DEFAULT 0 CHECK (kyc_tier BETWEEN 0 AND 2),
  ADD COLUMN IF NOT EXISTS kyc_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS suspended_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_at      TIMESTAMPTZ;

-- One row per verification attempt. Pay&Save keeps the decision, never the photos.
CREATE TABLE IF NOT EXISTS kyc_checks (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tier             SMALLINT NOT NULL CHECK (tier BETWEEN 1 AND 2),
  provider         TEXT NOT NULL,
  provider_ref     TEXT,
  status           TEXT NOT NULL CHECK (status IN ('approved', 'rejected', 'needs_review')),
  -- reasons, e.g. {'nic_mismatch','liveness_failed'}; empty when approved
  reasons          TEXT[] NOT NULL DEFAULT '{}',
  nic_matches      BOOLEAN,
  name_matches     BOOLEAN,
  liveness_passed  BOOLEAN,
  face_match_bp    INT CHECK (face_match_bp BETWEEN 0 AND 10000),   -- basis points, 9000 = 90%
  created_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  decided_at       TIMESTAMPTZ,
  decided_by       UUID REFERENCES users(id)                          -- staff reviewer (C3), null = automatic
);
CREATE INDEX IF NOT EXISTS kyc_checks_user_idx ON kyc_checks (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS kyc_checks_review_idx ON kyc_checks (created_at) WHERE status = 'needs_review';

-- A banned identity cannot come back with a new phone or email.
CREATE TABLE IF NOT EXISTS banned_identities (
  nic_hash   TEXT PRIMARY KEY,
  user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  reason     TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  banned_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  banned_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- reports ----------
CREATE TABLE IF NOT EXISTS user_reports (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id   UUID REFERENCES users(id) ON DELETE CASCADE,
  target_circle_id UUID REFERENCES circles(id) ON DELETE CASCADE,
  reason           TEXT NOT NULL CHECK (reason IN
                     ('scam', 'pay_outside', 'impersonation', 'pyramid', 'harassment', 'other')),
  details          TEXT CHECK (char_length(details) <= 1000),
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((target_user_id IS NULL) <> (target_circle_id IS NULL)),
  CHECK (target_user_id IS DISTINCT FROM reporter_id)
);
-- one open report per reporter and target
CREATE UNIQUE INDEX IF NOT EXISTS user_reports_open_user_idx
  ON user_reports (reporter_id, target_user_id) WHERE status = 'open' AND target_user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS user_reports_open_circle_idx
  ON user_reports (reporter_id, target_circle_id) WHERE status = 'open' AND target_circle_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_reports_queue_idx ON user_reports (created_at) WHERE status = 'open';

-- ---------- payout-detail change protection ----------
-- Every time a member adds a way to be paid to a running circle. Payers are
-- warned for a cooling period, because "pay my new account" is the classic scam.
CREATE TABLE IF NOT EXISTS payout_share_changes (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  circle_id          UUID NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  previous_summaries TEXT[] NOT NULL,
  added_summaries    TEXT[] NOT NULL,
  changed_at         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS payout_share_changes_member_idx
  ON payout_share_changes (circle_id, user_id, changed_at DESC);
