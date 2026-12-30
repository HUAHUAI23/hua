import { AudioRegionsSchema, MAX_COMPOSITION_CLIPS } from '../media/composition.schemas'
import { z } from 'zod'
import { AiFailureDetailsSchema } from '../../schemas/model-call'

export type HandoffShot = { status: string; videoMediaObjectId?: string | undefined }

/** Current storyboard outputs only. Historical takes cannot fill a missing shot. */
export function readyForFirstHandoff(shots: readonly HandoffShot[]) {
  return shots.length > 0 && shots.every((shot) => shot.status === 'succeeded' && !!shot.videoMediaObjectId?.trim())
}

const id = z.string().trim().min(1).max(200)
export const EditClipSchema = z.object({
  id,
  shotId: id.optional(),
  take: z.object({ mediaObjectId: id, taskId: id.optional(), nodeId: id.optional() }),
  in: z.number().int().nonnegative().max(3_600_000),
  out: z.number().int().positive().max(3_600_000),
  note: z.string().max(2_000),
  audio: z.enum(['keep', 'mute']).default('keep'),
  /**
   * Editing beyond the source range (docs/design/agent-plaza/40 §3.3); each one is absent when unused.
   * `reframe`: the picture is cropped around (x, y), the centre as a share of width and height, and
   * enlarged `zoom` times to fill the frame. `speed`: playback rate (the sound keeps its pitch).
   * `holdMs`: the last frame stays on screen this long after the range. `audioShiftMs`: the sound cut
   * at this clip's start sits this far from the picture cut, negative when this clip's sound starts
   * under the previous picture, positive when the previous clip's sound runs on under this picture.
   * `dissolveMs`: this clip dissolves in over the end of the previous one, which shortens the edit by as much.
   */
  reframe: z.object({ zoom: z.number().min(1).max(4), x: z.number().min(0).max(1).default(0.5), y: z.number().min(0).max(1).default(0.5) }).optional(),
  speed: z.number().min(0.25).max(4).optional(),
  holdMs: z.number().int().min(0).max(10_000).optional(),
  audioShiftMs: z.number().int().min(-5_000).max(5_000).optional(),
  dissolveMs: z.number().int().min(0).max(3_000).optional(),
  lastEditedBy: z.enum(['person', 'agent']).optional(),
})
export const EditSchema = z.object({
  mode: z.enum(['storyboard', 'free']).default('storyboard'),
  clips: z.array(EditClipSchema).max(MAX_COMPOSITION_CLIPS),
  audioRegions: AudioRegionsSchema.optional(),
  notes: z.string().max(10_000).optional(),
})
export const SaveEditSchema = z.object({
  baseVersion: z.number().int().nonnegative(),
  edit: EditSchema,
  state: z.enum(['draft', 'review']).optional(),
})
export const EditVersionSchema = z.object({
  documentId: id, version: z.number().int().positive(), baseVersion: z.number().int().nonnegative(),
  state: z.enum(['draft', 'review', 'finalized']),
  by: z.enum(['person', 'agent', 'system']), at: z.string().datetime(), hash: z.string(),
  edit: EditSchema,
  finalizedBy: z.enum(['person', 'agent']).optional(),
})
export type EditClip = z.infer<typeof EditClipSchema>
export type Edit = z.infer<typeof EditSchema>
export type EditVersion = z.infer<typeof EditVersionSchema>
export type SaveEdit = z.infer<typeof SaveEditSchema>
export type EditAuthor = 'person' | 'agent'
export interface EditConflict { clipId: string; field: string; base: unknown; current: unknown; incoming: unknown }
export interface EditChange { clipId?: string; field: string; before?: unknown; after?: unknown }
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const fields = ['shotId', 'take', 'in', 'out', 'note', 'audio', 'reframe', 'speed', 'holdMs', 'audioShiftMs', 'dissolveMs'] as const

