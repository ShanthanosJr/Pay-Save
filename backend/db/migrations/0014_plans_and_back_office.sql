-- C3 · Back office & monetisation, part 1 (docs/COMMERCIAL_MASTER_PLAN.md §7.1, §8 C3)
-- Plans and entitlements, promo codes, organizer SMS quota, staff accounts
-- and the staff audit log. Payments for Pay&Save's own fees come in part 2;
-- Pay&Save never charges a share of any pot.

-- ---------- plans ----------
-- Limits live in the table, not in code, so prices and quotas can change
-- after the organizer interviews without a release. NULL = unlimited.
CREATE TABLE IF NOT EXISTS plans (
  code                    TEXT PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,29}$'),
  name                    TEXT NOT NULL,
  rank                    SMALLINT NOT NULL UNIQUE,          -- higher wins when several apply
  max_active_circles      INT CHECK (max_active_circles > 0),  -- circles the person organizes, draft or running
  max_members_per_circle  INT CHECK (max_members_per_circle >= 2),
  sms_per_month           INT NOT NULL CHECK (sms_per_month >= 0),
  reports                 BOOLEAN NOT NULL DEFAULT false,     -- CSV/PDF circle reports
  bulk_cash               BOOLEAN NOT NULL DEFAULT false,
  badge                   BOOLEAN NOT NULL DEFAULT false,     -- "Pro organizer" badge
  price_month_minor       BIGINT CHECK (price_month_minor >= 0),
  price_year_minor        BIGINT CHECK (price_year_minor >= 0),
  active                  BOOLEAN NOT NULL DEFAULT true,
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO plans (code, name, rank, max_active_circles, max_members_per_circle, sms_per_month,
                   reports, bulk_cash, badge, price_month_minor, price_year_minor)
VALUES ('free', 'Free', 0, 2, 12, 20, false, false, false, 0, 0),
       ('pro', 'Organizer Pro', 10, NULL, NULL, 200, true, true, true, 49000, 490000)
ON CONFLICT (code) DO NOTHING;

-- One row per period someone holds a paid plan, however they got it.
-- Rows are never deleted; a refund or a staff revoke sets ended_at.
CREATE TABLE IF NOT EXISTS plan_grants (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_code   TEXT NOT NULL REFERENCES plans(code),
  source      TEXT NOT NULL CHECK (source IN ('promo', 'staff', 'payment')),
  source_ref  TEXT,                                   -- promo code id, staff id, payment id
  starts_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at     TIMESTAMPTZ NOT NULL,
  ended_at    TIMESTAMPTZ,                            -- cut short (refund, revoke)
  end_reason  TEXT CHECK (char_length(end_reason) <= 300),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS plan_grants_user_idx ON plan_grants (user_id, ends_at DESC);

-- ---------- promo codes ----------
CREATE TABLE IF NOT EXISTS promo_codes (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code             TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{4,20}$'),
  plan_code        TEXT NOT NULL REFERENCES plans(code),
  days             INT NOT NULL CHECK (days BETWEEN 1 AND 730),
  max_redemptions  INT CHECK (max_redemptions > 0),   -- NULL = unlimited
  redeemed_count   INT NOT NULL DEFAULT 0,
  expires_at       TIMESTAMPTZ,
  note             TEXT CHECK (char_length(note) <= 300),
  created_by       UUID,                               -- staff_accounts(id), FK below
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  disabled_at      TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS promo_redemptions (
  promo_id     UUID NOT NULL REFERENCES promo_codes(id),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  grant_id     UUID NOT NULL REFERENCES plan_grants(id),
  redeemed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (promo_id, user_id)                      -- once per person
);

-- ---------- SMS quota ----------
-- Reminder texts are charged to the circle's organizer, per calendar month in Sri Lanka.
CREATE TABLE IF NOT EXISTS sms_usage (
  user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month    DATE NOT NULL CHECK (extract(day FROM month) = 1),
  sent     INT NOT NULL DEFAULT 0,
  skipped  INT NOT NULL DEFAULT 0,                     -- over quota: push and in-app only
  PRIMARY KEY (user_id, month)
);

-- ---------- staff (back office) ----------
-- Staff are not app users: separate accounts, password + TOTP, short sessions.
CREATE TABLE IF NOT EXISTS staff_accounts (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email              TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  name               TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  role               TEXT NOT NULL CHECK (role IN ('support', 'reviewer', 'admin')),
  password_hash      TEXT NOT NULL,
  totp_secret_enc    BYTEA NOT NULL,                   -- AES-GCM, like other PII
  totp_last_step     BIGINT NOT NULL DEFAULT 0,        -- stops a code being used twice
  failed_logins      SMALLINT NOT NULL DEFAULT 0,
  locked_until       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at      TIMESTAMPTZ,
  disabled_at        TIMESTAMPTZ
);

-- Every staff read or change of personal data (CNFR-10). Append-only.
CREATE TABLE IF NOT EXISTS admin_access_log (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id     UUID NOT NULL REFERENCES staff_accounts(id),
  action       TEXT NOT NULL CHECK (action ~ '^[a-z][a-z0-9_.]{2,60}$'),
  target_type  TEXT CHECK (target_type IN ('user', 'circle', 'kyc_check', 'report', 'promo', 'grant', 'staff')),
  target_id    TEXT,
  reason       TEXT CHECK (char_length(reason) <= 500),
  request_id   TEXT,
  at           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS admin_access_log_target_idx ON admin_access_log (target_type, target_id, at DESC);
CREATE INDEX IF NOT EXISTS admin_access_log_staff_idx ON admin_access_log (staff_id, at DESC);

CREATE OR REPLACE FUNCTION admin_access_log_forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'admin_access_log is append-only';
END $$;
DROP TRIGGER IF EXISTS admin_access_log_no_update ON admin_access_log;
CREATE TRIGGER admin_access_log_no_update BEFORE UPDATE OR DELETE ON admin_access_log
  FOR EACH ROW EXECUTE FUNCTION admin_access_log_forbid_change();

ALTER TABLE promo_codes DROP CONSTRAINT IF EXISTS promo_codes_created_by_fkey;
ALTER TABLE promo_codes ADD CONSTRAINT promo_codes_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES staff_accounts(id);

-- C1 left room for a staff reviewer as an app user; staff are their own accounts now.
ALTER TABLE kyc_checks ADD COLUMN IF NOT EXISTS reviewed_by_staff UUID REFERENCES staff_accounts(id);
ALTER TABLE kyc_checks ADD COLUMN IF NOT EXISTS review_note TEXT CHECK (char_length(review_note) <= 500);
ALTER TABLE banned_identities ADD COLUMN IF NOT EXISTS banned_by_staff UUID REFERENCES staff_accounts(id);
ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS handled_by_staff UUID REFERENCES staff_accounts(id);
ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS handled_at TIMESTAMPTZ;
ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS resolution TEXT CHECK (char_length(resolution) <= 500);

-- Off until billing ships; staff switch it on (and can roll it out gradually).
INSERT INTO feature_flags (key, enabled, rollout_percent, description)
VALUES ('plan_limits', false, 100, 'Enforce Free plan limits on organizers (C3)')
ON CONFLICT (key) DO NOTHING;
