/**
 * A reference video and what was read from it (docs/design/agent-plaza/11 §3). The breakdown is in
 * layers so a remake can follow some of them (the look, the camera, the story) and leave the rest:
 * `focus` names the layers followed, `castMapping` says who in the reference becomes whom.
 */
import { z } from 'zod'

import { compileInputDigest } from '../series/shot-compile-inputs'

const line = (max: number) => z.string().trim().max(max)
/**
 * Observed text is kept whole (docs/design/agent-plaza/30 §A): a fact the model wrote is never cut
 * to fit a field. The number documents the usual size only.
 */
const text = (_usual: number) => z.string().trim().default('')

export const REFERENCE_FOCUS = ['style', 'camera', 'narrative', 'structure', 'cast'] as const
export const ReferenceFocusSchema = z.enum(REFERENCE_FOCUS)
export type ReferenceFocus = z.infer<typeof ReferenceFocusSchema>

/** How a shot was read: by watching the video, from three stills, or not at all (its batch failed). */
export const ReferenceMethodSchema = z.enum(['video', 'frames', 'none'])
export type ReferenceMethod = z.infer<typeof ReferenceMethodSchema>

export const ReferenceShotSchema = z.object({
  /** R{index}: stable for this analysis. */
  index: z.number().int().positive(),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  /** 景别: extreme wide … extreme close-up, as words. */
  framing: text(120),
  angle: text(120),
  /** 运镜: what the camera does, with its speed and direction. */
  camera: text(300),
  action: text(600),
  content: text(1_200),
  castIds: z.array(line(60)).max(20).default([]),
  /** Which look each subject has in this shot, for subjects with several. */
  castStates: z.array(z.object({ castId: line(60).min(1), stateId: line(20).min(1) })).max(20).optional(),
  transition: text(160),
  onScreenText: text(400),
  speech: text(800),
  sound: text(300),
  /**
   * What each shot is made of beyond its category words (docs/design/agent-plaza/29 B3, 30 §A6),
   * each optional and empty when not seen: where the camera stands and the frame's edges, the lens
   * and focus, the people's faces and bodies over time, the crowd, the eyelines against the lens and
   * whose view the shot is, and the light.
   */
  position: z.string().trim().optional(),
  lens: z.string().trim().optional(),
  performance: z.string().trim().optional(),
  crowd: z.string().trim().optional(),
  gaze: z.string().trim().optional(),
  light: z.string().trim().optional(),
  method: ReferenceMethodSchema,
  /** The piece's stills on one sheet (three side by side on older analyses). */
  sheetMediaId: line(200).optional(),
  /** Carries on the piece before without a cut: one long shot split for reading (docs/design/agent-plaza/19 §C1). */
  continuous: z.boolean().optional(),
  /** The picture stands still: a freeze frame or a graphic held on screen. */
  hold: z.boolean().optional(),
  /** Where `speech` came from: the sound track (transcribed) or on-screen subtitles. */
  speechSource: z.enum(['audio', 'subtitle']).optional(),
  /** `graphic` when what fills the frame is added in the edit (a card, a collage, a meme panel), not filmed. */
  layer: z.enum(['footage', 'graphic']).optional(),
  /** The camera setup of the staging this shot is taken from (docs/design/agent-plaza/34 §5.1), e.g. `P1A`. */
  setup: line(20).optional(),
})
export type ReferenceShot = z.infer<typeof ReferenceShotSchema>

/**
 * What the edit laid over or in place of the filmed picture: titles, captions, stickers, picture-in-
 * picture, collages, comparison panels, end cards. Never cast: who appears in a graphic is part
 * of the graphic.
 */
export const ReferenceOverlaySchema = z.object({
  id: line(20).min(1),
  kind: text(60),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  description: text(800),
  /** Its words, verbatim. */
  text: text(400),
  shots: z.array(z.number().int().positive()).max(2_000).default([]),
})
export type ReferenceOverlay = z.infer<typeof ReferenceOverlaySchema>