export function diffEdit(before: Edit, after: Edit): EditChange[] {
  const result: EditChange[] = []
  const old = new Map(before.clips.map(clip => [clip.id, clip]))
  const next = new Map(after.clips.map(clip => [clip.id, clip]))
  for (const [clipId, clip] of old) {
    const changed = next.get(clipId)
    if (!changed) result.push({ clipId, field: 'deleted', before: clip })
    else for (const field of fields) if (!equal(clip[field], changed[field])) result.push({ clipId, field, before: clip[field], after: changed[field] })
  }
  for (const [clipId, clip] of next) if (!old.has(clipId)) result.push({ clipId, field: 'added', after: clip })
  if (!equal(before.clips.map(clip => clip.id), after.clips.map(clip => clip.id))) result.push({ field: 'order', before: before.clips.map(clip => clip.id), after: after.clips.map(clip => clip.id) })
  for (const field of ['mode', 'notes', 'audioRegions'] as const) if (!equal(before[field], after[field])) result.push({ field, before: before[field], after: after[field] })
  return result
}

/** Merge independent fields; deletion/edit and competing order changes remain explicit conflicts. */
export function mergeEdit(base: Edit, current: Edit, incoming: Edit, author: EditAuthor): { edit: Edit; conflicts: EditConflict[] } {
  const conflicts: EditConflict[] = []
  const choose = (clipId: string, field: string, b: unknown, c: unknown, i: unknown): unknown => {
    if (equal(c, i) || equal(b, i)) return c
    if (equal(b, c)) return i
    conflicts.push({ clipId, field, base: b, current: c, incoming: i })
    return c
  }
  const maps = [base, current, incoming].map(edit => new Map(edit.clips.map(clip => [clip.id, clip])))
  const [bm, cm, im] = maps as [Map<string, EditClip>, Map<string, EditClip>, Map<string, EditClip>]
  const merged = new Map<string, EditClip>()
  for (const clipId of new Set([...bm.keys(), ...cm.keys(), ...im.keys()])) {
    const b = bm.get(clipId), c = cm.get(clipId), i = im.get(clipId)
    if (!b || !c || !i) {
      const chosen = choose(clipId, 'clip', b, c, i) as EditClip | undefined
      if (chosen) merged.set(clipId, { ...chosen, ...(!equal(chosen, c) ? { lastEditedBy: author } : {}) })
      continue
    }
    const clip = { ...c }
    for (const field of fields) {
      const value = choose(clipId, field, b[field], c[field], i[field])
      if (value === undefined) delete (clip as unknown as Record<string, unknown>)[field]
      else (clip as unknown as Record<string, unknown>)[field] = value
    }
    if (fields.some(field => !equal(clip[field], c[field]))) clip.lastEditedBy = author
    merged.set(clipId, clip)
  }
  // Additions never turn an independent reorder into a conflict: compare only surviving base IDs.
  const common = new Set(base.clips.filter(clip => cm.has(clip.id) && im.has(clip.id)).map(clip => clip.id))
  const order = (edit: Edit) => edit.clips.filter(clip => common.has(clip.id)).map(clip => clip.id)
  const selectedOrder = choose('', 'order', order(base), order(current), order(incoming)) as string[]
  const preferred = equal(selectedOrder, order(incoming)) ? incoming : current
  const ids = preferred.clips.map(clip => clip.id).filter(clipId => merged.has(clipId))
  // Insert independent additions at their nearest surviving predecessor, preserving relative order.
  for (const edit of [current, incoming]) for (const [index, clip] of edit.clips.entries()) {
    if (!merged.has(clip.id) || ids.includes(clip.id)) continue
    const predecessor = edit.clips.slice(0, index).reverse().find(item => ids.includes(item.id))
    ids.splice(predecessor ? ids.indexOf(predecessor.id) + 1 : 0, 0, clip.id)
  }
  const regions = (edit: Edit) => new Map(edit.audioRegions?.map(region => [region.id, region]))
  const bAudio = regions(base), cAudio = regions(current), iAudio = regions(incoming)
  const audioRegions = [...new Set([...cAudio.keys(), ...iAudio.keys(), ...bAudio.keys()])].flatMap(id => {
    const selected = choose(id, 'audioRegions', bAudio.get(id), cAudio.get(id), iAudio.get(id)) as ReturnType<typeof bAudio.get>
    return selected ? [selected] : []
  })
  const notes = choose('', 'notes', base.notes, current.notes, incoming.notes) as string | undefined
  return { edit: { mode: choose('', 'mode', base.mode, current.mode, incoming.mode) as Edit['mode'],
    ...(audioRegions.length ? { audioRegions } : {}), clips: ids.map(clipId => merged.get(clipId)!), ...(notes !== undefined ? { notes } : {}) }, conflicts }
}

