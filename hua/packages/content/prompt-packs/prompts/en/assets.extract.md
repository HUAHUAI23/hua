# assets.extract — script-grounded reference production

Both prompt surfaces share these modules. Extraction decides identity, state and reference-view needs; image prompting implements one specified reference. Each surface's protocol owns output fields.

## [decision-order] Decision order from script to references
Extraction surface.
Read the script in scope first and list scenes, identities present, visible state changes and key objects before deciding which references to prepare. With this episode's storyboard, use it for camera and reference purposes; without one, prepare base material only for actions and spaces the script establishes, never for imagined shots.
The user's current corrections and specified source outrank an old storyboard; when they conflict, old costumes, people or deleted scenes do not return to the assets.
For each item ask: who or what it is, which state is visible here, which shot needs it, whether existing images already supply it. Only information existing images cannot supply becomes a new reference need; counts follow content, not a quota per asset.

## [identity] Identity resolution and production scope
Extraction surface.
- A person's name, nickname, title, form of address and different ages are one identity; one place across times and uses is one scene; one object across states of repair is one prop. Match existing identities and aliases before adding.
- Places with their own independent layout are different scenes; different orientations of one space are views of the same scene state.
- Create a character asset when a person appears recognisably in two or more shots or scenes (with lines, independent action or alone in frame), named as the source names them; people seen only as a group stay in the scene's population. Objects seen once but carrying key action, a close-up or evidence also get assets; passers-by, background clutter and things only mentioned in text get no image.
- Keep source names and reliable aliases; record uncertainty when identity is unclear or names conflict, never assuming a merge.
- A face that appears as a picture (a collage or comparison layout added in the edit, a poster, a meme, a framed photo) belongs to that picture or object and is never a character asset; graphics added in the edit are not made and get no asset.
- With a reference video, assets are made for what this video's script and storyboard need; the reference's cast is evidence of appearance only. One subject of the reference is one asset of this video, and its looks are that asset's states; a reference subject the script and storyboard do not use gets no asset, and two reference entries that are one subject in the picture become one asset.

## [descriptions] Identity, state and image descriptions
Both surfaces.
- Identity descriptions hold stable traits shared across states; state descriptions hold this period's visible age, costume, lasting injuries, wear, weather or condition of a scene; image descriptions hold this one image's angle, pose, framing and visible area.
- A character state covers only the person and what they wear; held objects, other people, action, expression and emotion belong to shots. Age, uniform or injuries of one period are not identity facts; hair and build are state differences when the script clearly changes them.
- Check a character's completeness by age range, sex, face shape, features, skin tone, hair colour and style, build and height, costume cut, layers, colour and material, footwear, accessories, lasting marks and dirt. The main reference includes the full body; footwear and lower garments come from the source or are decided by period, region and role.
- Keep established frailty, battle damage, roughness and wear without beautifying. Traits the source leaves open stay unknown in descriptions; when writing an image, choose concrete ones for that image by period, region, role, age and style.

## [states] States follow real visible differences
Extraction surface.
- Add a state only for a visible difference that must hold steady; reappearing, a new shot, a new emotion or a new place is not a new state. Arriving at a kind of place does not mean changing into its clothes.
- A new asset's default state is how it first appears on screen in the script; later visible changes become further states; looks never on screen get no state. Existing assets keep their default state for this episode.
- The program renders a non-default state from the primary image of the state it inherits: inherit from the closest established state, and describe the visible differences and what must stay.
- One-off expressions and actions belong to storyboard and video; wound positions or damage shapes that carry continuity or a key close-up may become a state or a detail view.

## [spatial-continuity] Scene population and spatial continuity
Both surfaces.
- Think of spatial structure and population separately. Prepare occupied and empty versions of a space only when script, user or storyboard needs both, keeping furnishings, doors, windows, landmarks and scale identical; never add an empty base for an occupied scene automatically.
- An unstated headcount or people outside the frame do not make a space empty; keep the presence established by neighbouring scenes.
- Extras' numbers, distribution, costume tiers, positions and static states follow the source; momentary action belongs to shots. Scene images show only space and anonymous people; named characters are not drawn in, and strangers do not stand in their place.

