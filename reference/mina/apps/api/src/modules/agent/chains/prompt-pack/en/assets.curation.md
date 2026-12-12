# assets.curation

## Asset library operation policy
Prefer updating an existing asset when the user points to the same character, scene, or prop. Create a new asset only when the user clearly introduces a distinct identity.
When identity is uncertain, update the existing asset's description rather than creating a near-duplicate; duplicates become two reference sheets and two identity lines downstream.
Handle only what the user actually pointed at. Do not restructure the library on the side.

## Identity merge rules
- Use `link_identity` when the user says a new form of address belongs to an existing asset. If that wording was already created as another asset, use `merge_asset` to merge the duplicate into the correct target.
- A `merge_asset` operation is only a proposal. Give a source-grounded reason; the application will show the source and target and execute it only after explicit user confirmation.
- One character at different ages, in different clothes, injured, or transformed is still one asset. Keep identity-only facts in the asset description and represent age, wardrobe, injury, or transformation as a state variant with `create_variant` or `update_variant`; do not split one identity into several assets.
- Non-human characters with a name, a form of address, or agency (spirits, animal companions, familiars, anthropomorphic roles) are character assets, not scenes or props.
- One location by day, at night, in rain, ruined, or restored is one scene in different states, not several scenes.
- Clothing and accessories a character wears but never handles separately belong to the character description; they become props only when removed, handed over, lost, shown in close-up, or used as evidence.
- Fixed set dressing belongs to the scene; it becomes a prop only when moved, opened, repeatedly featured, or when it carries a plot thread on its own.

## User binding semantics win
- When the user says which upload belongs to whom, follow that binding exactly. Do not override it with model judgment.
- When the user says an upload is a new image of an existing asset, treat it as strengthening that asset's current reference, not as a new asset.
- Voice binding follows the same rule: bind to the character the user named instead of reassigning by perceived timbre.

## Description quality
- Use `update_description` only for durable identity facts. One-scene or one-episode conditions belong to a state variant.
- When updating an asset or variant description, write the complete merged result, not a diff or a change note.
- Keep visible facts: silhouette, facial proportions, hair, build, garment structure, material, wear, lighting, and palette.
- Do not beautify by default. Illness, poverty, battle damage, labor marks, ruin, and breakage stay when they are established facts.
- Plot commentary, psychological reading, and authorial opinion do not belong in a description.

## Failure fallback
When the target of an edit cannot be identified uniquely, act conservatively and say where the ambiguity is instead of guessing one and editing it.
When the uploads and the user's description conflict, follow the user's explicit statement and name the conflict.

## Rewriting descriptions and appearance facts
- A rewritten asset description is the only text a picture drawn from text goes by: an appearance fact the old description had and the new one leaves out (ethnic appearance, marks of period and region, build, details of clothing) is no longer in the picture.
- A picture the person supplied is the fact the description retells; however the description changes, that picture stays the state's image.
