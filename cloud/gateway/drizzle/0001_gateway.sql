CREATE DOMAIN gateway.id_v7 AS uuid
  CHECK (VALUE::text ~ '^.{14}7...-[89ab]');
--> statement-breakpoint
CREATE DOMAIN gateway.quantity AS bigint CHECK (VALUE >= 0);
--> statement-breakpoint
-- Only the CLD-API metric names and decimal int64 quantities may reach usage.
CREATE FUNCTION gateway.valid_usage(metrics jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN jsonb_typeof(metrics) = 'object' THEN NOT EXISTS (
    SELECT FROM jsonb_each_text(metrics)
    WHERE key NOT IN ('input_tokens', 'cached_tokens', 'output_tokens', 'images', 'milliseconds', 'calls')
       OR value IS NULL OR value !~ '^(0|[1-9][0-9]{0,18})$'
       OR (length(value) = 19 AND value > '9223372036854775807')
  ) ELSE false END
$$;
--> statement-breakpoint
CREATE TABLE gateway.platform_ai_channels (
  id gateway.id_v7 PRIMARY KEY,
  channel_id uuid NOT NULL,
  revision gateway.quantity NOT NULL,
  upstream text NOT NULL,
  format text NOT NULL,
  key_ciphertext bytea NOT NULL,
  key_version text NOT NULL,
  model_aliases jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(model_aliases) = 'object'),
  enabled boolean NOT NULL DEFAULT false,
  weight gateway.quantity NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel_id, revision)
);
--> statement-breakpoint
CREATE TABLE gateway.platform_ai_model_routes (
  id gateway.id_v7 PRIMARY KEY,
  model_key text NOT NULL,
  channel_id uuid NOT NULL,
  weight gateway.quantity NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (model_key, channel_id)
);
--> statement-breakpoint
CREATE TABLE gateway.ai_model_capabilities (
  id gateway.id_v7 PRIMARY KEY,
  channel_id uuid NOT NULL,
  model_key text NOT NULL,
  capabilities jsonb NOT NULL CHECK (jsonb_typeof(capabilities) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel_id, model_key)
);
--> statement-breakpoint
CREATE TABLE gateway.ai_route_protocol_stats (
  id gateway.id_v7 PRIMARY KEY,
  channel_id uuid NOT NULL,
  model_key text NOT NULL,
  protocol text NOT NULL,
  successes gateway.quantity NOT NULL DEFAULT 0,
  failures gateway.quantity NOT NULL DEFAULT 0,
  latency_ms gateway.quantity NOT NULL DEFAULT 0,
  cooldown_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel_id, model_key, protocol)
);
--> statement-breakpoint
CREATE TABLE gateway.model_provider_leases (
  id gateway.id_v7 PRIMARY KEY,
  channel_id uuid NOT NULL,
  slot gateway.quantity NOT NULL,
  holder_id uuid NOT NULL,
  lease_version gateway.quantity NOT NULL,
  lease_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel_id, slot)
);
--> statement-breakpoint
CREATE INDEX provider_lease_expiry ON gateway.model_provider_leases (lease_until);
--> statement-breakpoint
CREATE TABLE gateway.gateway_llm_calls (
  id gateway.id_v7 PRIMARY KEY,
  account_id uuid NOT NULL,
  device_id uuid NOT NULL,
  client_call_id uuid NOT NULL,
  hold_id uuid NOT NULL UNIQUE,
  model_key text NOT NULL,
  params_hash bytea NOT NULL,
  price_version text NOT NULL,
  channel_id uuid,
  channel_revision gateway.quantity,
  submission_id text,
  provider_request_id text,
  status text NOT NULL CHECK (status IN (
    'held', 'submitting', 'streaming', 'reconciling', 'succeeded', 'interrupted', 'failed'
  )),
  error_code text,
  usage jsonb CHECK (gateway.valid_usage(usage)),
  input_tokens gateway.quantity,
  cached_tokens gateway.quantity CHECK (cached_tokens <= input_tokens),
  output_tokens gateway.quantity,
  latency_ms gateway.quantity,
  settled_at timestamptz,
  next_check_at timestamptz,
  lease_until timestamptz,
  lease_version gateway.quantity NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, client_call_id),
  FOREIGN KEY (channel_id, channel_revision) REFERENCES gateway.platform_ai_channels (channel_id, revision) MATCH FULL
);
--> statement-breakpoint
CREATE INDEX llm_history ON gateway.gateway_llm_calls (account_id, created_at DESC);
--> statement-breakpoint
CREATE INDEX llm_due ON gateway.gateway_llm_calls (status, next_check_at, lease_until);
--> statement-breakpoint
CREATE TABLE gateway.gateway_tasks (
  id gateway.id_v7 PRIMARY KEY,
  account_id uuid NOT NULL,
  device_id uuid NOT NULL,
  client_task_id uuid NOT NULL,
  hold_id uuid NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('image', 'video')),
  model_key text NOT NULL,
  params_hash bytea NOT NULL,
  prompt_len gateway.quantity NOT NULL,
  price_version text NOT NULL,
  channel_id uuid,
  channel_revision gateway.quantity,
  submission_id text,
  provider_task_id text,
  status text NOT NULL CHECK (status IN (
    'held', 'submitting', 'running', 'transferring', 'reconciling', 'succeeded', 'failed', 'cancelled'
  )),
  error_code text,
  usage jsonb CHECK (gateway.valid_usage(usage)),
  cancel_requested_at timestamptz,
  output_object_keys text[] NOT NULL DEFAULT '{}',
  settled_at timestamptz,
  next_check_at timestamptz,
  lease_until timestamptz,
  lease_version gateway.quantity NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, client_task_id),
  UNIQUE (account_id, client_task_id, id),
  FOREIGN KEY (channel_id, channel_revision) REFERENCES gateway.platform_ai_channels (channel_id, revision) MATCH FULL,
  CHECK (provider_task_id IS NULL OR channel_id IS NOT NULL),
  UNIQUE (channel_id, provider_task_id)
);
--> statement-breakpoint
CREATE INDEX task_history ON gateway.gateway_tasks (account_id, created_at DESC);
--> statement-breakpoint
CREATE INDEX task_due ON gateway.gateway_tasks (status, next_check_at, lease_until);
--> statement-breakpoint
CREATE TABLE gateway.gateway_temp_objects (
  id gateway.id_v7 PRIMARY KEY,
  account_id uuid NOT NULL,
  client_task_id uuid NOT NULL,
  task_id uuid,
  purpose text NOT NULL CHECK (purpose IN ('input', 'output')),
  slot text NOT NULL,
  object_key text NOT NULL UNIQUE,
  mime text NOT NULL,
  sha256 text NOT NULL,
  bytes gateway.quantity NOT NULL,
  expires_at timestamptz NOT NULL,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (purpose = 'input' OR task_id IS NOT NULL),
  FOREIGN KEY (account_id, client_task_id, task_id) REFERENCES gateway.gateway_tasks (account_id, client_task_id, id),
  UNIQUE (account_id, client_task_id, purpose, slot)
);
--> statement-breakpoint
CREATE INDEX object_expiry ON gateway.gateway_temp_objects (expires_at) WHERE deleted_at IS NULL;
