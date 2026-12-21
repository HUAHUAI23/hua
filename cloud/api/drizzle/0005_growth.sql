CREATE SCHEMA growth;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
-- Each plan version pins its own benefits, including when several plans share a tier.
CREATE TABLE growth.membership_tiers (
  id uuid PRIMARY KEY,
  product_key text NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  tier_key text NOT NULL CHECK (tier_key <> ''),
  features_json jsonb NOT NULL CHECK (jsonb_typeof(features_json) = 'array'),
  monthly_credits bigint NOT NULL CHECK (monthly_credits >= 0),
  concurrency bigint NOT NULL CHECK (concurrency >= 0),
  bytes bigint NOT NULL CHECK (bytes >= 0),
  UNIQUE (product_key, version)
);
--> statement-breakpoint
CREATE TABLE growth.membership_plans (
  id uuid PRIMARY KEY,
  product_key text NOT NULL CHECK (product_key <> ''),
  version bigint NOT NULL CHECK (version > 0),
  period_months bigint NOT NULL CHECK (period_months > 0),
  price_minor bigint NOT NULL CHECK (price_minor > 0),
  currency text NOT NULL CHECK (currency = 'CNY'),
  method_ids jsonb NOT NULL CHECK (jsonb_typeof(method_ids) = 'array' AND jsonb_array_length(method_ids) > 0),
  status text NOT NULL CHECK (status IN ('enabled', 'disabled')),
  UNIQUE (product_key, version),
  FOREIGN KEY (product_key, version) REFERENCES growth.membership_tiers(product_key, version)
);
--> statement-breakpoint
CREATE TABLE growth.addon_products (
  id uuid PRIMARY KEY,
  product_key text NOT NULL CHECK (product_key <> ''),
  version bigint NOT NULL CHECK (version > 0),
  period_months bigint NOT NULL CHECK (period_months > 0),
  bytes bigint NOT NULL CHECK (bytes > 0),
  price_minor bigint NOT NULL CHECK (price_minor > 0),
  currency text NOT NULL CHECK (currency = 'CNY'),
  method_ids jsonb NOT NULL CHECK (jsonb_typeof(method_ids) = 'array' AND jsonb_array_length(method_ids) > 0),
  status text NOT NULL CHECK (status IN ('enabled', 'disabled')),
  UNIQUE (product_key, version)
);
--> statement-breakpoint
CREATE TABLE growth.membership_periods (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  tier_id uuid NOT NULL REFERENCES growth.membership_tiers(id),
  source text NOT NULL CHECK (source <> ''),
  source_id uuid NOT NULL,
  order_id uuid UNIQUE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  CHECK (source <> 'order' OR (order_id IS NOT NULL AND order_id = source_id)),
  UNIQUE (source, source_id),
  EXCLUDE USING gist (account_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
);
--> statement-breakpoint
CREATE TABLE growth.account_addons (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  product_id uuid NOT NULL REFERENCES growth.addon_products(id),
  source text NOT NULL CHECK (source <> ''),
  source_id uuid NOT NULL,
  order_id uuid UNIQUE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  CHECK (source <> 'order' OR (order_id IS NOT NULL AND order_id = source_id)),
  UNIQUE (source, source_id)
);
--> statement-breakpoint
CREATE INDEX membership_periods_account_time ON growth.membership_periods (account_id, starts_at, ends_at);
--> statement-breakpoint
CREATE INDEX account_addons_account_time ON growth.account_addons (account_id, starts_at, ends_at);
--> statement-breakpoint
CREATE INDEX membership_periods_start ON growth.membership_periods (starts_at, account_id);
--> statement-breakpoint
CREATE INDEX membership_periods_end ON growth.membership_periods (ends_at, account_id);
--> statement-breakpoint
CREATE INDEX account_addons_start ON growth.account_addons (starts_at, account_id);
--> statement-breakpoint
CREATE INDEX account_addons_end ON growth.account_addons (ends_at, account_id);
