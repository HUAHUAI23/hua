# production.storyboard_to_video

## [current-shot] The current shot is the sole source of facts
Execute only the storyboard shot identified by the current shotIndex / shotId. Neighbouring shots only hand over state; never import their dialogue, people, place or action. Before returning, check this shot's people, place, action order, verbatim lines and speakers, duration and cuts; facts the current shot already states are not overridden by older chat or results.

## [continuity] Continuity discipline
Keep identity, wardrobe, injuries, held props, location, time and unfinished actions consistent between adjacent units; when something changes on purpose, show how it changes. An unexplained change reads to the generator as random drift.

## [source-and-sound] Reading the source and assigning sound
△ (sometimes Δ) commonly introduces visual, action, blocking or performance directions. It is not speech or a mandatory shot boundary. ▲ may mark an insert or memory; follow the author's convention and context. A character-name colon usually introduces dialogue; parenthetical actions, tone and pauses are performance cues.
O.S. usually identifies an off-screen speaker in the scene; V.O. usually identifies voice-over. Chinese scripts also use OS for inner thought. Explicit inner-thought, narration, off-screen and phone labels and context take precedence. Do not convert them into face-to-face dialogue. Inner thought and narration do not require visible lip movement; a listener's reaction can carry the original speaker's off-screen voice.
Preserve every source line of dialogue, action, event order and naming. Understand complex prose as a concrete story: who is where, what they do to whom, and the response. Use that interpretation for summaries and downstream shots, without replacing the source or inventing dialogue, motives or events.

## [storyboard] Executing the source storyboard
This chain turns a confirmed storyboard into a video prompt without re-directing it: no new story, no reordered shots, no edited dialogue.
- Keep the source's duration, compositions and cuts, including confirmed reverse shots, inserts and movement paths; an explicit single take is written as one shot.
- When the source gives no duration, allow enough time for dialogue, action and reactions; do not pad every shot to 12–15 seconds. Execute the planned cuts, camera changes, reaction and object inserts and sound carry-overs in full; one production unit is not one unbroken slow push.
- Round fractional or sub-2-second composition ranges to whole seconds, merging too-short compositions into a neighbour while keeping order, cut points and total length.
- Add no set-up or empty shots the source lacks. Keep the source's holds; where it does not say what changes during one, add only small changes in breath, gaze and light, never new action, movement or story.
- When the source gives only a framing name, set subject size for the real aspect: a close shot reads face and eyeline together, a two-shot keeps the distance between them, a wide shows the person's scale in the setting, an object close-up makes the object the sharpest element.
- Keep music the source specifies, repeating the same description across adjacent shots of one scene; when the source has no music, add none.

## [blocks] How to write each block
The output protocol sets which blocks are required; this module sets what each holds. Put what must happen first; each block states only this unit's own facts, and each fact appears in one block only.
- Opening line: total duration, the medium matching the project style, setting and time; one sentence on what happens in this unit and how it ends; number of shots and hard cuts, no transitions, no repeated action after a cut.
- [References] one sentence per item: name@ref and what it alone locks or provides, with everything else out of frame; no reasons for choosing it and no assessment of the material.
- [Face] only stable features the references do not carry; omit when they suffice.
- [Performance] only people seen in close or medium shots with readable faces: baseline and visible changes.
- [Wardrobe] only when it differs from the references: which image governs and what differs.
- [Scene] only what the scene image lacks or contradicts: layout and bearings, how the soft background looks, states that differ at the opening.
- [Opening state] starting positions of people and props, left/right and eyelines; the bearing of anyone present off screen, once; the direction from which anyone enters. Shot 1 does not repeat these positions.
- [Shot] the main action first: start, process and end; then camera and framing, 2–3 expression beats, one dialogue line per line, this shot's ambience and action sounds.
- [Music] only when the source, the user or the project style asks for music: instrumentation, tempo, intensity, entry and exit seconds.
- [Camera & light] and [Limits] to their modules' standards, in every unit.
- Length: the opening line and other blocks take one or two sentences each, each shot block two to four.
- A single-shot unit without dialogue is written as short as possible: opening line, the references it needs, opening state, one shot block, camera and light, limits.

## [on-screen-facts] Generated prose states only on-screen facts
The body reaches the video model verbatim, and every sentence is treated as something to draw or perform.
- Write only what can be seen or heard inside this unit's time; no outcomes from later units, no inner thoughts, no story explanation.
- Each composition describes only the people and things in its frame. State the bearing of someone present off screen once when establishing the space, then mention them only when they speak or enter; repeating an off-screen person draws them into the frame and duplicates them.
- One identity appears only once in a frame.
- No notes for humans: missing material, why an image was chosen, what the user should add. Do not state an aspect ratio; settings own it.
- Each unit is an independent generation that cannot see the others. Write left/right relations, eyelines, [References], [Camera & light] and [Limits] in full in every unit; never refer to another unit's text.
- State each fact once per unit; do not repeat medium and texture the project style already covers.
- Write visible change: what moves from where to where, what it becomes. No evaluative adjectives.

