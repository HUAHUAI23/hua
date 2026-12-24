-- The private key is sealed with a deployment key named by key_version.
-- A key without active_from is staged: clients may already trust it, but it signs nothing.
CREATE TABLE growth.entitlement_signing_keys (
  kid text PRIMARY KEY CHECK (kid <> ''),
  public_key text NOT NULL CHECK (public_key <> ''),
  key_version text NOT NULL CHECK (key_version <> ''),
  private_key_encrypted bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  active_from timestamptz,
  retired_at timestamptz,
  CHECK (retired_at IS NULL OR (active_from IS NOT NULL AND retired_at >= active_from))
);
--> statement-breakpoint
CREATE UNIQUE INDEX entitlement_signing_keys_active ON growth.entitlement_signing_keys ((true))
  WHERE active_from IS NOT NULL AND retired_at IS NULL;
--> statement-breakpoint
-- The entitlements last announced for an account. Version 0 has not been announced.
CREATE TABLE growth.entitlement_states (
  account_id uuid PRIMARY KEY,
  version bigint NOT NULL CHECK (version >= 0),
  period_id uuid,
  space_quota_bytes bigint NOT NULL CHECK (space_quota_bytes >= 0),
  next_change_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX entitlement_states_due ON growth.entitlement_states (next_change_at, account_id) WHERE next_change_at IS NOT NULL;
--> statement-breakpoint
-- Existing grants are due at once, so the first sync announces them and schedules their expiry.
INSERT INTO growth.entitlement_states (account_id, version, space_quota_bytes, next_change_at)
SELECT account_id, 0, 0, now() FROM growth.membership_periods WHERE ends_at > now()
UNION
SELECT account_id, 0, 0, now() FROM growth.account_addons WHERE ends_at > now();
