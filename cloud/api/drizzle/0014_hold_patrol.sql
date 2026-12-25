-- The worker's patrol of open holds. It first looks at a hold once expires_at has passed; patrol_at
-- delays the next look, and review_reason queues the hold for an operator while it stays held.
ALTER TABLE billing.billing_holds
  ADD COLUMN patrol_at timestamptz,
  ADD COLUMN patrol_version bigint NOT NULL DEFAULT 0,
  ADD COLUMN review_reason text CHECK (review_reason IN ('unverified', 'check_failed', 'over_deadline'));
