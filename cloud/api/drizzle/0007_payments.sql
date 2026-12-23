CREATE SCHEMA payments;
--> statement-breakpoint
-- Every configuration change appends a row, so open payments keep the merchant and keys they started with.
CREATE TABLE payments.payment_methods (
  id uuid PRIMARY KEY,
  method_key text NOT NULL CHECK (method_key <> ''),
  version bigint NOT NULL CHECK (version > 0),
  provider text NOT NULL CHECK (provider IN ('alipay', 'wechat')),
  merchant_id text NOT NULL CHECK (merchant_id <> ''),
  key_version text,
  config_ciphertext bytea,
  enabled boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((key_version IS NULL) = (config_ciphertext IS NULL)),
  CHECK (NOT enabled OR config_ciphertext IS NOT NULL),
  UNIQUE (method_key, version),
  UNIQUE (id, provider)
);
--> statement-breakpoint
CREATE UNIQUE INDEX payment_methods_enabled ON payments.payment_methods (provider) WHERE enabled;
--> statement-breakpoint
CREATE TABLE payments.payments (
  id uuid PRIMARY KEY,
  trade_no text NOT NULL UNIQUE CHECK (trade_no ~ '^[0-9A-Za-z_-]{6,32}$'),
  account_id uuid NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('membership_order', 'credit_top_up')),
  subject_id uuid NOT NULL,
  method_id uuid NOT NULL,
  provider text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL CHECK (currency = 'CNY'),
  description text NOT NULL CHECK (description <> ''),
  status text NOT NULL DEFAULT 'creating' CHECK (status IN ('creating', 'pending', 'succeeded', 'closed', 'failed', 'refunded')),
  checkout jsonb CHECK (jsonb_typeof(checkout) = 'object'),
  provider_trade_id text,
  paid_amount_minor bigint CHECK (paid_amount_minor > 0),
  paid_at timestamptz,
  close_reason text CHECK (close_reason IN ('expired', 'cancelled', 'provider')),
  close_requested_at timestamptz,
  closed_at timestamptz,
  expires_at timestamptz NOT NULL,
  next_check_at timestamptz NOT NULL DEFAULT now(),
  check_count integer NOT NULL DEFAULT 0 CHECK (check_count >= 0),
  synced_at timestamptz,
  lease_token uuid,
  lease_until timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subject_type, subject_id),
  UNIQUE (provider, provider_trade_id),
  UNIQUE (id, provider),
  FOREIGN KEY (method_id, provider) REFERENCES payments.payment_methods (id, provider),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK (status <> 'succeeded' OR
    (provider_trade_id IS NOT NULL AND paid_amount_minor IS NOT NULL AND paid_amount_minor = amount_minor AND paid_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX payments_account_time ON payments.payments (account_id, created_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX payments_open ON payments.payments (next_check_at, id) WHERE status IN ('creating', 'pending');
--> statement-breakpoint
CREATE TABLE payments.payment_events (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL,
  provider text NOT NULL,
  -- The provider's event ID, or a digest of the trade facts when it sends none.
  event_id text NOT NULL CHECK (event_id <> ''),
  kind text NOT NULL CHECK (kind IN ('created', 'create_failed', 'notified', 'queried', 'withdrawn', 'succeeded', 'closed', 'refunded', 'mismatch')),
  source text NOT NULL CHECK (source IN ('request', 'notify', 'sync', 'scheduler', 'admin')),
  provider_state text,
  error_code text,
  detail jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (payment_id, provider) REFERENCES payments.payments (id, provider),
  UNIQUE (provider, event_id, kind)
);
--> statement-breakpoint
CREATE INDEX payment_events_payment_time ON payments.payment_events (payment_id, occurred_at, id);
--> statement-breakpoint
CREATE FUNCTION payments.reject_event_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Payment events are append-only';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER payment_events_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON payments.payment_events
  FOR EACH STATEMENT EXECUTE FUNCTION payments.reject_event_edit();