/** Words heard in the sound track, with when (seconds from the start of the film). */
export const ReferenceTranscriptLineSchema = z.object({ start: z.number().nonnegative(), end: z.number().nonnegative(), text: text(2_000) })

export const ReferenceCastTypeSchema = z.enum(['character', 'scene', 'prop'])
/**
 * One look of a subject: an outfit, indoor or outdoor, a hair or make-up change for a person; a time
 * of day or a use for a place; open or closed for an object. Same subject, never a new one.
 */
export const ReferenceCastStateSchema = z.object({
  /** S{index} within its subject. */
  id: line(20).min(1),
  label: line(120).min(1),
  /** What differs in this look; what never changes stays in the subject's description. */
  description: text(800),
  shots: z.array(z.number().int().positive()).max(2_000).default([]),
})
export type ReferenceCastState = z.infer<typeof ReferenceCastStateSchema>
/** A subject of the reference: one person, place or object, whatever it wears or however it is lit. */
export const ReferenceCastSchema = z.object({
  id: line(60).min(1),
  type: ReferenceCastTypeSchema,
  name: line(120).min(1),
  /** What stays the same across its looks: a person's face, hair, build; a place's layout; an object's shape. */
  description: text(1_200),
  shots: z.array(z.number().int().positive()).max(2_000).default([]),
  /** Its looks, numbered S1…; one when it never changes, none on older analyses (one look, the description). */
  states: z.array(ReferenceCastStateSchema).default([]),
})
export type ReferenceCast = z.infer<typeof ReferenceCastSchema>

/**
 * One camera setup of a continuous space (docs/design/agent-plaza/34 §5.1): where the camera stands
 * and which way it looks, what face of the space is behind the subjects from there, and where people
 * fall in its frame. Shots from one setup share that face; opposite setups see the other one.
 */
export const ReferenceSetupSchema = z.object({
  /** `P{space}{letter}`, e.g. P1A. */
  id: line(20).min(1),
  label: line(120).min(1),
  shots: z.array(z.number().int().positive()).max(2_000).default([]),
  /** Where it stands: which side of the axis, facing which way, height and distance. */
  camera: text(800),
  /** What is behind and around the subjects from here: the face of the space this setup sees. */
  sees: text(800),
  /** Who falls on which side of the frame, which way eyelines and movement point on screen. */
  screen: text(800),
})
export type ReferenceSetup = z.infer<typeof ReferenceSetupSchema>

/**
 * A continuous space of the reference and how it is staged (docs/design/agent-plaza/34 §5.1): the
 * people's places and the camera's setups together, which the shots are slices of.
 */
export const ReferenceSpaceSchema = z.object({
  /** `P{index}`. */
  id: line(20).min(1),
  label: line(120).min(1),
  shots: z.array(z.number().int().positive()).max(2_000).default([]),
  /** Where each subject is in the space, how far apart, who faces whom. */
  layout: text(1_200),
  /** The line of the relationship and the side of it the setups keep or cross. */
  axis: text(800),
  /** Where the groups are, how many, how dense, in ranks or loose, still or moving, how far from the leads. */
  crowd: text(800),
  /** Who moves from where to where over the scene. */
  movement: text(800),
  setups: z.array(ReferenceSetupSchema).max(40).default([]),
})
export type ReferenceSpace = z.infer<typeof ReferenceSpaceSchema>

/** The world the reference shows (docs/design/agent-plaza/34 §5.7): who the people look like, when and where. */
export const ReferenceWorldSchema = z.object({
  /** The people's ethnic appearance as seen. */
  people: text(600),
  /** The time the clothes, objects, vehicles and buildings point to. */
  era: text(400),
  /** The place the land, buildings and signs point to. */
  region: text(400),
})
export type ReferenceWorld = z.infer<typeof ReferenceWorldSchema>

export const ReferenceSectionSchema = z.object({ label: line(120).min(1), start: z.number().nonnegative(), end: z.number().nonnegative(), purpose: text(600) })