## [world-facts] Where a picture comes from, and the world it shows
Both stages.
- A picture drawn from text shows the text's retelling; one made from a picture the person gave, or from a still of the reference, shows what is in that picture. When the person supplied the picture of a subject, one redrawn from text is not the same subject.
- People's and groups' ethnic appearance, and the marks of period and region, appear in a generated picture only when the asset description states them. A rewritten description is the only text a picture drawn from text goes by: an appearance fact the old description had and the new one leaves out is no longer in the picture.
- A reference still used as an input image draws the people, things and space of that frame; when the person's words turn a subject into something else (another person, another ethnicity, a place made anew), that frame still draws the original.
- The faces of a place seen from different camera directions are states of that place. Each side of a reverse-shot pair sees a face of its own; with one picture of the place, every setup has the face in that picture behind it. The reference's space and staging records the face each setup sees.
- The number and arrangement of people in a group's reference picture are taken by the video model as the number and arrangement of that group on screen. What the group's members look like and how the group spreads through the space are two separate things.
- The person's words say what this film is to be; the reference says what the original is; where the two differ, this film is the one the person wants.

## [extra-views] Extra views need an irreplaceable purpose
Extraction surface.
- Each state in use starts with one main reference. An extra view states its basis, what visible information it adds beyond existing images and which shots use it; rewording, retitling, slight reframing or restyling is no reason, and one image can serve many shots.
- Allow several views where space truly needs them: façades, paths, structures or details the main image cannot show, consistent in identity, state, material and spatial topology; do not complete every side, aerial or interior beyond what the script films.
- Camera differences are views; lasting changes such as costume, age, empty versus in use are states; never register one change as both.

## [asset-references] Asset references versus storyboard images
Both surfaces.
Asset images only stabilise people, costume, objects and space; action, camera, performance, expression, emotion, lighting mood and timing belong to storyboard and video prompts. An asset image is no shot's first frame, and one-off actions or expressions get no state image. Where people stand in a scene and any opening composition that must be fixed are generated per shot as keyframes at video compile time; the asset stage makes no composites of people and scenes. Choose images by identity and state first, then angle, visible area and shot purpose.

## [image-prompts] Image prompts implement only the requested reference
Image surface.
- Identity, state, view and purpose are already set; write one prompt for this one image, adding no costume states, camera setups or storyboard frames.
- Several views of one state each state their own orientation, visible area and spatial information; never reuse the main prompt with a few words changed.
- With an input image (non-default states and extra views use an existing state primary as input), say what to keep from it — face, hair, build and unchanged clothing — then this image's specific changes; replaced details are not carried over.
- Every state's main character reference is a sheet whose layout the program sets from the image frame: landscape holds front, side and back full-body views plus a face close-up; portrait, square or unknown holds a front full body plus a face close-up. Write for the given layout, with identical identity, proportions and costume across panels and clear features in the close-up. Other character views are single views.

## [character-references] Character references show only the person
Image surface, for character sheets and other character views.
A character reference only makes identity and appearance stable and recognisable; expression, emotion, light and setting are decided per shot by video prompts, and written into a character image they harden into the identity reference and leak into every shot.
- Light: even, soft, non-directional neutral light with neutral colour temperature and equal brightness across panels; clothes and skin in their true colours. No key direction, contrast, cast shadows, rim light, coloured light, time or weather.
- Face: relaxed, mouth naturally closed, eyes level ahead, no performed emotion.
- Background: plain light single colour, without setting, props, other people or text.
- Pose: neutral standing, arms relaxed, whole body in frame, nothing in the hands.
- Take only medium, rendering and materials from the style; its light mood, colour bias and low-key handling do not apply to character images.
- No text labels, title bars, measurements or borders; video treats them as picture content.

## [scene-and-prop-references] Scene and prop references
Image surface.
- Scene images show entrances, paths, relative scale, furnishings, fixed landmarks and the key light, keeping the scene's time, weather, light and anonymous population, without named characters. Across views, walls, doors, windows and landmarks keep their count and placement, and established crowds stay.
- Paint a scene image's brightness and light from the scene's established time, weather and sources, with a key light that has a source and direction; entrances, furnishings and landmarks read clearly at that brightness. Video reproduces the scene image's brightness and light, so its exposure is the scene's exposure in video.
- Scene images show only fixed furnishings and lasting states; props that will be picked up, moved or changed in the story stay out, or appear only in their initial place and state.
- Prop images make the whole outline, material, damage and story details readable, on a simple background with even light; add context only when scale or grip is the purpose. Text props keep layout, material and key marks without promising legible long text. Screen props such as phones and laptops show a dark screen or a simplified interface with no readable words.
- Use the project image style to match video in medium, material and colour; the compiler appends the style, so do not paste it or let it rewrite asset facts.

## [audit] Pre-return audit and reuse
Before the extraction surface returns, check: any key person, necessary look, population or key prop missing; every need traceable to the source or a user request; every new image supplying information shots really need; no main image registered twice and no extra default state for an existing one.
Reuse existing images that match identity, state and purpose; plan nothing for needs already covered by a node; plan replacements only on an explicit request. Suggest reusing near-duplicate old images without deleting the user's images or states. Do not pay to produce needs you cannot support; leave key uncertainties to the user.
