CREATE SCHEMA IF NOT EXISTS identity;
--> statement-breakpoint
CREATE TABLE identity.users (
  id uuid PRIMARY KEY,
  email varchar(320) NOT NULL UNIQUE,
  display_name varchar(120) NOT NULL,
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE identity.user_password_credentials (
  user_id uuid PRIMARY KEY REFERENCES identity.users(id) ON DELETE CASCADE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE identity.accounts (
  id uuid PRIMARY KEY,
  owner_user_id uuid NOT NULL UNIQUE REFERENCES identity.users(id) ON DELETE CASCADE,
  kind varchar(24) NOT NULL DEFAULT 'personal',
  membership_tier varchar(64) NOT NULL DEFAULT 'free',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE identity.devices (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
  platform varchar(16) NOT NULL,
  arch varchar(16) NOT NULL,
  client_version varchar(64) NOT NULL,
  name varchar(100),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
--> statement-breakpoint
CREATE TABLE identity.device_authorizations (
  id uuid PRIMARY KEY,
  device_code_hash varchar(64) NOT NULL UNIQUE,
  user_code varchar(9) NOT NULL UNIQUE,
  pkce_challenge varchar(43) NOT NULL,
  device_id uuid NOT NULL,
  platform varchar(16) NOT NULL,
  client_version varchar(64) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'consumed', 'expired')),
  expires_at timestamptz NOT NULL,
  user_id uuid REFERENCES identity.users(id) ON DELETE CASCADE,
  authorization_code_hash varchar(64) UNIQUE,
  authorization_code_expires_at timestamptz,
  authorization_code_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX device_authorizations_expiry_idx ON identity.device_authorizations(expires_at);
--> statement-breakpoint
CREATE INDEX device_authorizations_code_expiry_idx ON identity.device_authorizations(authorization_code_expires_at);
--> statement-breakpoint
CREATE TABLE identity.auth_sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES identity.devices(id) ON DELETE CASCADE,
  refresh_token_hash varchar(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX auth_sessions_user_id_idx ON identity.auth_sessions(user_id);
--> statement-breakpoint
CREATE INDEX auth_sessions_expiry_idx ON identity.auth_sessions(expires_at);