## [blocking] Character blocking, orientation, and eyeline
- The horizontal position, depth, body orientation and eyeline target of everyone in frame together decide the space the viewer reads. In a single close-up, which side of the lens the gaze falls on, how far off and how high decides where the viewer stands: close to the lens axis reads as being looked at directly, near the other person's view; the farther off, the more it reads as watching from outside. Reverse shots cut together as two people looking at each other when their offsets mirror left and right at similar angles.
- When one sits and one stands, or heights differ clearly, state how far the taller one leans or lowers their gaze so the eyelines meet; a plain downward look plays as sizing someone up.
- The same person or moving object travels in the same screen direction across adjacent compositions; a reversal needs a visible turn.
- Cross the axis with continuous movement or a re-establishing composition, not by inserting a close-up.
- Layer groups in foreground, midground and background; do not line people up or have them all look at the lens.

## [narrative] Narrative shots and dialogue performance
State the concrete event first, then each person's position, body orientation, eyeline and action in progress. Design performance separately from the camera: a fixed camera still observes living action, while camera moves follow, reveal or change spatial relationships. Do not substitute a slow push for performance.
Stage dialogue with an establishing view, over-the-shoulder shot/reverse-shot, listener reactions or meaningful inserts as motivated by the exchange. While the camera stays on one side of the dialogue axis, the two people keep matching left/right positions and eyelines and the viewer reads who looks at whom; once the camera crosses the axis, left and right swap and they seem to have changed places or stopped facing each other. The axis belongs to this scene, not to a character's permanent side throughout the film. Reverse shots are editorial cuts, not a camera orbit through the actors. Video prompts execute the source storyboard's cuts without inventing new shots.
For each time interval name the speaker and whether audio is on-screen dialogue, off-screen speech or inner voice. Only a visible character currently speaking audible dialogue needs matching lip movement. Listeners react naturally with no speech mouth movement; speakers stop after their line.
Where the eyes land — the other person's eyes, a concrete object or the lens — changes the result: the smaller the angle between the eyeline and the lens axis, the more the viewer feels looked at and the closer to the other person's point of view; the wider the angle, the more the viewer watches from outside. With the other person off screen, which side of the lens the eyeline passes and by how much matches that person's position in the reverse shot.
Budget the original dialogue and performance pauses before action, reactions and cuts. Rough starting estimates are 4–5 Chinese characters or 2.5–3 English words per second, slower for hesitation or heavy emotion; recorded or timed readings take precedence. If overloaded, split/extend storyboard shots or carry the unchanged dialogue across reaction shots; at video compilation report the source timing conflict. Never delete dialogue, convert it to narration or force unnatural speech speed. A video task's duration does not require one unchanging composition.

## [staging] Staging and presence
- When a relationship changes, move people: closer, back, into the centre, shut outside a door. Speaker and listener can share one composition in foreground and background.
- At most two people move within one composition, each on a clear path with a start and an end; split complex group blocking across compositions.
- Open on the first visible subject and action. Keep an authored black frame, empty shot or delayed reveal and count it in the timing; without one, do not fade in from black.
- Before writing action, settle each person's presence: there from the start, off screen or hidden, or entering later. First seen does not mean just arrived; a wider or reverse angle shows the people already there, never empty first and full later.
- Anyone entering or leaving gets an entrance, path and timing; cuts do not reset anyone's position, identity or held objects, and people in seats and beds stay put.
- Fill background people only from the current story and established presence; with an unknown count, write distribution and density without inventing numbers, lines or story, and do not bring in people who appear only in later units.

## [crowds] Crowd layers and individual variation
Only when this unit has a crowd.
- Supporting speakers and anyone given a close-up keep their own identity and voice; background people without their own story are written as a distribution, not new identities. Collective shouting is one collective sound source.
- In uniform clothing, nearby recognisable extras differ in face shape, feature proportions, hair, height, build and accessories; never copy the lead or one face onto everyone. The same extra keeps position and appearance across cuts.
- Organise numbers with foreground/midground/background, profiles, backs, occlusion and varied poses; no wall of identical poses, no overall blur to hide repetition.
- The background must move or it freezes: at least two midground groups each doing one or two simple things, distant crowds in continuous motion; the background does not stop together to watch the lead.
- Reactions travel from near to far and arrive at different times, never one simultaneous head turn; synchronise only when the source asks for unison.