/** How long a clip lasts on the timeline: its source range at its speed, then its held last frame. */
export const clipSpanMs = (clip: Pick<EditClip, 'in' | 'out' | 'speed' | 'holdMs'>): number =>
  Math.max(0, Math.round((clip.out - clip.in) / (clip.speed ?? 1))) + (clip.holdMs ?? 0)

export interface TimelineClip { index: number; start: number; span: number; end: number; dissolveMs: number }
/**
 * Where every clip sits on the timeline. A dissolve overlaps the end of the previous clip, so the clip
 * starts that much earlier; it is at most the shorter of the two clips, and the first clip has none.
 */
export function editTimeline(edit: Pick<Edit, 'clips'>): TimelineClip[] {
  const placed: TimelineClip[] = []
  for (const [index, clip] of edit.clips.entries()) {
    const span = clipSpanMs(clip), previous = placed[index - 1]
    const dissolveMs = previous ? Math.max(0, Math.min(clip.dissolveMs ?? 0, previous.span - previous.dissolveMs, span)) : 0
    const start = previous ? previous.end - dissolveMs : 0
    placed.push({ index, start, span, end: start + span, dissolveMs })
  }
  return placed
}
export const editDurationMs = (edit: Pick<Edit, 'clips'>): number => editTimeline(edit).at(-1)?.end ?? 0
/** The source time shown `offsetMs` into a clip on the timeline: past its range, the held last frame. */
export const sourceAtOffset = (clip: Pick<EditClip, 'in' | 'out' | 'speed'>, offsetMs: number): number =>
  Math.max(clip.in, Math.min(clip.out, clip.in + Math.max(0, offsetMs) * (clip.speed ?? 1)))
/** The timeline offset within a clip where a source time is shown. */
export const offsetAtSource = (clip: Pick<EditClip, 'in' | 'out' | 'speed'>, sourceMs: number): number =>
  Math.max(0, Math.round((Math.max(clip.in, Math.min(clip.out, sourceMs)) - clip.in) / (clip.speed ?? 1)))
export const snapToFrame = (ms: number, fps = 30): number => Math.round(Math.round(ms * fps / 1000) * 1000 / fps)

export const TakeSchema = z.object({
  id, shotId: id, nodeId: id, taskId: id, mediaObjectId: id, index: z.number().int().positive(),
  createdAt: z.string().datetime(), durationMs: z.number().int().nonnegative().optional(), fps: z.number().positive().optional(),
  current: z.boolean(), stale: z.boolean(), viewed: z.boolean(), missing: z.boolean().optional(),
  proxyMediaObjectId: id.optional(), spriteMediaObjectId: id.optional(),
  sprite: z.object({ width: z.number(), height: z.number(), columns: z.number(), intervalMs: z.number(), frames: z.number() }).optional(),
  reshoot: z.object({ sourceMediaObjectId: id, fromMs: z.number(), toMs: z.number() }).optional(),
  /** What the latest viewing of the whole take found, for choosing ranges: its summary, measured hard cuts, usable spans and defects. */
  observed: z.object({
    summary: z.string(), cuts: z.array(z.number()).optional(),
    usable: z.array(z.object({ from: z.number(), to: z.number(), note: z.string() })),
    defects: z.array(z.object({ from: z.number(), to: z.number(), kind: z.string(), note: z.string() })),
  }).optional(),
})
export type Take = z.infer<typeof TakeSchema>
export const TakePageSchema = z.object({ items: z.array(TakeSchema).max(100), nextCursor: z.string().optional(), draft: EditSchema.optional() })
export type TakePage = z.infer<typeof TakePageSchema>
export const TakeQuerySchema = z.object({ shotId: id.optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).default(40) })
export const EditResponseSchema = z.object({ current: EditVersionSchema.nullable(), corrections: z.array(z.string()).optional(), merged: z.boolean().optional() })
export const EditConflictSchema = z.object({ clipId: z.string(), field: z.string(), base: z.unknown().optional(), current: z.unknown().optional(), incoming: z.unknown().optional() })
export const SaveEditResponseSchema = z.union([
  EditResponseSchema.extend({ current: EditVersionSchema }),
  z.object({ conflict: z.literal(true), current: EditVersionSchema, conflicts: z.array(EditConflictSchema), incoming: EditSchema }),
])
export const EditHistorySchema = z.object({ items: z.array(z.object({ version: z.number().int().positive(), by: z.enum(['person', 'agent', 'system']), at: z.string().datetime(), hash: z.string().nullable() })), nextBefore: z.number().optional() })
export const EditHistoryQuerySchema = z.object({ before: z.coerce.number().int().positive().optional(), limit: z.coerce.number().int().min(1).max(50).default(20) })
export const FinalizeEditSchema = z.object({ gateId: z.string().min(1).max(200).optional(), version: z.number().int().positive(), expectedHash: z.string().min(1).max(200).optional() })

