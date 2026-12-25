-- The months of a period whose credits the worker has posted, and when it next looks at the period.
-- A retry moves grant_due_at; each month's scheduled time still follows from starts_at.
ALTER TABLE growth.membership_periods
  ADD COLUMN granted_months integer NOT NULL DEFAULT 0 CHECK (granted_months >= 0),
  ADD COLUMN grant_due_at timestamptz,
  ADD COLUMN grant_attempts integer NOT NULL DEFAULT 0 CHECK (grant_attempts >= 0),
  ADD COLUMN grant_error_code text;
--> statement-breakpoint
-- The ledger skips months it already holds, so existing periods start from their first month.
UPDATE growth.membership_periods SET grant_due_at = starts_at
WHERE (snapshot->'quotas'->>'monthly_credits')::numeric > 0;
--> statement-breakpoint
CREATE INDEX membership_periods_grant_due ON growth.membership_periods (grant_due_at, id) WHERE grant_due_at IS NOT NULL;
--> statement-breakpoint
ALTER TABLE growth.entitlement_states
  ADD COLUMN sync_retry_at timestamptz,
  ADD COLUMN sync_attempts integer NOT NULL DEFAULT 0 CHECK (sync_attempts >= 0),
  ADD COLUMN sync_error_code text;