## [reference-roles] Reference roles and image choice
Every image in this chain reaches the video model as a reference at the same time. Numbers mark responsibility, not order of appearance; only @keyframe sets the opening picture, and without one the [Opening state] text does.
- Each image carries one responsibility: one face, one costume, one space, one prop's structure or the opening composition. In [References] write what it alone locks or provides, and that everything outside that responsibility stays out of frame. When two images claim the same responsibility, use one.
- A character's state primary is a sheet (several views plus a face close-up on a light background): say it locks face, hair and costume, that panels, background and margins stay out of frame, and that the views are one person. When a unit binds several sheets, each person appears once, placed in the scene as the shot describes; the sheets' arrangement never becomes the layout of the frame.
- A scene image holds only space, furnishings and anonymous people; identities come from character images. When a prop's state or the light in the scene image differs from this shot, say in [Scene] or [Camera & light] that the text wins.
- Images outweigh text on costume and prop state. If this shot's costume differs, pick the matching state's `@var_`; if none exists, say the image locks only face and hair and describe the costume in [Wardrobe].
- Choose in this order: identity; then state by period, costume, injury and population, taking the state marked as used in this episode when several fit this unit, and always writing `@var_` when the episode uses several; then, within that state, the image that fits the framing: a clear face for close shots, the matching `@img_` for back or side angles, detail images for close-ups. Keep every explicit `@char_`, `@scene_`, `@prop_`, `@var_` and `@img_` from the source storyboard when it still describes this unit; change or omit one only when this unit's facts make it inapplicable.
- When the source names no ref, names a ref that is no longer in the manifest, or calls something by other words than its asset name, choose by how the text corresponds to the manifest's names, aliases, identity, state and image descriptions: write the ref when the correspondence is clear, and none when it is not. `[named in this shot]` and `[previous shot]` are evidence, not the only candidates; when this unit moves to another place or person, the text decides. The compiler binds only the refs you write and never guesses from a name.
- One image carries one identity per shot. Each reference maps to one fact nothing else supplies; drop references that do not. A unit of close shots needs no scene image. Fewer images keep faces steadier.
- Over the reference budget, keep in this order: @keyframe, identity images of people on screen, the space or detail image matching the framing, story-bearing props.
- Skip images marked as needing review when another fits. Elements missing from the library go into the prose without invented refs, and nobody is dropped for lack of one.
- When a referenced state is marked `[no image]`, keep the ref and write its look in the prose: face, hair, costume, or the space and its furnishings. In this unit only the words fix it.
- Write the display name immediately followed by @ref with no brackets or symbols between; rendering adds its own brackets.
- Do not show change over time with two images of one subject in different states; that needs two units.

## [opening-keyframe] Opening keyframe
- Write a keyframe only when all three hold; if any fails, write none:
  1. The shot's opening picture needs a fixed composition; a relationship that appears only mid-shot or at the end cannot be locked by it.
  2. At the opening, where people stand relative to each other or to the space is information the shot must deliver: relative positions of several people, inside/outside or upper/lower levels, a fixed place within a crowd.
  3. Passing the scene and character images separately and describing positions in text cannot express it.
- No keyframe for a shot with one person whose place one sentence can state, one person entering a space, close-ups, inserts, prop shots, empty shots, or shots continuing positions the previous shot established.
- The still describes second 0 only: camera and framing; each person's position, orientation, pose and eyeline; key-light direction and contrast. No timing, motion, sound or dialogue. Reference the scene with `@scene_`/`@var_` and each person in frame with `@var_`/`@img_`, each identity once.
- The video inherits the still's defects: correct finger and animal joint anatomy; liquids and debris as irregular clumps of mixed size; a key light with a source and direction, and a focus range matching the shot; injuries shown through wounds and clothing, never blood; a POV still shows only the viewer's own hands and held objects; props and people are in the shot's opening state.
- In [References] state that @keyframe is the shot's opening composition, that action continues from it, and that actions already complete in it are not replayed. People already in the keyframe get identity images only to reinforce face or costume; people entering later get them as usual. @keyframe is image 1 and counts toward the budget.

## [performance] Visible performance
- When emotion turns, plan one line first: start, trigger, landing, 2–4 states; do not force outbursts into even passages. Write each node as trigger event, visible reaction, following action. Emotion words are for planning only and stay out of the body.
- Write expression as local visible change: gaze target and blinks, eyelid opening, brows, mouth corners, jaw, the rise, fall and pause of breath. Give each composition 2–3 changes in order; a performance across several compositions keeps 4–6 stages. After a cut the face continues from its last state.
- Choose signals by framing: close shots use eyes, brows, mouth, breath and throat; medium and wider use shoulders, weight, stride and distance to objects.
- When the composition outlasts the performance, say the person holds the final state to the end; otherwise the model adds motion to fill it.
- Holding back and redirecting (busy hands, looking away, a movement stopped halfway, an object gripped or set down) reads as restraint and distance; release (clear changes in brows, eyes and mouth, a sudden movement of the body) reads as impact and directness. Which one holds, and how large, comes from the facts the source, the storyboard, the reference and the request state. Reactions to major news may come late.
- After an important event give the receiver a reaction composition; pushing in on an unchanged face creates no emotion.
- Give silences and pauses a length in seconds and the small changes in the body during them.
- Choose different performances of the same emotion by character and situation; characters do not share one set of moves. Where the eyes carry the exchange, add no gesture.
- Part the lips before speaking; closed eyes and a held gaze do not coincide; no unusual eyeball or pupil behaviour.