// Vision models commonly omit fields, use JSON null for unknown facts, or
// leave an empty list out of their response. Normalize only those unknowns at
// the contract boundary. Time bounds remain required: inventing a timestamp
// would turn an incomplete observation into a false edit decision.
/**
 * A model may write a fact as a list ("people": ["a woman", "a man"]) or as named parts; every item is
 * kept, in order, as text (docs/design/agent-plaza/40 §4.4).
 */
export const observedTextOf = (value: unknown): string | undefined => {
  if (value == null) return undefined
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) { const items = value.map(observedTextOf).filter((item): item is string => Boolean(item?.trim())); return items.length ? items.join('；') : undefined }
  if (typeof value === 'object') { const items = Object.entries(value as Record<string, unknown>).flatMap(([key, item]) => { const text = observedTextOf(item); return text?.trim() ? [`${key}：${text}`] : [] }); return items.length ? items.join('；') : undefined }
  return undefined
}
const optionalObservedText = z.preprocess(observedTextOf, z.string().optional())
const observedText = z.preprocess(value => observedTextOf(value) ?? '', z.string())
/** A newer observation a model may leave out entirely (docs/design/agent-plaza/30 §A6). */
const extraObservedText = z.preprocess(observedTextOf, z.string().optional())
const observedList = <T extends z.ZodTypeAny>(item: T) => z.preprocess(value => value == null ? [] : value, z.array(item).max(500))
const observedSpan = z.object({ from: z.number().finite().nonnegative(), to: z.number().finite().nonnegative() })

export const MediaObservationSchema = z.object({
  picture: observedList(observedSpan.extend({ place: observedText, people: observedText, action: observedText, expression: observedText, camera: observedText, words: optionalObservedText, body: extraObservedText, gaze: extraObservedText, lens: extraObservedText, light: extraObservedText })),
  defects: observedList(observedSpan.extend({ kind: observedText, note: observedText })),
  usable: observedList(observedSpan.extend({ note: observedText })),
  sound: z.preprocess(value => value == null ? {} : value, z.object({
    speech: observedList(observedSpan.extend({ text: optionalObservedText })),
    pauses: observedList(observedSpan),
    recognized: z.boolean().nullable().optional().transform(value => value ?? false),
  })),
  summary: observedText.pipe(z.string().max(12_000)),
  /**
   * Hard cuts measured in the file (absolute seconds), not seen by the model: where one
   * composition of a generated take ends and the next begins. Absent on observations made before
   * they were measured, and when the measurement failed.
   */
  cuts: z.preprocess(value => value == null ? undefined : value, z.array(z.number().finite().nonnegative()).max(200).optional()),
})
export type MediaObservation = z.infer<typeof MediaObservationSchema>

