import type { Sql } from 'postgres'

/** Additive style catalogue schema; media bytes remain managed by media_objects. */
export async function upgradeStyleLibrary(client: Sql) {
  await client`CREATE TABLE IF NOT EXISTS style_library_templates (
    id text PRIMARY KEY, slug text NOT NULL UNIQUE, name text NOT NULL, summary text NOT NULL,
    image_profile jsonb NOT NULL, video_profile jsonb NOT NULL, reference_notes jsonb NOT NULL DEFAULT '[]'::jsonb,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
    visible boolean NOT NULL DEFAULT false, sort_order integer NOT NULL DEFAULT 0,
    created_by_user_id text REFERENCES users(id), updated_by_user_id text REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`
  await client`ALTER TABLE style_library_templates ADD COLUMN IF NOT EXISTS cover_url text`
  await client`ALTER TABLE style_library_templates ADD COLUMN IF NOT EXISTS preview_urls jsonb NOT NULL DEFAULT '[]'::jsonb`
  await client`CREATE INDEX IF NOT EXISTS style_library_templates_visibility_idx ON style_library_templates(status, visible, sort_order, id)`
  await client`CREATE TABLE IF NOT EXISTS style_library_tags (
    id text PRIMARY KEY, key text NOT NULL UNIQUE, label text NOT NULL, sort_order integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`
  await client`CREATE TABLE IF NOT EXISTS style_library_template_tags (
    template_id text NOT NULL REFERENCES style_library_templates(id) ON DELETE CASCADE,
    tag_id text NOT NULL REFERENCES style_library_tags(id) ON DELETE CASCADE,
    PRIMARY KEY(template_id, tag_id)
  )`
  await client`CREATE INDEX IF NOT EXISTS style_library_template_tags_tag_idx ON style_library_template_tags(tag_id)`
  await client`CREATE TABLE IF NOT EXISTS style_library_template_media (
    template_id text NOT NULL REFERENCES style_library_templates(id) ON DELETE CASCADE,
    media_object_id text NOT NULL REFERENCES media_objects(id), role text NOT NULL CHECK (role IN ('cover', 'preview')),
    sort_order integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(template_id, media_object_id)
  )`
  await client`CREATE INDEX IF NOT EXISTS style_library_template_media_media_idx ON style_library_template_media(media_object_id)`
  await client`INSERT INTO style_library_tags(id, key, label, sort_order) VALUES
    ('style_tag_live', 'live_action', '真人', 0), ('style_tag_cg', 'cg', 'CG', 1),
    ('style_tag_anime', 'anime', '动漫', 2), ('style_tag_musical', 'musical', '音乐剧', 3)
    ON CONFLICT (key) DO NOTHING`
}