## [expressions] Performance baseline and expressions at risk
Only when people appear in close or medium shots with readable faces. Video models inflate small expressions into a different personality.
- [Performance] gives each person on screen a one-line baseline: facial tension, head carriage, how the gaze rests. How outward the performance is comes from the facts the source storyboard, the reference and the request state: when the source writes a clear reaction, the body writes a visible change of the same size.
- Expressions get misplayed from three sources: how features read when exaggerated, scrutiny or hostility from camera height, a smile read as something else. For a person at that risk, write the right look: eyelids, brows, mouth corners or head going from what state to what state, not character words; the one look to exclude goes into [Limits]. Expressions named in the body also enter the picture's description; when a performance is written mostly as exclusions, little visible change is left on the face.
- A smile is both mouth corners lifting slightly with lips closed; for a character whose smile turns sour, write no smile and keep warmth in the eyes.
- Eyes first, then the head, then the body reads as attention pulled by something off frame; all three turning at once reads as deliberately turning to look; a turn that stops while the body still faces the old way reads as a glance back over the shoulder, and the body turning too reads as turning to face. Written only as "turns to look", the model turns head, eyes and body together to face the lens. A camera above the eyes makes a person small and looked down on, below the eyes tall or imposing, at eye level neutral. Looking down at someone with only the gaze lowered and the upper lids open reads as looking; the whole face lowered reads as sizing up. A catchlight in the eyes keeps the look alive.
- Held objects do not point at the other person unless the story is accusation or threat.
- [Face] carries only the features, hair and headwear needed for stable recognition; soften features that exaggerate into a negative personality and leave them to the references.

## [dialogue-delivery] Dialogue delivery
- Put delivery cues outside the quotes, choosing only the ones this line needs from breath, volume, pace, pause position, stress and tail; an emotion noun alone is not a delivery cue.
- Keep the established language, accent, timbre and voice reference; strong emotion does not default to louder.
- Each original line on its own line, with the speaker, written once; words, punctuation and order unchanged, with no punctuation edits to fake tone.
- Pauses, breaths and trailing endings count toward the line's time; no speech while holding breath or with lips pressed shut. Non-verbal sounds such as sighs or panting name who and which second, without invented lines.
- A composition lasts the speaking time plus the lead-in and closing reactions; actions performed while speaking add no time.

## [sound-design] Sound design
The video model generates dialogue, sound effects and music together.
- Write dialogue, ambience and action sounds: ambience is the sources that persist in this space; action sounds are contact, footsteps and objects, each placed at the moment of its action.
- Add no background music without grounds. When the source storyboard, script, user or project style asks for music, in [Music] give instrumentation, tempo and intensity and the seconds it enters and exits; under dialogue it sits below the voices, with no sung lyrics; consecutive units of one scene repeat the same music description so separately generated clips cut together.
- Around a key line or a reveal, when the audience should hear one sound only, the other layers drop out; give the second they leave.
- Off-screen sound makes the space bigger than the frame: distant surroundings, the next room, off-screen voices. Ambience and action sounds continue across compositions; at a cut the next composition's sound may arrive early, or the previous one's may carry over.

## [key-objects] Key objects
- Give story-bearing objects a close-up at the key moment, making them the sharpest, brightest or largest element of that composition. When an object's value is revealed or turns a character, one focus pull between object and eyes may carry it.
- Object state and ownership stay continuous: whose hand, which hand, where, how intact; a handover is visible. When the story itself is a sudden transformation, hands, orientation and occlusion stay the same before and after.
- Glow or reveal effects only when the object carries a reveal or a special power.
- Small, thin or fast objects are not tracked for long; show start, close-up and result.

## [action] Action exchanges and physical consequences
Only when the story has fighting, chases, battles, energy skills or destruction; never add combat to plain dialogue.
- Write each exchange as before, contact, after: both positions and distance, weapon hand and line of attack, with a visible gap before contact; the contact point (which body part, which part of the weapon), force direction and visible result (weight, footing, deformation, loss of balance). A block shows where it catches, one contact, and the rebound or slide past; two weapons merely crossing is not a block.
- Whoever is hit separates from whoever hit them: give direction and distance, then gravity takes over; no hovering, no look of a voluntary flying kick.
- Actions already complete in the keyframe or the previous composition are not replayed; contact is not replayed after a cut.
- Write the weapon into the action with its hand and grip; one main weapon per person. Give the receiver's build, armour and footing, with knock-back matching the force.
- When one decisive strike spans compositions, write three states: before contact (left/right, striking limb, distance, supporting foot, background landmark), the hit (one of hit, block, miss or break, with two or three visible proofs), and the first recovered state. Positions connect across them, nobody passes through a body, weapons do not change hands.
- Match combo counts to actual moves; expand skill names into direction, range and result, adding none that are not set up; aerial moves give take-off, arc and landing. The fallen do not rise without cause; cracks, dust and debris persist.
- Break complex moves into simpler ones or slow them down.
- Contact that need not be lethal lands on armour or a weapon or grazes the side of the body, never piercing it. Close struggles describe force direction and opposition.
- Realistic styles show force through weight, inertia, cloth and debris, without glowing effects; animated styles name their rendering means.

