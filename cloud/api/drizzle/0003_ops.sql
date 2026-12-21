CREATE SCHEMA ops;
--> statement-breakpoint
CREATE TABLE ops.platform_settings (
  id uuid PRIMARY KEY,
  setting_key text NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  value jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (setting_key, version)
);
--> statement-breakpoint
CREATE TABLE ops.admin_audit_events (
  id uuid PRIMARY KEY,
  actor_id uuid,
  operation text NOT NULL,
  target text,
  version bigint CHECK (version > 0),
  client_version text,
  status integer NOT NULL CHECK (status BETWEEN 200 AND 599),
  fields jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX admin_audit_actor_time ON ops.admin_audit_events (actor_id, created_at DESC);
--> statement-breakpoint
CREATE TABLE ops.idempotency_keys (
  id uuid PRIMARY KEY,
  subject_id uuid NOT NULL,
  operation text NOT NULL,
  key_hash text NOT NULL,
  request_hash text NOT NULL,
  result_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subject_id, operation, key_hash)
);
--> statement-breakpoint
CREATE TABLE ops.domain_events (
  event_id uuid PRIMARY KEY,
  account_id uuid,
  version bigint CHECK (version > 0),
  payload jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  retry_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_until timestamptz,
  last_error_code text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'alert_pending', 'failed')),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK (status IN ('pending', 'alert_pending') OR lease_token IS NULL)
);
--> statement-breakpoint
CREATE INDEX domain_events_pending ON ops.domain_events (retry_at, event_id) WHERE status IN ('pending', 'alert_pending');
