-- spec holds the parameter values a price applies to, for example {"resolution": "1080p"}.
-- Existing rules keep an empty spec, which prices every specification of the model.
ALTER TABLE billing.pricing_rules
  ADD COLUMN spec jsonb NOT NULL DEFAULT '{}',
  ADD CHECK (jsonb_typeof(spec) = 'object'),
  ADD CHECK (spec = '{}' OR task_kind IN ('image', 'video')),
  DROP CONSTRAINT pricing_rules_model_key_provider_task_kind_tier_metric_tst_excl,
  ADD CONSTRAINT pricing_rules_window_excl EXCLUDE USING gist (
    model_key WITH =, provider WITH =, task_kind WITH =, tier WITH =, metric WITH =, (spec::text) WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (NOT superseded);