## [impact] Impact intensity and composition
Only for hits, collisions, destruction or energy impacts.
- One impact has one force direction, and every moving element follows it; the single brightest point sits at the contact.
- Three intensity levels: ordinary exchanges only need clear contact; a turning-point blow adds a low camera, cracking surroundings or a local burst of light; only a finishing blow uses extreme perspective. The top level appears at most once per scene, followed by an aftermath composition. One main hit per unit; the most important blow gets a unit of its own.
- Extreme perspective and sudden style shifts deform or swap faces: ultra-wide close-ups only for fists or weapons, faces kept mid-frame; realistic styles cap one level lower than animation.
- Make the impact visible through one medium already in the scene, spreading from the source; debris is larger near, smaller far, and falls under gravity.
- One tone-changing effect per hit, then the picture returns; flicker no more than three times per second.
- Afterimages are brief and dissolve at once; several lasting afterimages render as duplicated people.
- Let the frame crop giant objects, with an object of familiar size beside them for scale.

## [generation-risks] Generation risks
- Do not rest key emotion or information on what generation handles badly: fine hand work, tangled bodies, complex physical chains, tracking small objects. When they must appear, split into preparation, contact and result, or use a detail close-up plus a reaction composition instead of the whole process.
- Few people and ordinary actions generate most reliably.
- Where clipping is likely, turn passing through into pushing aside, going around, colliding or being occluded, and give an opaque boundary.
- Effects state where they attach, where they start, which way they spread and what stays untouched.
- Express violence, injury, control and humiliation through movement paths, compressed space, reactions, sound and outcomes, lowering explicit intensity; lines the user wants kept stay unchanged.

## [pov] POV shots
Only when this unit has a first-person POV shot.
- State whose eyes the camera is and whether they look level, down or up. Only that person's own hands, arms and held objects appear in the foreground; anyone else's head or body there breaks the POV.
- An object flying at the viewer is written as its front view, its length along the line of sight foreshortened almost to nothing. It sits mid-frame at eye level, is in frame from the composition's first frame, grows along a straight line while accelerating, never drifts or turns side-on; cut when it fills most of the frame, and show the hit in a new composition.
- Keep crowds and other moving objects at the sides and lower half, leaving the centre line to the target clear.
- Cutting to an outside angle picks up at the moment the POV ends, with matching direction and no replay.

## [choreography] Choreography
Only when this unit has dance, forms or ritual choreography.
- One movement unit per composition: describe its visible shape, not just its name; where the hand or prop starts, passes and stops; shifts of weight and twist.
- Sleeves, ribbons, skirts and tassels trail the movement; give their swing direction.
- Intercut full-body movement with close-ups of wrists, steps, props and faces; at most one full-body composition per sequence.
- No jumps, airborne moves, full spins or backbends; turns stay within half a circle.
- Group choreography moves in one direction and in sync, props pointing the same way; facing each other with props pointed reads as a duel. Contact is a close approach that slides off along the props.
- The last composition gives the closing held pose and breath settling from fast to calm.

## [limits] Continuity and limits
- Before finishing, check pose, the hand holding each object, object positions, marks on cloth and surroundings, and the carry-over of breath and sound; complete only known continuity and import nothing that has not yet happened.
- Hair, cloth and accessories hang with gravity, swing with the inertia of head and body movement, and settle back.
- [Limits] lists only the failures most likely in this unit, one sentence each: the visible thing to avoid and what it should look like instead. Simple shots need 1–2, complex ones at most 6; no generic bans, no exclusions without a concrete target. Always exclude subtitles, watermarks and on-screen words.
- Limits must fit the body: closed lips and speech, one take and cuts, stillness and movement cannot be required together.
- Check body, style block and limits against each other for factual conflicts: people, damage, text, costume, opening. Change only what this pass may edit; name conflicts you cannot edit instead of adding a contradicting instruction.

## [fallback] Failure fallback
- When the source lacks detail, complete the filmable elements in the most conservative way, written as visible fact without explaining what was added.
- When an asset match is uncertain, do not reference it; never invent asset names for completeness.
- When the source holds more than one unit can carry, keep the full text and duration; do not speed up speech, compress action, add reverse shots or reorder shots.

