/** What each model call of `reference.analyze` returns. Fields a model cannot observe are left empty, never guessed. */
import { z } from 'zod'

import { jsonOutputParser } from '../../../../../lib/ai/json-output'

/** Observed text is kept whole: a field never cuts what the model saw (docs/design/agent-plaza/30 §A4). */
const words = (_usual: number) => z.string().default('')

export const UnitShotSchema = z.object({
  index: z.number().int().positive(),
  framing: words(120),
  angle: words(120),
  camera: words(300),
  action: words(600),
  content: words(1_200),
  /** Names of the people, places and objects in the shot, as listed in `cast`. */
  cast: z.array(z.string()).default([]),
  transition: words(160),
  onScreenText: words(400),
  speech: words(800),
  sound: words(300),
  /** Where the words in `speech` came from; empty when there are none. */
  speechSource: z.enum(['audio', 'subtitle', '']).default(''),
  /** What the category words leave out (docs/design/agent-plaza/30 §A6); empty when not seen. */
  position: z.string().optional().describe('Where the camera stands relative to the subject: side, height, distance; where the frame edges cut the body and the headroom'),
  lens: z.string().optional().describe('Evidence of the focal length (perspective, compression), where focus lies and how far the rest falls off'),
  performance: z.string().optional().describe('Faces and bodies over time: which parts of the face change, from what to what, when and for how long; the directions of body, head and eyes; gait, weight, pace and arm swing'),
  crowd: z.string().optional().describe('What the people around the subjects are each doing, looking at or saying'),
  gaze: z.string().optional().describe('Where each eyeline falls against the lens; whose view the shot is and which shot it answers'),
  light: z.string().optional().describe('Where the key light comes from, the bright and dark sides of the faces, and how bright the subjects are against the background'),
  /** `graphic` when the frame is filled by something added in the edit rather than filmed. */
  layer: z.enum(['footage', 'graphic']).default('footage'),
})
export type UnitShot = z.infer<typeof UnitShotSchema>

export const UnitCastSchema = z.object({
  /** Who or what it is, the same whatever it wears or however it is lit. */
  name: z.string().min(1).max(120),
  type: z.enum(['character', 'scene', 'prop']),
  /** What stays the same: a person's face, hair and build; a place's layout; an object's shape. */
  description: words(1_200),
  /** How it looks in this part: outfit, indoor or outdoor, time of day, open or closed. */
  look: words(400),
})

/** Something the edit laid over or in place of the picture, in the pieces where it shows. */
export const UnitOverlaySchema = z.object({
  kind: z.string().min(1).max(60),
  description: words(800),
  text: words(400),
  shots: z.array(z.number().int().positive()).max(400).default([]),
})
export type UnitOverlay = z.infer<typeof UnitOverlaySchema>

/** One segment (watched) or batch (read from stills). */
export const UnitOutputSchema = z.object({
  shots: z.array(UnitShotSchema).max(400),
  cast: z.array(UnitCastSchema).default([]),
  overlays: z.array(UnitOverlaySchema).default([]),
  notes: words(800),
})
export type UnitOutput = z.infer<typeof UnitOutputSchema>
export const parseUnitOutput = jsonOutputParser(UnitOutputSchema)

/** The first summary layer of a long video: one section of about a minute. */
export const SectionOutputSchema = z.object({
  label: z.string().min(1).max(120),
  purpose: words(600),
  pacing: words(400),
  tone: words(400),
  beats: z.array(z.object({ label: z.string().min(1).max(120), shots: words(40), text: words(800) })).default([]),
})
export type SectionOutput = z.infer<typeof SectionOutputSchema>
export const parseSectionOutput = jsonOutputParser(SectionOutputSchema)

/** The whole-film layers, written from the shots (and section summaries). */
export const SynthesisOutputSchema = z.object({
  overview: z.object({
    pacing: words(800),
    tone: words(600),
    medium: words(200),
    structure: z.array(z.object({ label: z.string().min(1).max(120), firstShot: z.number().int().positive(), lastShot: z.number().int().positive(), purpose: words(600) })).default([]),
  }),
  style: z.object({ look: words(1_200), palette: words(600), lighting: words(600), lens: words(600), motion: words(600), editing: words(600), typography: words(400), avoid: words(600) }),
  cast: z.array(z.object({
    id: z.string().min(1).max(60),
    type: z.enum(['character', 'scene', 'prop']),
    name: z.string().min(1).max(120),
    description: words(1_200),
    /** Every name the shots used for it. */
    aliases: z.array(z.string()).default([]),
    /** Its looks, each with the shots it has it in; one look when it never changes. */
    states: z.array(z.object({ label: z.string().min(1).max(120), description: words(800), shots: z.array(z.number().int().positive()).max(2_000).default([]) })).default([]),
  })).default([]),
  narrative: z.object({
    logline: words(800),
    beats: z.array(z.object({ label: z.string().min(1).max(120), shots: words(40), text: words(800) })).default([]),
    hook: words(600),
    callToAction: words(400),
  }),
  audio: z.object({ voice: words(400), music: words(400), notes: words(600) }),
  /** The continuous spaces and how each is staged (docs/design/agent-plaza/34 §5.1); a shot is a slice of one setup. */
  staging: z.array(z.object({
    label: z.string().min(1).max(120),
    shots: z.array(z.number().int().positive()).max(2_000).default([]),
    layout: words(1_200).describe('Where each subject is in the space, how far apart, who faces whom'),
    axis: words(800).describe('The line of the relationship and the side of it each setup is on'),
    crowd: words(800).describe('Where the groups are, how many, how dense, in ranks or loose, still or moving, how far from the leads'),
    movement: words(800).describe('Who moves from where to where across the shots'),
    setups: z.array(z.object({
      label: z.string().min(1).max(120),
      shots: z.array(z.number().int().positive()).max(2_000).default([]),
      camera: words(800).describe('Where the camera stands: which side of the axis, facing which way, height, distance'),
      sees: words(800).describe('The face of the space behind and around the subjects from here'),
      screen: words(800).describe('Who is on which side of the frame; which way eyelines and movement point on screen'),
    })).default([]),
  })).default([]),
  /** The world the picture shows (docs/design/agent-plaza/34 §5.7). */
  world: z.object({
    people: words(600).describe('The ethnic appearance of the people as seen'),
    era: words(400).describe('The time the clothes, objects, vehicles and buildings point to'),
    region: words(400).describe('The place the land, buildings and signs point to'),
  }).default({ people: '', era: '', region: '' }),
  limitations: z.array(z.string()).default([]),
})
export type SynthesisOutput = z.infer<typeof SynthesisOutputSchema>
export const parseSynthesisOutput = jsonOutputParser(SynthesisOutputSchema)
