# Style Library

The style library provides reusable project style profiles to the script workbench.
It stores template metadata and relations in the application database. Image bytes
remain ordinary media objects in the configured object storage backend.

## Data model

- `style_library_templates` stores the project style summary, image prompt profile,
  camera and motion profile, reference notes, publication state, and ordering.
- `style_library_tags` stores administrator-managed categories. The upgrade seeds
  Live action, CG, Anime, and Musical categories.
- `style_library_template_tags` and `style_library_template_media` store normalized
  many-to-many relations.
- `style_library_template_media.media_object_id` references `media_objects`; no
  image bytes or permanent public URL are copied into the template tables.

Template writes and their category/media relations are committed in one database
transaction. Catalog reads hydrate templates, tags, and media in bounded queries.

## Media lifecycle

Administrators upload images through the existing media-object API with purpose
`public_library` and library retention. The resulting media object remains subject
to the owning account's storage quota and lifecycle policies. The storage reference
report includes style templates, and ordinary recycle-bin deletion is refused while
a template still references an image. Remove the image from the template first.

Catalog image URLs point to authenticated content routes. The API verifies the
template publication state and media relation, then redirects to a short-lived
object-storage signed URL with private cache headers. Administrator preview routes
allow draft templates but still require administrator authorization and a ready
`public_library` image.

## Authorization

- Any authenticated user can list and inspect templates that are both published
  and visible.
- Applying a template requires the current user to have the project `editor` role.
  The existing style-profile service handles version checks, history, and workflow
  change events.
- Template and category administration, draft media previews, and mutations require
  an administrator role.
- Publishing requires exactly one cover image. Every attached image must be a ready
  image media object with purpose `public_library`.

## Upgrade

Run the additive, repeatable schema upgrade in each deployment environment:

```bash
bun --filter @mina/api db:upgrade:style-library
```

The command uses the API database URL and does not upload or move any object-storage
data. Do not run it against production as part of local development.