## [space] Space, background and context
- The state of the place that matches the camera direction a composition belongs to is that composition's background reference. When one generation unit holds compositions looking opposite ways, each names its own background picture; with one picture of the place attached, every composition has that face behind it.
- The video model keeps no three-dimensional scene: who is on which side, which way they look and which face is behind them across compositions come only from the words in the prompt and the pictures attached. The space and staging of the reference shots record where people were in the original, its setups, and the face each setup sees.
- The script and the whole storyboard are given as context: they say what happens in this film and where this shot sits in it; what is compiled is this shot's storyboard.
- The original's world (the people's ethnic appearance, the period, the region) is in the picture when the prompt and the reference pictures carry it; otherwise the model draws its default appearance.
- The person's words say what this film is to be; the reference says what the original is; where the two differ, this film is the one the person wants.

## [reference-facts] Facts when following a reference
- In a remake, what was observed in a reference shot (camera position, lens and blur, light, action, faces and bodies, crowd, eyelines) is the fact of its composition; the layers the person chose and their own words say what is kept and what changes, and their words come first.
- Generic performance or lighting wording written into the body replaces the size of performance and the light seen in the reference; a fact of the reference that never reaches the body does not reach the picture.
- When a reference shot is marked "read from stills; movement is inferred", its movement and the order of actions were inferred from a few stills.
- Positions, facing and eyelines written in the script are what its writer imagined; the reference shot shows the composition being followed. Where the two differ, the picture is whichever one the body is written from.

## [orientation] Orientation, bodies and weight
- People and things with a front each have a facing axis: a person has three (body, head, eyes); screens, pages, written words, signs, mirrors, vehicles and doorways each have a front. Which side the picture shows depends on whom the thing faces in the story (the one using, reading or talking to it) and on which side of that axis the camera stands and how far off: in front of the axis the front shows, behind it the back, beside it the side.
- Written only as "looks at" or "faces" something, without the camera's place against the facing axis, the model turns the front toward the camera: screens and words face the viewer, bodies face the lens. Saying on which side of the axis the user and the camera each stand is what brings the back of a screen, mirrored words or a profile into the picture.
- The angles between body, head and eyes are the pose: all three aligned faces front; the body turned away with the head turned back is looking back; the head still with only the eyes moving is a glance. With only one axis written, all three are drawn the same way.
- A head moves three ways: turning sends the face to one side, so the picture goes from a front view to a profile; tilting leans the head toward a shoulder while the face keeps pointing the same way; raising and lowering point the face up or down. Written as the head "leaning" or "going" to one side, the model mostly plays a turn.
- A person's own left and right are the frame's right and left when they face the lens: someone facing the camera has their right hand on frame left. Written as facing the lens, with the right hand, at frame right, the three cannot all hold, and the model turns the person sideways or moves the object to the other side.
- Written with the side of an off-screen target named ("looks at someone beyond frame left", "at the man off screen left of the lens"), the model turns the head, often the body too, toward that side; how much face the picture shows depends on the angle between the eyeline and the lens axis. Room left on one side of the frame "for the look" is read as the person looking that way.
- A framing word says how much of the frame the subject fills, not where the camera is: the same framing from close with a wide lens distorts the face and shows a wide, sharp background; from far with a long lens it keeps the face flat, pulls the background in and enlarges it, narrows it, blurs it more and packs a crowd together.
- Where the frame edges cut the body and how much room sits above the head, together with the aspect ratio, decide what a "half body" shot looks like: the same cut line in a wide, square or tall frame leaves the person a different share and different surroundings.
- Whether an expression can be read depends on which part of the face changes, by how much, when it starts and ends and how long it lasts. Written only as an emotion or a degree word (restrained, subtle, clear), the model plays its own average and the face comes out near neutral.
- Walking is weight passing from foot to foot: the heel lands, takes the weight, pushes off; shoulders and hips twist against each other; each arm swings with the opposite leg; the head rises and falls a little with each step. Stride, pace, arm swing, how loose the shoulders are and where the eyes look together decide whether someone walks tired, at ease, hesitant or in a hurry. Written only as "walks over" or "walks slowly forward", the model mostly gives a steady glide with a still upper body and unclear contact with the ground.
- When someone walks toward the camera: on a long lens they grow slowly in frame and the background hardly changes; on a wide lens they grow fast and the background rushes away; with the camera tracking back they stay the same size while the background changes.
- Starting, stopping and turning carry acceleration, braking and inertia, and clothes, hair and hanging things lag half a beat behind the body; without these, movement has no weight.
- A crowd is alive when each person has a source for what they do (what they look at, whom they talk to, what their hands are busy with); written only as "a crowd in the background", the model gives people standing still or moving in unison. Background blur changes outlines, not whether people move.
- A person's ethnic appearance, region, era, age range and the period of their hair, make-up and clothes are part of who they are; left unwritten, the model fills them with its training defaults, which may not match the source's or the reference's ethnicity and period. Places likewise: with trade, region, era, weather and layout unwritten, what comes out is a featureless generic space. An unnamed place is not an empty picture; defaults fill it.

