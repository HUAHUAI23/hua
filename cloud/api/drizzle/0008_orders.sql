-- Membership and add-on orders. Credit top-ups keep the same columns in billing.billing_top_ups.
CREATE TABLE growth.membership_orders (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  product_id text NOT NULL CHECK (product_id <> ''),
  snapshot jsonb NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'cancel_requested', 'paid', 'cancelled', 'closed')),
  grant_status text NOT NULL DEFAULT 'pending' CHECK (grant_status IN ('pending', 'granted', 'failed')),
  idempotency_key text NOT NULL,
  request_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK (coalesce(snapshot->>'kind', '') IN ('membership', 'space_addon')),
  UNIQUE (account_id, idempotency_key)
);
--> statement-breakpoint
CREATE INDEX membership_orders_account_time ON growth.membership_orders (account_id, created_at DESC, id DESC);
--> statement-breakpoint
-- Two open memberships could buy different tiers. Add-ons stack, so they are not limited.
CREATE UNIQUE INDEX membership_orders_open ON growth.membership_orders (account_id)
  WHERE snapshot->>'kind' = 'membership' AND status IN ('pending', 'cancel_requested');
