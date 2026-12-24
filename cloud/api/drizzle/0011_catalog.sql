CREATE SCHEMA catalog;
--> statement-breakpoint
-- manifest_json is json, not jsonb: the signature covers its exact text, including key order.
-- A row is visible to clients as soon as it commits, so insert it only after the object is stored.
CREATE TABLE catalog.catalog_releases (
  id uuid PRIMARY KEY,
  version bigint NOT NULL UNIQUE CHECK (version > 0),
  kind text NOT NULL CHECK (kind IN ('models', 'pricing', 'prompts', 'templates')),
  object_key text NOT NULL CHECK (object_key <> ''),
  manifest_json json NOT NULL,
  signature text NOT NULL CHECK (signature <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (manifest_json->>'kind' IS NOT DISTINCT FROM kind AND manifest_json->>'version' IS NOT DISTINCT FROM version::text)
);
--> statement-breakpoint
CREATE INDEX catalog_releases_latest ON catalog.catalog_releases (kind, version DESC);