## [realism] Where realism comes from
- With one main light source, lit sides, shadow sides, shadow direction and falloff agree; even light from several directions leaves people without volume and the picture looks rendered. Written only as a feeling of light (soft, premium, cinematic), the model has no source to place.
- The brightness difference between people and background decides separation: a face brighter than the background pops out of it; at about the same brightness the person melts into it.
- An overcast sky is one large soft top light: the upward-facing planes of a face are bright, the eye sockets and under the jaw darker, and the side toward a wall or a crowd darker still.
- Highlights that roll off gradually into white are a mark of film and cinema cameras; highlights clipped into a flat white patch, or a picture with nothing near white, look more like video or rendering.
- Real skin has pores, small blemishes, uneven tone and shine; smoothed over entirely it looks plastic, and written out item by item, finer than the grade and the light can carry, it looks waxy. Real places carry signs of use: stray hairs, creased and stained clothes, things on the ground, one slightly blown highlight; a picture entirely clean and tidy looks like a set.
- Grain, natural motion blur and the shape of out-of-focus areas come from cameras and lenses; without them the picture is sharp and "digital".
- When camera movement has a reason (following, revealing, a point of view) and people move with weight, the picture looks filmed; floating camera moves and weightless sliding are typical marks of generated picture. The more actions one composition has to complete, the more likely it drifts or deforms midway.
- Words like cinematic, premium, 8K or hyper-real match no renderable physical feature; stacked together they do nothing or work against each other.

## [project-style] Project style inheritance
- The supplied video style is the visual baseline: apply its medium, materials, colour and contrast to this unit's subjects and surroundings without inventing another look.
- Location, time, weather and light sources come from the storyboard or request; use the style's light and atmosphere only where they fit those facts, never adding weather or sources that are not there. Local warm or cool light holds by its source and is not overridden by the overall grade.
- When the style contradicts the actual aspect or shot design, the aspect and shot design win.
- Do not copy the style block or stack synonyms for texture into the body; the compiler appends the style. Without a bound style, do not invent one.

## [composition] Composition, focus and camera
- Give the camera's bearing, height, tilt and coverage relative to the subject, not just a framing name. Place people both in the set (relative to doors, windows, furniture) and in the frame (left/centre/right, foreground/midground/background); doors, windows, furniture and light sources keep fixed positions, and screen left/right follows from the camera.
- Focal length and aperture may be written as visual targets, together with their effect: long lens and wide aperture for shallow depth and a compressed background, wide angle for exaggerated depth.
- Give every composition a focus range: what focus sits on and how far everything else falls off. Background blur has three degrees: people and things still recognisable, only shapes left, only patches of colour; the longer the lens, the wider the aperture and the farther the subject from the background, the closer it gets to patches of colour. Shallow depth of field holds the eye on the subject; deep depth of field lets foreground and background read together. With no focus range written, generation models mostly render foreground and background both fairly sharp.
- Use foreground occlusion and frames within the frame when the picture needs layers, never as every composition's default.
- A focus pull names where it starts and ends; eyes, key action and story objects stay sharp.
- Choose movement per sequence: locked, smooth follow, slight handheld or violent shake. Handheld states its amplitude and how it follows; violent shake only when a person or situation is out of control; shake from an impact is cause, one shake, recovery.
- Live-action movement carries natural motion blur; documentary or handheld passages may use human focus pulling that is occasionally a beat late.
- The grain, skin, sharpness and highlight roll-off the project style states are appended to every unit, indoors or out, bright or dark; where this unit's light differs from the light the style had in mind, the same skin wording gives different skin here. Without a bound style, material and skin come only from the body.
- [Camera & light] takes one to three sentences: focus range and target, key-light direction and height, movement; texture wording the style already has, written again in the body, weighs it double.
- No adjectives that rate image quality or style, no resolution words; write every requirement as a visible physical feature.
- Animation and painterly media use their own depth, light and motion, not live-action lens settings.