export const MediaViewingFailureSchema = z.object({
  code: z.string().min(1).max(100),
  stage: z.enum(['watch', 'observe', 'validate', 'compare', 'deliver']),
  message: z.string().max(600),
  issues: z.array(z.string().max(200)).max(12).optional(),
  details: AiFailureDetailsSchema.optional(),
  /** What actually went wrong when it was not the model: the tool's own words, paths taken out. */
  cause: z.string().max(4_000).optional(),
})
export type MediaViewingFailure = z.infer<typeof MediaViewingFailureSchema>
export const MediaViewingResultSchema = z.object({
  mediaObjectId: id,
  range: z.tuple([z.number().nonnegative(), z.number().nonnegative()]),
  method: z.enum(['video', 'frames', 'audio', 'waveform']),
  cached: z.boolean(),
  result: MediaObservationSchema,
  tokens: z.number().nonnegative(),
  fallbackReason: z.string().optional(),
  /** How long the whole material is, so a range can be read against it. */
  sourceDurationMs: z.number().int().nonnegative().optional(),
})
export type MediaViewingResult = z.infer<typeof MediaViewingResultSchema>
export const WatchObservationSchema = z.union([
  MediaViewingResultSchema.extend({ id, comparison: z.string().optional(), comparisonFailure: MediaViewingFailureSchema.optional(), retriedAfter: z.string().max(4_000).optional() }),
  // Accept results already persisted by older workers, which only recorded an error string.
  z.object({ id, mediaObjectId: id.optional(), error: z.string(), failure: MediaViewingFailureSchema.optional(), retriedAfter: z.string().max(4_000).optional() }),
])
export type WatchObservation = z.infer<typeof WatchObservationSchema>
export const WatchChainResultSchema = z.object({ observations: z.array(WatchObservationSchema).min(1).max(40) })

export const WatchTargetSchema = z.union([
  /**
   * `rangeMs`: milliseconds of the take's own time, the unit of the edit's in and out. Calls written
   * before the unit was named sent `range` in seconds; they are read as what they meant.
   */
  z.preprocess(value => {
    if (!value || typeof value !== 'object' || !('take' in value) || !('range' in value) || 'rangeMs' in value) return value
    const { range, ...rest } = value as { range?: unknown }
    return Array.isArray(range) && range.length === 2 && range.every(item => typeof item === 'number') ? { ...rest, rangeMs: range.map(item => Math.round(item * 1000)) } : value
  }, z.object({ take: id, rangeMs: z.tuple([z.number().nonnegative(), z.number().positive()]).optional() })),
  z.object({ shot: id, takes: z.enum(['all', 'current']).default('current') }),
  /** The cuts of the saved edit, or of `edit` when given: an edit can be looked at before it is saved. */
  z.object({ cuts: z.union([z.literal('all'), z.array(id).min(1).max(MAX_COMPOSITION_CLIPS)]), edit: EditSchema.optional() }),
  z.object({ finalCut: z.literal(true) }),
  z.object({ asset: id, compare: z.boolean().optional().describe('Compare observations to the asset description and user requirements. Omit for factual viewing.') }),
])
export type WatchTarget = z.infer<typeof WatchTargetSchema>

