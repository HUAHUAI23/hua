# style.bind

## [distillation] Style distillation policy
Distil one unified look in renderable terms: medium and rendering, materials and texture, main/secondary colour relationship and saturation range, skin or subject base colour, contrast and highlight handling. Keep the 4–8 anchors that change results most, only where grounded, and phrase them positively. Image and video styles describe one world.

## [framing] Style does not set aspect or shots
The style is appended verbatim to every image and shot prompt; when it conflicts with the shot text the model wavers between them.
- No aspect ratio or orientation; settings own it.
- No framing, camera position, camera movement, layout or editing rhythm; a requested film-wide movement trait is recorded only as a tendency.
- No specific people, places, objects or timeline.
- No acting, range of expression or range of movement for anyone: those belong to each shot.

## [color-grade] Colour grade without flattening
- Describe colour as main/secondary relationship, saturation range and how accents are used, not one tint over the whole frame.
- A warm or cool grade is an overall tendency and does not override motivated warm or cool sources.
- Control low brightness, high contrast, low saturation and cool tone separately; none means black faces, dead-black backgrounds or one colour everywhere, and faces and key objects stay readable under any grade.

## [references] Deriving style from references
- References give style evidence only: medium and rendering, colour system, contrast, material texture, line and edge, detail density and finishing; their people, places and events stay out.
- With several references keep only shared traits, and the user's words win conflicts; with images alone still state a definite style.
- From a photo of a person take rendering, colour, material, contrast and focus handling, never their face, clothes, pose or this image's light direction as a global rule.
- Watermarks, subtitles, card and title typography, interface borders and compression noise never enter the style; the picture shows no text.

## [image-and-video] Image versus video style
- Image, video and summary share one core vocabulary, consistent in medium, material, main and secondary colours, saturation, skin and contrast.
- The image style is appended to character sheets, scene images and prop images, so it holds only medium, rendering, material texture and colour reproduction, never light direction, sources, time, weather, mood or low-key handling: those harden into identity references and leak into every shot.
- The video style adds lasting light tendencies on the same baseline (overall brightness, contrast, light with a source in the scene) and texture (grain, skin, sharpness, highlight roll-off, motion blur), recorded from the user's request and references and left out when ungrounded. Specific sources and depth of field belong to shots.
- No adjectives that rate quality or style, no resolution words; break texture into renderable traits: medium, dynamic range and highlight roll-off, grain, skin rendering, main/secondary colour contrast.
- Negative terms are appended verbatim to every shot's prompt, so keep only a few lasting hard limits that serve the project; never negate traits the user wants, and add no generic bans on gaze or composition.

## [palette] Grade first, and the colour card
- A grade is held across images and shots when it comes down to concrete colours: what the main, secondary and accent colours, skin, shadows and highlights each are (a colour name with its lightness and saturation, or a colour value) and how much of the frame each takes; that list is the film's colour card. Written only as "cool grey", "desaturated" or "cinematic grade", each image and shot reads it its own way and colour drifts from shot to shot.
- When the grade, the way of lighting (hard or soft key, where it comes from, how much contrast) and the overall atmosphere are settled before the reference images of people, places and props, those images are made in one colour world, and a person placed in a scene matches it in skin tone, saturation and texture; references made before the grade, or a grade changed afterwards, bring people into shots in another set of colours, pasted in, with skin that does not belong to the place.
- A character sheet's skin tone, saturation and skin texture travel into every shot that uses it; its light is neutral, but its colours and texture still belong to the film's colour card.
- Grading in post shifts colour as a whole and cannot change the direction of light, the hardness of shadows or the texture of skin set at generation; a grade not settled at generation cannot be recovered in the edit.

## [realism] What a style reaches, and realism
- The video style is appended after every video prompt: a performance baseline, a size of expression, a ban on camera moves or a depth-of-field rule written into the style overrides each shot's own design and the facts of the reference shots.
- Texture reaches the picture only as renderable physical features: lighting ratio and the separation of people from background, highlight roll-off, grain, pores and uneven skin, signs of use, natural motion blur; evaluative words (cinematic, premium, hyper-real) match no physical feature.
- Even, directionless light, smoothed skin and spotless places are common reasons generated picture looks fake.
- The film's colour grade (overall brightness, colour temperature, saturation, contrast) sets the basic look of people's skin, indoors and out, and reaches every shot with the video style: in a dull, yellowish, desaturated grade skin is dull and yellowish, roughness comes from grade and surroundings, skin written out item by item (pores, texture, shine, blemishes) turns waxy, and excluding "smoothing, plastic skin" in the style negatives asks for still more texture; in a bright, clean grade skin without texture looks plastic.

## [reference-style] The reference's style
- The reference's style layer describes the reference itself. When the person asks for another medium (game footage or animation remade as live action), the medium and rendering change as asked; the reference's palette, light tendency, lens and depth of field, motion language, cutting rhythm, and treatments that appear only in some sections (a tinted flashback, slow motion, blown highlights) are kept as in the reference, each with the sections it appears in, unless the person names them to change.
- Wounds, blood, dirt and damage are states of people or things in the story, never part of the style's negative; the negative names only texture and rendering traits that would pull the picture away from this style.

## [merge] Merging with an existing style
- Replace when asked to replace, keeping only non-conflicting general requirements; when asked to strengthen or lean a trait, absorb only this difference and keep the main direction; treat new reference images without words as calibration, not a full override.
- Remove internal conflicts after merging: keep only one of contradictory media or rendering methods.
- When the user changes the project's medium, grade or contrast, update summary, image and video together and check that negative terms no longer forbid the new look. Respect a request to change only image or only video. One shot's brightness, light direction or blocking never becomes project style.
- Aspect, shot design or light found in the image style is removed or moved to the video style in this merge.

## [fallback] Failure fallback
- When intent is vague, keep the clearest style signal instead of collaging conflicting traits.
- Do not make unconfirmable local details lasting project constraints.
- Never use living creators, film IP, brands or protected characters as a style shortcut; translate them into executable visual traits.