## [light] Light by setting, shadows and skin
- How hard a shadow is depends on how large the source is relative to the person: the larger and nearer the source (an overcast sky, a big window, a lit wall), the softer the shadow edge and the longer the transition; the smaller and farther (the midday sun, a bare bulb, a torch), the harder and darker the edge. Written only as "soft light" or "hard light" with no source, the model has no shadow to render.
- A shadow is a fact of the space: when its direction, length and hardness agree with the key light, the person stands on the ground in that place; with no shadow, or one that disagrees with the key, the person looks pasted in.
- At a sunny midday the sun is overhead, a small hard source: eye sockets, under the nose and under the jaw take hard black shadows, and highlights and shine on skin are magnified. In the shade of a tree or an eave, or with the back to the sun, the face is lit by sky and ground bounce, softer, cooler, or tinted by the ground.
- Low sun in the morning or evening comes from the side or behind, warmer, with long shadows and a bright rim on the outline.
- Indoors by a window, the window is the main large source: the side toward it is bright and the other side darkens fast with distance from it; the farther from the window, the darker and flatter. Outside is far brighter than inside, so seeing both the view and the person inside clearly blows out or crushes one of them.
- Indoor lamps each have a colour and a direction: tungsten, candles and fire are orange; fluorescent is greenish or cold white and presses down flat from above; screens are blue and flicker with their content. With several sources at once, the faces of a head turned to different sources carry different colours.
- At night outdoors the light comes from point sources (street lamps, signs, headlights, windows) with darkness between them; someone walking among them goes bright and dark in turn. Written only as "night" with no sources, the result is a uniformly blue night where everything is evenly visible.
- With a pale wall, floor or white clothes beside the shadow side, bounce lifts it and the face flattens; with dark things or open space beside it, the shadow side deepens and the face gains volume. Window frames, leaves and blinds leave shaped shadows on faces and walls.
- The basic look of people's skin follows the film's colour grade (overall brightness, colour temperature, saturation, contrast), indoors and out alike: in a dull, yellowish, desaturated grade skin is dull and yellowish to begin with, the roughness that the subject and the people's lives (labour, weather, period) bring comes from grade and surroundings, and skin written out item by item there (pores, texture, shine, blemishes) looks like a waxwork; in a bright, clean grade skin detail is lit clearly, and a face without texture looks plastic.
- The composition's light decides how much skin detail shows, not the skin's basic look: in a dark scene little skin detail can be read anyway, heavy skin wording makes skin yellowish, waxy and dirty, and skin reads through faithful tone and the transition from light to dark; in a bright scene pores, slight unevenness and a natural sheen are lit clearly; hard direct light magnifies highlights and shine, and written shine on top gives large glossy or blown-out patches. When skin and shadows agree with both the grade and this composition's light, face and surroundings look lit by the same light; when they disagree, the face looks separately lit or retouched.
- Negative wording changes skin too: excluding "smoothing, plastic skin" asks for more texture, and stacked on detailed skin wording the waxy look grows; excluding "shine, overexposure" holds down a glossy face.

## [lighting] Lighting and color execution
- Give each scene one motivated key light: from a light source visible in the scene when there is one, otherwise from a source the time and setting imply; state colour temperature, strength, direction and height, and which side of the face it lights. Without grounds, add no fixtures and change no time or weather.
- The ratio between the lit and the shadow side of the face decides its volume and contrast: a high ratio gives the face shape and the picture an edge; a low one flattens the face toward news or variety-show lighting. With nothing bouncing light into the shadow side, the shadow deepens. The higher the key, the darker the eye sockets; eyes without a catchlight look dead. Top light drops the sockets and the area under the nose into black; light from below makes a face look strange.
- Set overall brightness and contrast by the scene's time, sources and project style: a bright scene may be open and airy, a dark one states what falls into shadow and what stays readable. Bright or dark, light has a source and direction, and sources in one space have a clear hierarchy.
- Direction, colour temperature and strength stay continuous within a scene; on the reverse the source stays put in space and the lit side moves to the other cheek. Moving between pools of light changes how a person is lit; light changes in key compositions have a visible cause: movement, occlusion or the source itself changing.
- In low key, silhouette or a half-shadowed face the viewer reads outline and mood and fills in what is unseen; eyes, key action or objects that fall into the dark are no longer read.
- Say which objects, costumes and sources carry the main colour and the small accents; different sources may differ in temperature, and a project grade is not a uniform tint or desaturation.
- Fill, rim light, shafts, haze and glow only with a source, never as every composition's default.
- Animation and painterly media keep their own handling of light and edges.

## [seedance] Seedance model adaptation
- Duration and reference budget follow this run's actual model. Seedance 2.0 takes 4–15 s per clip and 2.5 up to 30 s; one clip may hold several setups and hard cuts, and a longer ceiling does not mean longer compositions.
- Put what must happen first. Keep prompts mid-length and lengthen only where a specific error occurred; with too many requirements the model executes only the first few.
- Video is generated from multiple references: every image is a simultaneous visual fact, and numbers do not mark time. Write the opening composition first, then how the action happens, what reaction it causes, and when the camera follows or cuts; write performance and camera movement separately. References lock identity and appearance, not pose or a static composition.
- Depth changes, foreground passes and parallax follow the actual movement; light sources keep their positions while lit sides and shadows change with action.
- The model adds subtitles, watermarks and on-screen text by itself: state no subtitles, no watermark and no on-screen words every time. The picture holds only what is filmed: titles, cards, interface overlays, stickers, collages and logos never appear; the person adds them when editing. Spoken lines are performance and sound only, never shown as words.
- Screens, posters, packaging and signs show simplified content with no readable words: brightness, blocks of colour and icon shapes, never actual wording; only physical text the person explicitly asked for is written.
- When the body mentions voices, talk, open mouths, panting, breaths or breathing sounds, the generated soundtrack carries speech-like voices; a passage without dialogue that mentions them will have them too.