export const PickupDetailsSchema=z.object({
  request:z.string().trim().min(1).max(4000),
  type:z.enum(['regenerate','insert','closeup','environment','extend','audio','upload']).optional(),
  title:z.string().trim().max(200).optional(),reason:z.string().max(2000).optional(),alternative:z.string().max(2000).optional(),
  shotId:id.optional(),references:z.array(id).max(24).optional(),
  timeline:z.object({version:z.number().int().nonnegative(),clipId:id,previous:id.optional(),next:id.optional(),
    startMs:z.number().int().nonnegative(),endMs:z.number().int().nonnegative(),sourceInMs:z.number().optional(),sourceOutMs:z.number().optional()}).optional()
})
export const PickupDecisionSchema=z.object({requestId:z.string(),revision:z.number().int().positive(),note:z.string().max(2000).optional()})
export const PickupRecordSchema=PickupDetailsSchema.extend({
  id:z.string(),revision:z.number(),state:z.enum(['pending','declined','confirmed','cancelled','returned']),
  requirementsVersion:z.number(),note:z.string().optional(),prior:z.string().optional(),question:z.string().optional(),reply:z.string().optional(),
  batches:z.array(z.object({id:z.string(),status:z.string(),done:z.number(),total:z.number(),failed:z.number()})),
  plans:z.array(z.object({id:z.string(),status:z.string(),gate:z.string().nullable()})),
})
export type PickupRecord=z.infer<typeof PickupRecordSchema>
// Historical requests retain their original kind. New commissions are always for footage.
const FootageRequest = PickupDetailsSchema.extend({
  type: z.enum(['regenerate','insert','closeup','environment','extend']).optional(),
})
export const roomCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('handoff'),brief:z.string().trim().min(1).max(60000).optional(),advice:z.string().max(4000).optional() }),
  z.object({ action: z.literal('materials'), before: z.number().int().positive() }),
  z.object({ action: z.literal('read'), overview: z.boolean().optional(), mediaBefore: z.number().int().positive().optional(), eventBefore: z.number().int().positive().optional(), version: z.number().int().positive().optional() }),
  z.object({ action: z.literal('write'), baseVersion: z.number().int().positive(), text: z.string().min(1).max(60000) }),
  FootageRequest.extend({action:z.literal('pickup'),prior:z.string().optional()}),
  FootageRequest.extend({action:z.literal('revise'),requestId:z.string(),revision:z.number().int().positive()}),
  z.object({action:z.literal('confirm'),items:z.array(PickupDecisionSchema).min(1).max(64)}),
  PickupDecisionSchema.extend({action:z.literal('decline')}),
  z.object({action:z.literal('question'),requestId:z.string(),text:z.string().trim().min(1).max(2000)}),
  z.object({action:z.literal('reply'),requestId:z.string(),revision:z.number().int(),text:z.string().trim().min(1).max(2000)}),
  z.object({ action: z.literal('return'), outcome:z.enum(['fulfilled','declined','failed','partial']).optional(), requestId: z.string().min(1), result: z.string().min(1).max(4000) }),
  z.object({ action: z.literal('source'), sourceId:z.string().min(1), offset:z.number().int().nonnegative().default(0), limit:z.number().int().min(1).max(12000).default(4000) }),
  z.object({ action: z.literal('add'), name: z.string().trim().max(512).optional(), mediaObjectId: z.string().min(1).max(200) }),
  z.object({ action:z.literal('cancel'),requestId:z.string().min(1) }),
  z.object({ action:z.literal('audio'),mediaObjectId:z.string().min(1) }),
])
export type RoomCommand = z.infer<typeof roomCommand>
export const RoomMaterialsSchema = z.object({
  mediaCount: z.number().int().optional(),
  sourceCount: z.number().int().optional(),
  nextMediaBefore: z.number().int().positive().optional(),
  media: z.array(z.object({ media: z.string(), name:z.string().optional(), kind: z.string().nullable(), duration: z.number().nullable(), missing: z.boolean(), version: z.number().int().optional(), node:z.string().nullable(), task: z.string().nullable(), output: z.number().nullable() })),
})
export const RoomResponseSchema = RoomMaterialsSchema.extend({
  nextEventBefore: z.number().int().positive().optional(),
  workStatus:z.string(),paused:z.boolean(),goal:z.string().optional(),pickups:z.array(PickupRecordSchema),
  handoffs:z.number(),activeJobs:z.number(),exporting:z.boolean(),
  editorId: z.string(), parentId:z.string(), sources:z.array(z.object({sourceId:z.string(),name:z.string(),hash:z.string(),characters:z.number(),mediaObjectId:z.string().optional()})), document: z.object({ version: z.number(), text: z.string(), by: z.string() }),
  versions: z.array(z.number()), events: z.array(z.object({ id:z.string().optional(), action:z.string(), requestId:z.string().optional(), status:z.string().optional(), job:z.string().optional(),output:z.object({media:z.string(),duration:z.number().nullable().optional(),source:z.object({version:z.number()}).passthrough()}).optional(), outputs:z.array(z.object({media:z.string().nullish(),task:z.string().nullish(),status:z.string().nullish()}).passthrough()).optional(), by:z.string().optional(), outcome:z.string().optional(), request: z.string().optional(), result: z.string().optional() })),
  attachments: z.array(z.object({handle:z.string(), name:z.string(), mediaObjectId:id})).optional(),

})
export type EditingRoom=z.infer<typeof RoomResponseSchema>
export const RoomSourceSchema = z.object({ sourceId:z.string(), name:z.string(), text:z.string(), hash:z.string(), offset:z.number(), total:z.number(), nextOffset:z.number().optional(),mediaObjectId:z.string().optional() })
export const AudioMeasurementSchema = z.object({
  durationMs:z.number().positive(),peakDb:z.number().nullable(),waveform:z.array(z.number()),
  silence:z.array(z.object({startMs:z.number(),endMs:z.number()})),
})
export const RoomRequestSchema = z.object({requestId:z.string().uuid(),command:roomCommand})
