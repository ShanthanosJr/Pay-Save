-- C3 · Billing for Pay&Save's own fees (ADR-0005, CF-PY-05).
-- Organizers buy Organizer Pro through a hosted gateway checkout. Nothing
-- here ever carries circle money: no contribution, pot or payout.

-- One purchase. A paid order becomes a plan_grants row (source 'payment').
CREATE TABLE IF NOT EXISTS billing_orders (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),  -- the gateway's order_id
  user_id              UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_code            TEXT NOT NULL REFERENCES plans(code),
  period               TEXT NOT NULL CHECK (period IN ('month', 'year')),
  amount_minor         BIGINT NOT NULL CHECK (amount_minor > 0),
  currency             TEXT NOT NULL DEFAULT 'LKR' CHECK (currency = 'LKR'),
  provider             TEXT NOT NULL CHECK (provider IN ('payhere')),
  status               TEXT NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'paid', 'failed', 'cancelled', 'chargedback')),
  provider_payment_id  TEXT UNIQUE,                 -- idempotency: one payment, one grant
  payment_method       TEXT CHECK (char_length(payment_method) <= 30),   -- VISA, MASTER, EZCASH…
  grant_id             UUID REFERENCES plan_grants(id),
  -- receipt number, given when paid: PS-2026-000001
  receipt_no           TEXT UNIQUE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at              TIMESTAMPTZ,
  CHECK ((status IN ('paid', 'chargedback')) = (paid_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS billing_orders_user_idx ON billing_orders (user_id, created_at DESC);
CREATE SEQUENCE IF NOT EXISTS billing_receipt_seq;

-- Every gateway notification as received (card fields removed), verified or
-- not. Append-only, like the ledger: the evidence for any money question.
CREATE TABLE IF NOT EXISTS billing_events (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider     TEXT NOT NULL,
  order_id     TEXT,
  payment_id   TEXT,
  status_code  TEXT,
  verified     BOOLEAN NOT NULL,
  outcome      TEXT NOT NULL CHECK (char_length(outcome) <= 60),  -- what we did with it
  payload      JSONB NOT NULL,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS billing_events_order_idx ON billing_events (order_id, received_at);

CREATE OR REPLACE FUNCTION billing_events_forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'billing_events is append-only';
END $$;
DROP TRIGGER IF EXISTS billing_events_no_update ON billing_events;
CREATE TRIGGER billing_events_no_update BEFORE UPDATE OR DELETE ON billing_events
  FOR EACH ROW EXECUTE FUNCTION billing_events_forbid_change();

-- The in-app "buy" buttons stay hidden until the app-store billing position
-- is settled (ADR-0005). Staff switch it on, optionally for a share of people.
INSERT INTO feature_flags (key, enabled, rollout_percent, description)
VALUES ('billing_in_app', false, 100, 'Show Organizer Pro purchase in the app (C3)')
ON CONFLICT (key) DO NOTHING;
