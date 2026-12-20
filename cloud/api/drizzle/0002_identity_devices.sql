ALTER TABLE identity.users
  ALTER COLUMN email DROP NOT NULL,
  ADD COLUMN phone_hash text UNIQUE,
  ADD COLUMN phone_encrypted text,
  ADD COLUMN status text NOT NULL DEFAULT 'active' CONSTRAINT users_status_check CHECK (status IN ('active', 'disabled')),
  ADD COLUMN failed_login_count integer NOT NULL DEFAULT 0 CONSTRAINT users_failures_check CHECK (failed_login_count >= 0),
  ADD COLUMN locked_until timestamptz,
  ADD CONSTRAINT users_identifier_check CHECK (email IS NOT NULL OR phone_hash IS NOT NULL),
  ADD CONSTRAINT users_phone_check CHECK ((phone_hash IS NULL) = (phone_encrypted IS NULL));
--> statement-breakpoint
ALTER TABLE identity.accounts
  ADD COLUMN status text NOT NULL DEFAULT 'active' CONSTRAINT accounts_status_check CHECK (status IN ('active', 'disabled'));
--> statement-breakpoint
CREATE INDEX devices_user_id_idx ON identity.devices(user_id, id) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE INDEX auth_sessions_device_idx ON identity.auth_sessions(device_id) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE TABLE identity.sms_challenges (
  id uuid PRIMARY KEY,
  phone_hash text NOT NULL,
  phone_encrypted text NOT NULL,
  purpose text NOT NULL CONSTRAINT sms_purpose_check CHECK (purpose IN ('login', 'register')),
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CONSTRAINT sms_attempts_check CHECK (attempts >= 0),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX sms_challenges_phone_idx ON identity.sms_challenges(phone_hash, purpose, expires_at);
--> statement-breakpoint
CREATE TABLE identity.auth_events (
  id uuid PRIMARY KEY,
  user_id uuid REFERENCES identity.users(id) ON DELETE SET NULL,
  subject_hash text NOT NULL,
  event_type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX auth_events_subject_idx ON identity.auth_events(subject_hash, created_at);
--> statement-breakpoint
CREATE TABLE identity.auth_rate_limits (
  id uuid PRIMARY KEY,
  subject_hash text NOT NULL,
  purpose text NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CONSTRAINT auth_attempts_check CHECK (attempts >= 0),
  expires_at timestamptz NOT NULL,
  CONSTRAINT auth_rate_limits_subject_key UNIQUE(subject_hash, purpose)
);
--> statement-breakpoint
CREATE INDEX auth_rate_limits_expiry_idx ON identity.auth_rate_limits(expires_at);
--> statement-breakpoint
CREATE TABLE identity.registration_ip_blocks (
  id uuid PRIMARY KEY,
  ip_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX registration_ip_blocks_expiry_idx ON identity.registration_ip_blocks(expires_at);