export const ReferenceBreakdownSchema = z.object({
  overview: z.object({
    durationSeconds: z.number().nonnegative(),
    aspect: line(20).optional(),
    shotCount: z.number().int().nonnegative(),
    averageShotSeconds: z.number().nonnegative(),
    pacing: text(800),
    structure: z.array(ReferenceSectionSchema).max(60).default([]),
    tone: text(600),
    /** What it was made with: live action, game engine footage, 3D animation, 2D animation, screen recording… */
    medium: text(200),
  }),
  style: z.object({
    look: text(1_200),
    palette: text(600),
    lighting: text(600),
    lens: text(600),
    motion: text(600),
    editing: text(600),
    typography: text(400),
    avoid: text(600),
  }),
  shots: z.array(ReferenceShotSchema).max(2_000),
  /** The reference's spaces and their staging; empty on older analyses. */
  staging: z.array(ReferenceSpaceSchema).max(60).default([]),
  /** Empty on older analyses. */
  world: ReferenceWorldSchema.default({ people: '', era: '', region: '' }),
  cast: z.array(ReferenceCastSchema).max(200).default([]),
  overlays: z.array(ReferenceOverlaySchema).max(400).default([]),
  narrative: z.object({
    logline: text(800),
    beats: z.array(z.object({ label: line(120).min(1), shots: line(40).default(''), text: text(800) })).max(60).default([]),
    hook: text(600),
    callToAction: text(400),
  }),
  audio: z.object({ voice: text(400), music: text(400), notes: text(600) }).default({ voice: '', music: '', notes: '' }),
  /** The sound track transcribed, when a speech model was available; empty otherwise. */
  transcript: z.array(ReferenceTranscriptLineSchema).max(2_000).default([]),
  /** What was not observed, stated so nothing downstream treats a guess as a fact. */
  limitations: z.array(z.string().trim()).default([]),
})
export type ReferenceBreakdown = z.infer<typeof ReferenceBreakdownSchema>

/** Who or what in the reference becomes what in the new video. */
export const ReferenceCastUseSchema = z.object({
  castId: line(60).min(1),
  use: z.enum(['keep', 'replace', 'drop']),
  /** Ref of the asset (or asset state) that takes its place, for `replace`. */
  asset: line(200).optional(),
  /** What the person said about it, in their words. */
  note: line(400).optional(),
})
export type ReferenceCastUse = z.infer<typeof ReferenceCastUseSchema>

