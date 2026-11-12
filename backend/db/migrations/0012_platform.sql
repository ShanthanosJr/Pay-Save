-- C2 · Production platform (docs/COMMERCIAL_MASTER_PLAN.md §8 C2)
-- Push notifications, remote config and feature flags, in-app support,
-- and privacy-respecting product analytics.

-- ---------- push ----------
-- One row per app install that can receive push (FCM token; APNs goes through FCM).
CREATE TABLE IF NOT EXISTS push_devices (
  token        TEXT PRIMARY KEY CHECK (char_length(token) BETWEEN 10 AND 4096),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform     TEXT NOT NULL CHECK (platform IN ('android', 'ios', 'web')),
  app_version  TEXT CHECK (char_length(app_version) <= 32),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- set when FCM says the token is dead, or the person signs out on that phone
  disabled_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS push_devices_user_idx ON push_devices (user_id) WHERE disabled_at IS NULL;

-- Transactional outbox: written in the same transaction as the action, so a
-- rolled-back action never pushes; a worker sends committed rows.
CREATE TABLE IF NOT EXISTS push_outbox (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  circle_id   UUID REFERENCES circles(id) ON DELETE CASCADE,
  payload     JSONB NOT NULL DEFAULT '{}',
  state       TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'skipped', 'failed')),
  attempts    SMALLINT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  sent_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS push_outbox_pending_idx ON push_outbox (id) WHERE state = 'pending';

-- ---------- remote config ----------
-- Switch features on or off, or for a share of people, without a release.
CREATE TABLE IF NOT EXISTS feature_flags (
  key             TEXT PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  enabled         BOOLEAN NOT NULL DEFAULT false,
  rollout_percent SMALLINT NOT NULL DEFAULT 100 CHECK (rollout_percent BETWEEN 0 AND 100),
  description     TEXT CHECK (char_length(description) <= 300),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Small settings read by every app on start: minimum version, status banner, support contacts.
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO app_settings (key, value) VALUES
  ('min_supported_version', '{"android": "1.0.0", "ios": "1.0.0", "web": "1.0.0"}'),
  ('latest_version',        '{"android": "1.0.0", "ios": "1.0.0", "web": "1.0.0"}'),
  -- {"level": "info"|"warning", "en": "...", "si": "...", "ta": "..."} or null
  ('status_banner',         'null'),
  -- where "Update now" sends people; null hides the button for that platform
  ('store_urls',            '{"android": "https://play.google.com/store/apps/details?id=lk.payandsave.pay_and_save", "ios": null, "web": null}')
ON CONFLICT (key) DO NOTHING;

-- ---------- support ----------
CREATE TABLE IF NOT EXISTS support_tickets (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference   TEXT NOT NULL UNIQUE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category    TEXT NOT NULL CHECK (category IN ('payment', 'circle', 'account', 'safety', 'app_problem', 'other')),
  message     TEXT NOT NULL CHECK (char_length(message) BETWEEN 10 AND 2000),
  circle_id   UUID REFERENCES circles(id) ON DELETE SET NULL,
  platform    TEXT CHECK (platform IN ('android', 'ios', 'web')),
  app_version TEXT CHECK (char_length(app_version) <= 32),
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
  reply       TEXT CHECK (char_length(reply) <= 2000),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE SEQUENCE IF NOT EXISTS support_ticket_seq START 1001;
CREATE INDEX IF NOT EXISTS support_tickets_user_idx ON support_tickets (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS support_tickets_queue_idx ON support_tickets (created_at) WHERE status = 'open';

-- ---------- analytics ----------
-- No personal data: `actor` is a keyed hash of the user id (not reversible
-- without the server key), props are short primitives, rows expire after 13 months.
CREATE TABLE IF NOT EXISTS analytics_events (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{1,47}$'),
  actor       TEXT NOT NULL CHECK (char_length(actor) = 64),
  session_id  UUID NOT NULL,
  platform    TEXT NOT NULL CHECK (platform IN ('android', 'ios', 'web')),
  app_version TEXT CHECK (char_length(app_version) <= 32),
  props       JSONB NOT NULL DEFAULT '{}' CHECK (pg_column_size(props) <= 2048),
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS analytics_events_name_idx ON analytics_events (name, occurred_at);
CREATE INDEX IF NOT EXISTS analytics_events_received_idx ON analytics_events (received_at);
