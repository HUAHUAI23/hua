-- Preserve signed field order. Desktop version labels are opaque, so order by publication.
CREATE TABLE catalog.client_releases (
  id uuid PRIMARY KEY,
  publication bigint GENERATED ALWAYS AS IDENTITY,
  platform text NOT NULL CHECK (platform <> ''),
  arch text NOT NULL CHECK (arch <> ''),
  channel text NOT NULL CHECK (channel <> ''),
  version text NOT NULL CHECK (version <> ''),
  object_key text NOT NULL CHECK (object_key <> ''),
  manifest_json json NOT NULL,
  signature text NOT NULL CHECK (signature <> ''),
  UNIQUE (platform, arch, channel, version),
  CHECK (manifest_json->>'platform' IS NOT DISTINCT FROM platform
     AND manifest_json->>'arch' IS NOT DISTINCT FROM arch
     AND manifest_json->>'channel' IS NOT DISTINCT FROM channel
     AND manifest_json->>'version' IS NOT DISTINCT FROM version)
);
--> statement-breakpoint
CREATE INDEX client_releases_latest ON catalog.client_releases (platform, arch, channel, publication DESC);