export const ReferenceProbeSchema = z.object({
  durationSeconds: z.number().nonnegative(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  fps: z.number().positive().optional(),
  hasAudio: z.boolean(),
  /** Spans without sound, in seconds; the rest of the track carries voice, music or effects. */
  silence: z.array(z.object({ start: z.number().nonnegative(), end: z.number().nonnegative() })).max(2_000).optional(),
})

export const ReferenceStatusSchema = z.enum(['analyzing', 'ready', 'failed'])

export const EpisodeReferenceSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  episodeId: z.string(),
  sourceMediaObjectId: z.string(),
  sourceName: z.string(),
  status: ReferenceStatusSchema,
  /** `mixed` when some segments were watched and others read from stills. */
  method: z.enum(['video', 'frames', 'mixed']).optional(),
  model: z.string().optional(),
  probe: ReferenceProbeSchema.optional(),
  version: z.number().int().nonnegative(),
  focus: z.array(ReferenceFocusSchema).default([]),
  castMapping: z.array(ReferenceCastUseSchema).default([]),
  /** The person allows clips of the reference to be sent to the video model as references. */
  allowMediaReference: z.boolean().default(false),
  breakdown: ReferenceBreakdownSchema.optional(),
  overviewSheetIds: z.array(z.string()).default([]),
  progress: z.object({ done: z.number().int().nonnegative(), total: z.number().int().nonnegative(), stage: z.string() }).optional(),
  error: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type EpisodeReference = z.infer<typeof EpisodeReferenceSchema>

export const UpdateReferenceBreakdownSchema = z.object({ expectedVersion: z.number().int().nonnegative(), breakdown: ReferenceBreakdownSchema })
export type UpdateReferenceBreakdown = z.infer<typeof UpdateReferenceBreakdownSchema>

export const UpdateReferenceUseSchema = z.object({
  focus: z.array(ReferenceFocusSchema).max(REFERENCE_FOCUS.length).optional(),
  castMapping: z.array(ReferenceCastUseSchema).max(200).optional(),
  allowMediaReference: z.boolean().optional(),
})
export type UpdateReferenceUse = z.infer<typeof UpdateReferenceUseSchema>

/**
 * Seconds of the reference that were filmed: its length without the shots a graphic fills (cards,
 * screens, end cards). A remake makes picture only, so this is the length it can follow.
 */
export const referenceFilmedSeconds = (breakdown: Pick<ReferenceBreakdown, 'shots' | 'overview'>): number => {
  if (!breakdown.shots.length) return breakdown.overview.durationSeconds
  const filmed = breakdown.shots.filter(shot => shot.layer !== 'graphic').reduce((total, shot) => total + Math.max(0, shot.end - shot.start), 0)
  return Math.round(filmed * 10) / 10
}

/** Share of the film the sound track carries something (voice, music, effects) above which unheard words count as missing. */
const SOUNDING_SHARE = 0.3

/**
 * What became of the reference's spoken words: `heard` from the sound track, `subtitles` read off the
 * picture, `missing` when the track sounds through much of the film but no words were recognised
 * (no speech model, or it failed), `none` when there is nothing to hear.
 */
export type ReferenceSpeechState = 'heard' | 'subtitles' | 'missing' | 'none'
export const referenceSpeechState = (breakdown: Pick<ReferenceBreakdown, 'shots' | 'transcript' | 'overview'>, probe?: Pick<z.infer<typeof ReferenceProbeSchema>, 'hasAudio' | 'silence' | 'durationSeconds'>): ReferenceSpeechState => {
  const spoken = breakdown.shots.filter(shot => shot.speech.trim())
  if (breakdown.transcript.length || spoken.some(shot => shot.speechSource === 'audio')) return 'heard'
  if (spoken.length) return 'subtitles'
  if (!probe?.hasAudio) return 'none'
  const duration = probe.durationSeconds || breakdown.overview.durationSeconds
  const silent = (probe.silence ?? []).reduce((total, span) => total + Math.max(0, span.end - span.start), 0)
  return duration > 0 && (duration - silent) / duration >= SOUNDING_SHARE ? 'missing' : 'none'
}

/**
 * The reference shots a storyboard shot follows, from its line `参考镜头: R3–R5` / `Reference
 * shots: R3, R5`. Empty when the shot names none.
 */
export const referenceShotsOf = (body: string): number[] => {
  const match = /^\s*(?:参考镜头|reference shots?)\s*[:：]\s*(.+)$/im.exec(body)
  if (!match) return []
  const shots = new Set<number>()
  for (const part of match[1]!.split(/[,，、;；\s]+/)) {
    const range = /^R?(\d+)\s*(?:[-–—~～至到]\s*R?(\d+))?$/i.exec(part.trim())
    if (!range) continue
    const from = Number(range[1]), to = Number(range[2] ?? range[1])
    for (let index = Math.min(from, to); index <= Math.max(from, to) && index - Math.min(from, to) < 200; index += 1) shots.add(index)
  }
  return [...shots].sort((a, b) => a - b)
}

const seconds = (value: number) => `${Number(value.toFixed(1))}s`

/**
 * The layers a remake follows, as text for the writing chains. Only the focused layers are written,
 * so what the person did not ask to follow (the reference's story, its people) cannot leak in.
 * Cast replacements are spelled out where the cast is named.
 */
export const renderReferenceBrief = (
  reference: Pick<EpisodeReference, 'breakdown' | 'focus' | 'castMapping' | 'sourceName'>,
  locale: 'en' | 'zh-Hans',
  /** Which sections to print, for a reader that asked for some (read_ref); every chain gets them all. */
  sections: readonly ReferenceFocus[] = REFERENCE_FOCUS,
): string => {
  const breakdown = reference.breakdown
  const zh = locale === 'zh-Hans'
  if (!breakdown || !sections.length) return ''
  const print = new Set(sections)
  const followed = reference.focus
  const uses = new Map(reference.castMapping.map(use => [use.castId, use]))
  const layerName = (layer: ReferenceFocus) => zh
    ? ({ style: '风格', camera: '运镜', narrative: '叙事', structure: '结构与节奏', cast: '出场' } as const)[layer]
    : layer
  const castName = (id: string, stateId?: string) => {
    const cast = breakdown.cast.find(item => item.id === id)
    const use = uses.get(id)
    if (!cast) return id
    const state = stateId ? cast.states.find(item => item.id === stateId)?.label : undefined
    if (use?.use === 'drop') return zh ? `${cast.name}（新片删去）` : `${cast.name} (dropped from the new video)`
    if (use?.use === 'replace' && use.asset) return zh ? `${use.asset}${state ? `·${state}` : ''}（替换参考片的${cast.name}）` : `${use.asset}${state ? ` · ${state}` : ''} (in place of the reference's ${cast.name})`
    return state ? `${cast.name}·${state}` : cast.name
  }
  const out: string[] = [zh
    ? `## 参考片「${reference.sourceName}」\n参考片共 ${breakdown.overview.shotCount} 个镜头（R1–R${breakdown.overview.shotCount}），${seconds(breakdown.overview.durationSeconds)}。`
    : `## Reference video "${reference.sourceName}"\nIt has ${breakdown.overview.shotCount} shots (R1–R${breakdown.overview.shotCount}), ${seconds(breakdown.overview.durationSeconds)}.`]
  // Every layer is shown as the fact it is; the person's choice says which ones the new video follows.
  out.push(followed.length
    ? zh ? `人选择让新片跟随参考片的：${followed.map(layerName).join('、')}。其余层同样是参考片的事实，写在这里供理解；人没有要求新片沿用它们。`
      : `The person chose for the new video to follow the reference's ${followed.map(layerName).join(', ')}. The other layers are facts of the reference too, given for understanding; the person did not ask the new video to keep them.`
    : zh ? '人还没有选择新片跟随参考片的哪些层；以下都是参考片的事实，供理解。' : 'The person has not chosen which layers the new video follows; everything below is fact of the reference, for understanding.')
  if (breakdown.overview.medium) out.push(`${zh ? '原片媒介' : 'Medium of the reference'}: ${breakdown.overview.medium}`)
  if (breakdown.overview.aspect) out.push(`${zh ? '原片画幅' : 'Frame of the reference'}: ${breakdown.overview.aspect}`)
  if (breakdown.overview.tone) out.push(`${zh ? '基调' : 'Tone'}: ${breakdown.overview.tone}`)
  const world = referenceWorldLine(breakdown.world, zh)
  if (world) out.push(world)
  if (print.has('structure')) {
    out.push(zh ? '### 结构与节奏' : '### Structure and pacing')
    out.push(`${zh ? '节奏' : 'Pacing'}: ${breakdown.overview.pacing}${zh ? `；平均镜头 ${seconds(breakdown.overview.averageShotSeconds)}` : `; average shot ${seconds(breakdown.overview.averageShotSeconds)}`}`)
    for (const section of breakdown.overview.structure) out.push(`- ${section.label} ${seconds(section.start)}–${seconds(section.end)}: ${section.purpose}`)
  }
  if (print.has('style')) {
    const style = breakdown.style
    out.push(zh ? '### 画面风格' : '### Look')
    for (const [label, value] of [[zh ? '质感' : 'Look', style.look], [zh ? '色彩' : 'Palette', style.palette], [zh ? '光线' : 'Lighting', style.lighting],
      [zh ? '镜头焦段' : 'Lens', style.lens], [zh ? '运动语言' : 'Motion', style.motion], [zh ? '剪辑与转场' : 'Editing', style.editing],
      [zh ? '避免' : 'Avoid', style.avoid]] as const) if (value) out.push(`- ${label}: ${value}`)
    // The reference's type is a fact of how it looked; the new video sets no words on screen.
    if (style.typography) out.push(`- ${zh ? '字幕版式（只用于理解原片；新片画面不出现文字）' : 'Type on screen (for understanding the reference only; the new video shows no words on screen)'}: ${style.typography}`)
  }
  if (print.has('narrative')) {
    const story = breakdown.narrative
    out.push(zh ? '### 叙事' : '### Narrative')
    if (story.logline) out.push(`${zh ? '梗概' : 'Logline'}: ${story.logline}`)
    if (story.hook) out.push(`${zh ? '钩子' : 'Hook'}: ${story.hook}`)
    for (const beat of story.beats) out.push(`- ${beat.label}${beat.shots ? ` (${beat.shots})` : ''}: ${beat.text}`)
    if (story.callToAction) out.push(`${zh ? '行动号召' : 'Call to action'}: ${story.callToAction}`)
    // What the reference said in words on the picture, as facts of its story: the new video makes no on-screen words.
    const written = breakdown.overlays.filter(overlay => overlay.text.trim() || overlay.description.trim())
    if (written.length) {
      out.push(zh ? '原片的画面文字与包装（只用于理解原片；新片画面不出现文字，需要时由文案改成台词或画面）：' : 'The reference\'s on-screen words and graphics (for understanding it only; the new video shows no words on screen, and the script turns what it needs into lines or picture):')
      for (const overlay of written) out.push(`- R${overlay.shots[0] ?? '?'}${overlay.shots.length > 1 ? `–R${overlay.shots[overlay.shots.length - 1]}` : ''} ${overlay.kind}${overlay.text.trim() ? `: 「${overlay.text.replace(/\s+/g, ' ')}」` : ''}${overlay.description.trim() ? ` — ${overlay.description}` : ''}`)
    }
    if (breakdown.audio.voice || breakdown.audio.music || breakdown.audio.notes) {
      out.push(`${zh ? '声音' : 'Sound'}: ${[breakdown.audio.voice, breakdown.audio.music, breakdown.audio.notes].filter(Boolean).join(zh ? '；' : '; ')}`)
    }
  }
  if (print.has('cast')) {
    out.push(zh ? '### 出场（参考片的主体；同一主体的不同外观是它的状态）' : '### Cast (the reference\'s subjects; one subject\'s different looks are its states)')
    for (const cast of breakdown.cast) {
      const use = uses.get(cast.id)
      const fate = use?.use === 'drop' ? (zh ? '新片删去' : 'dropped from the new video')
        : use?.use === 'replace' ? (zh ? `新片替换为 ${use.asset ?? '（待定）'}` : `replaced by ${use.asset ?? '(to be decided)'} in the new video`) : (zh ? '沿用' : 'kept')
      const original = use && use.use !== 'keep' ? (zh ? '参考片原貌：' : 'as it is in the reference: ') : ''
      out.push(`- ${cast.name} (${cast.type}): ${fate}${use?.note ? ` — ${use.note}` : ''}${cast.description ? `${zh ? '；' : '; '}${original}${cast.description}` : ''}`)
      for (const state of cast.states) {
        const range = state.shots.length ? ` (R${state.shots[0]}${state.shots.length > 1 ? `–R${state.shots[state.shots.length - 1]}` : ''})` : ''
        out.push(`  - ${zh ? '状态' : 'state'} ${state.label}${range}${state.description ? `: ${state.description}` : ''}`)
      }
    }
  }
  if (breakdown.staging.length && (print.has('camera') || print.has('structure') || print.has('narrative') || print.has('cast'))) {
    out.push(zh ? '### 空间与调度（参考片的空间、人物位置与机位；逐镜画面是它们的切片）' : '### Space and staging (the reference\'s spaces, where people are and where the camera stands; the shots are slices of these)')
    for (const space of breakdown.staging) out.push(referenceSpaceLines(space, zh))
  }
  if (print.has('camera') || print.has('structure') || print.has('narrative') || print.has('cast')) {
    out.push(zh ? '### 逐镜（参考镜头）' : '### Shot by shot (reference shots)')
    const setupLabel = referenceSetupLabeller(breakdown)
    for (const shot of breakdown.shots) out.push(referenceShotLines(shot, zh, (id, stateId) => castName(id, stateId), setupLabel))
  }
  if (breakdown.transcript.length) {
    out.push(zh ? '### 音轨转写' : '### Transcript of the sound')
    for (const line of breakdown.transcript) out.push(`- ${seconds(line.start)}–${seconds(line.end)} ${line.text}`)
  }
  if (breakdown.limitations.length) out.push(`${zh ? '未观察到或只能推断' : 'Not observed or only inferred'}: ${breakdown.limitations.join(zh ? '；' : '; ')}`)
  return out.join('\n')
}

/**
 * One reference shot with everything observed in it (docs/design/agent-plaza/30 §A2): its category
 * words, where the camera stands, the lens and focus, the light, who is in it and what happens, the
 * faces and bodies, the crowd, the eyelines, the words and the sound. Empty fields are left out.
 */
export const referenceShotLines = (shot: ReferenceShot, zh: boolean, castName: (id: string, stateId?: string) => string = id => id,
  setupLabel: (id: string) => string = id => id): string => {
  const marks = [shot.continuous ? (zh ? '接上一镜，同一连续镜头' : 'continues the shot before') : '', shot.hold ? (zh ? '画面静止' : 'picture stands still') : '',
    shot.layer === 'graphic' ? (zh ? '后期图形画面，新片不生成' : 'graphic added in the edit, not made in the new video') : '',
    shot.method === 'frames' ? (zh ? '由静帧读出，运动为推断' : 'read from stills; movement is inferred') : '',
    shot.method === 'none' ? (zh ? '未解析' : 'not analysed') : ''].filter(Boolean)
  const stateOf = new Map((shot.castStates ?? []).map(entry => [entry.castId, entry.stateId]))
  const who = shot.castIds.map(id => castName(id, stateOf.get(id))).join(zh ? '、' : ', ')
  const field = (label: string, value: string | undefined) => value?.trim() ? `  - ${label}: ${value.trim()}` : ''
  return [
    `- R${shot.index} ${seconds(shot.start)}–${seconds(shot.end)} (${seconds(shot.end - shot.start)})${marks.length ? ` [${marks.join(zh ? '；' : '; ')}]` : ''}`,
    field(zh ? '机位' : 'Setup', shot.setup ? setupLabel(shot.setup) : undefined),
    field(zh ? '景别与角度' : 'Framing and angle', [shot.framing, shot.angle].filter(Boolean).join(zh ? '，' : ', ')),
    field(zh ? '运镜' : 'Camera', shot.camera),
    field(zh ? '转场' : 'Transition', shot.transition),
    field(zh ? '机位与画框' : 'Camera position and frame edges', shot.position),
    field(zh ? '焦段与景深' : 'Lens and focus', shot.lens),
    field(zh ? '光' : 'Light', shot.light),
    field(zh ? '出场' : 'Who and what', who),
    field(zh ? '画面内容' : 'Picture', shot.content),
    field(zh ? '动作' : 'Action', shot.action),
    field(zh ? '表情与身体' : 'Faces and bodies', shot.performance),
    field(zh ? '群像' : 'Crowd', shot.crowd),
    field(zh ? '视线与镜头关系' : 'Eyelines and relation to other shots', shot.gaze),
    field(zh ? (shot.speechSource === 'subtitle' ? '台词（来自字幕）' : '台词') : (shot.speechSource === 'subtitle' ? 'Words (from subtitles)' : 'Words'), shot.speech),
    field(zh ? '画面文字' : 'On-screen words', shot.onScreenText),
    field(zh ? '声音' : 'Sound', shot.sound),
  ].filter(Boolean).join('\n')
}

/** The world the reference shows, as one line; empty when nothing was recorded. */
export const referenceWorldLine = (world: ReferenceWorld | undefined, zh: boolean): string => {
  const parts = world ? [[zh ? '人物外观' : 'people', world.people], [zh ? '年代' : 'era', world.era], [zh ? '地域' : 'region', world.region]]
    .filter(([, value]) => value?.trim()).map(([label, value]) => `${label}: ${value!.trim()}`) : []
  return parts.length ? `${zh ? '原片的世界（出处：参考片所见；标明推断的是从画面推断）' : 'The reference\'s world (source: seen in the reference; what is marked inferred was inferred from the picture)'}: ${parts.join(zh ? '；' : '; ')}` : ''
}

/** One space of the reference with its setups, everything recorded about it. */
export const referenceSpaceLines = (space: ReferenceSpace, zh: boolean): string => {
  const field = (indent: string, label: string, value: string | undefined) => value?.trim() ? `${indent}- ${label}: ${value.trim()}` : ''
  return [
    `- ${space.id} ${space.label}${space.shots.length ? ` (${space.shots.map(index => `R${index}`).join(zh ? '、' : ', ')})` : ''}`,
    field('  ', zh ? '人物位置与关系' : 'Where everyone is', space.layout),
    field('  ', zh ? '关系轴与机位所在一侧' : 'Axis and the side the camera keeps', space.axis),
    field('  ', zh ? '群像分布' : 'Groups', space.crowd),
    field('  ', zh ? '走位' : 'Movement', space.movement),
    ...space.setups.flatMap(setup => [
      `  - ${zh ? '机位' : 'setup'} ${setup.id} ${setup.label}${setup.shots.length ? ` (${setup.shots.map(index => `R${index}`).join(zh ? '、' : ', ')})` : ''}`,
      field('    ', zh ? '机位' : 'Camera', setup.camera),
      field('    ', zh ? '看到的一面' : 'What it sees', setup.sees),
      field('    ', zh ? '画面左右与方向' : 'Sides and directions on screen', setup.screen),
    ]),
  ].filter(Boolean).join('\n')
}

/** `P1A 女主单人` for a setup id, falling back to the id. */
export const referenceSetupLabeller = (breakdown: Pick<ReferenceBreakdown, 'staging'>) => {
  const labels = new Map(breakdown.staging.flatMap(space => space.setups.map(setup => [setup.id, `${setup.id} ${setup.label}`] as const)))
  return (id: string) => labels.get(id) ?? id
}

/** The spaces the given reference shots are in, whole: a shot is a slice of its space. */
export const referenceSpacesOf = (breakdown: Pick<ReferenceBreakdown, 'staging' | 'shots'>, shots: readonly number[]): ReferenceSpace[] => {
  const setups = new Set(breakdown.shots.filter(shot => shots.includes(shot.index) && shot.setup).map(shot => shot.setup!))
  return breakdown.staging.filter(space => space.shots.some(index => shots.includes(index)) || space.setups.some(setup => setups.has(setup.id)))
}

/**
 * What a storyboard shot takes from the reference when it is compiled, as a change marker: the
 * camera of the reference shots it names (when the camera is followed) and whether their clip may
 * be bound. Undefined when the shot follows nothing, so the compiler and the state agree.
 */
export const referenceFollowDigest = (
  reference: Pick<EpisodeReference, 'id' | 'focus' | 'allowMediaReference' | 'breakdown' | 'status'> | undefined,
  shots: readonly number[],
): string | undefined => {
  if (!reference || reference.status !== 'ready' || !reference.breakdown || !shots.length) return undefined
  const followed = reference.breakdown.shots.filter(shot => shots.includes(shot.index))
    .map(shot => [shot.index, shot.framing, shot.angle, shot.camera, shot.transition, shot.position, shot.lens, shot.light, shot.content, shot.action,
      shot.performance, shot.crowd, shot.gaze, shot.sound, Number((shot.end - shot.start).toFixed(1)), ...(shot.setup ? [shot.setup] : [])])
  // The space a shot is a slice of, and the world, are what the compiler reads beside it: a change to them is a change to the shot.
  const spaces = referenceSpacesOf(reference.breakdown, shots)
  const world = reference.breakdown.world
  return compileInputDigest([reference.id, [...reference.focus].sort(), reference.allowMediaReference, followed,
    ...(spaces.length ? [spaces] : []), ...(world && (world.people || world.era || world.region) ? [world] : [])])
}
