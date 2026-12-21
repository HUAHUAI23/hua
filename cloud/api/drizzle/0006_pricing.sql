CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
CREATE TABLE billing.pricing_rules (
  id uuid PRIMARY KEY,
  rule_key text NOT NULL CHECK (rule_key <> ''),
  version bigint NOT NULL CHECK (version > 0),
  revision bigint NOT NULL UNIQUE CHECK (revision > 0),
  superseded boolean NOT NULL DEFAULT false,
  model_key text NOT NULL CHECK (model_key <> ''),
  provider text NOT NULL CHECK (provider <> ''),
  task_kind text NOT NULL,
  tier text NOT NULL CHECK (tier <> ''),
  metric text NOT NULL,
  unit bigint NOT NULL CHECK (unit > 0),
  unit_price bigint NOT NULL CHECK (unit_price >= 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  CHECK (ends_at IS NULL OR ends_at > starts_at),
  CHECK ((task_kind = 'llm' AND metric IN ('input_tokens', 'cached_tokens', 'output_tokens'))
      OR (task_kind = 'image' AND metric = 'images')
      OR (task_kind = 'video' AND metric = 'milliseconds')
      OR (task_kind = 'call' AND metric = 'calls')),
  UNIQUE (rule_key, version),
  EXCLUDE USING gist (
    model_key WITH =, provider WITH =, task_kind WITH =, tier WITH =, metric WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (NOT superseded)
);
--> statement-breakpoint
CREATE UNIQUE INDEX pricing_current_key ON billing.pricing_rules (rule_key) WHERE NOT superseded;
