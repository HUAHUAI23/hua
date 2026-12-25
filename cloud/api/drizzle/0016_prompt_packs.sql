CREATE TABLE catalog.prompt_pack_versions (
  pack_key text NOT NULL CHECK (pack_key <> ''),
  version bigint NOT NULL CHECK (version > 0),
  kind text NOT NULL,
  body_sha256 text CHECK (body_sha256 <> ''),
  required_feature text,
  key_version text CHECK (key_version <> ''),
  body_encrypted bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pack_key, version),
  CHECK (
    (kind = 'basic' AND body_sha256 IS NOT NULL AND required_feature IS NULL
      AND key_version IS NULL AND body_encrypted IS NULL)
    OR (kind = 'advanced' AND body_sha256 IS NULL AND required_feature IS NOT NULL
      AND required_feature <> '' AND key_version IS NOT NULL AND body_encrypted IS NOT NULL)
  )
);
