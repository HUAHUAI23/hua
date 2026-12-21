CREATE SCHEMA billing;
--> statement-breakpoint
CREATE TABLE billing.credit_balances (
  account_id uuid PRIMARY KEY REFERENCES identity.accounts(id),
  balance bigint NOT NULL DEFAULT 0 CHECK (balance >= 0),
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0)
);
--> statement-breakpoint
CREATE TABLE billing.billing_top_ups (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES identity.accounts(id),
  product_id text NOT NULL,
  snapshot jsonb NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'cancel_requested', 'paid', 'cancelled', 'closed')),
  grant_status text NOT NULL DEFAULT 'pending' CHECK (grant_status IN ('pending', 'granted', 'failed')),
  idempotency_key text NOT NULL,
  request_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  UNIQUE (account_id, idempotency_key)
);
--> statement-breakpoint
CREATE INDEX top_ups_account_time ON billing.billing_top_ups (account_id, created_at DESC, id DESC);
--> statement-breakpoint
CREATE TABLE billing.billing_holds (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES billing.credit_balances(account_id),
  call_kind text NOT NULL CHECK (call_kind IN ('llm', 'media')),
  call_id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount >= 0),
  request jsonb NOT NULL,
  rules_snapshot jsonb NOT NULL,
  status text NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'settled', 'released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  UNIQUE (account_id, call_kind, call_id)
);
--> statement-breakpoint
CREATE INDEX holds_expiry ON billing.billing_holds (status, expires_at);
--> statement-breakpoint
CREATE INDEX holds_account_held ON billing.billing_holds (account_id) WHERE status = 'held';
--> statement-breakpoint
CREATE TABLE billing.billing_transactions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES billing.credit_balances(account_id),
  type text NOT NULL CHECK (type IN ('grant', 'settle')),
  ref_kind text NOT NULL,
  ref_id uuid NOT NULL,
  month_index integer NOT NULL DEFAULT 0,
  delta bigint NOT NULL,
  balance_after bigint NOT NULL CHECK (balance_after >= 0),
  model text,
  provider text,
  task_kind text,
  usage jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(usage) = 'array'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((type = 'grant' AND delta >= 0 AND
            ((ref_kind = 'top_up' AND month_index = 0) OR (ref_kind = 'monthly' AND month_index > 0)))
      OR (type = 'settle' AND delta <= 0 AND ref_kind IN ('llm', 'media') AND month_index = 0)),
  UNIQUE (account_id, type, ref_kind, ref_id, month_index)
);
--> statement-breakpoint
CREATE INDEX transactions_account_time ON billing.billing_transactions (account_id, occurred_at DESC, id DESC);
--> statement-breakpoint
CREATE FUNCTION billing.reject_transaction_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Billing transactions are append-only';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER transactions_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON billing.billing_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION billing.reject_transaction_edit();
--> statement-breakpoint
CREATE TABLE billing.account_quota_usage (
  account_id uuid NOT NULL REFERENCES billing.credit_balances(account_id),
  month_start date NOT NULL CHECK (extract(day FROM month_start) = 1),
  metric text NOT NULL CHECK (metric IN ('input_tokens', 'cached_tokens', 'output_tokens', 'images', 'milliseconds', 'calls')),
  quantity bigint NOT NULL CHECK (quantity >= 0),
  credits bigint NOT NULL CHECK (credits >= 0),
  PRIMARY KEY (account_id, month_start, metric)
);
