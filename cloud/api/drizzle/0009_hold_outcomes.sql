-- outcome keeps the terminal request so retries can be compared: {usage, provider_ref} when settled, {reason} when released.
ALTER TABLE billing.billing_holds
  ADD COLUMN outcome jsonb,
  ADD COLUMN closed_at timestamptz,
  ADD CHECK ((status = 'held') = (outcome IS NULL)),
  ADD CHECK ((outcome IS NULL) = (closed_at IS NULL));
