/**
 * How a reference video is divided for analysis (docs/design/agent-plaza/11 §3.4). Pure: the cut
 * list in, the plan out, so the sizes are tested without ffmpeg or a model.
 */

/**
 * One piece of the reference: R{index}. Usually a shot from cut to cut; a long shot is split into
 * pieces (docs/design/agent-plaza/19 §C1). `continuous` marks a piece that carries on the one
 * before without a cut (the same camera move); `hold` marks a frozen picture (a freeze frame, a
 * still graphic held on screen).
 */
export interface ReferenceCut { index: number; start: number; end: number; continuous?: boolean; hold?: boolean }

/** A scene-change candidate: when, and how strong the change (ffmpeg's scene score, 0–1). */
export interface SceneChange { time: number; score: number }
export interface TimeSpan { start: number; end: number }

/** A span the video model watches at once: whole shots, at most `maxSeconds` unless one shot is longer. */
export interface VideoSegment { index: number; start: number; end: number; shots: number[] }

/** Shots read together from their stills. */
export interface FrameBatch { index: number; shots: number[] }

export const MIN_SHOT_SECONDS = 0.4
export const VIDEO_SEGMENT_SECONDS = 120
export const SUMMARY_SECTION_SECONDS = 60
/** A shot longer than this is split into pieces at freezes and soft picture changes. */
export const SUB_SEGMENT_SECONDS = 8
/** A piece made by splitting is never shorter than this; a shorter one joins its neighbour. */
export const MIN_PIECE_SECONDS = 2
/** One still per this many seconds of a piece (at least {@link MIN_FRAMES_PER_PIECE}; a hold gets one). */
export const FRAME_INTERVAL_SECONDS = 2
export const MIN_FRAMES_PER_PIECE = 3
/** At most this many stills on a stored sheet (a 3×2 grid): the sheet the panel shows for a piece. */
export const MAX_FRAMES_PER_SHEET = 6
/**
 * The stills an analysis reads, taken from the source when the analysis runs (never stored): two a
 * second, at least four per piece, so a two-second shot still shows where a turn of the head or a
 * reaction starts, peaks and settles. A sheet holds at most 16 (a 4×4 grid).
 */
export const ANALYSIS_FRAME_INTERVAL_SECONDS = 0.5
export const MIN_ANALYSIS_FRAMES_PER_PIECE = 4
export const MAX_ANALYSIS_FRAMES_PER_SHEET = 16
/** A stills request carries at most about this many stills, so one request stays the size it was. */
export const MAX_FRAMES_PER_CALL = 72
/**
 * With `quality` viewing each still is its own source-resolution image: a request carries at most
 * this many, so a long piece is read over several requests instead of in smaller stills.
 */
export const QUALITY_FRAMES_PER_CALL = 16
export const framesPerCall = (detail: 'quality' | 'economy'): number => detail === 'quality' ? QUALITY_FRAMES_PER_CALL : MAX_FRAMES_PER_CALL
/** The whole film's stills stay within this: past it the interval widens instead of failing. */
export const MAX_FRAMES = 600
/** A stills request covers at most about this much of the film … */
export const BATCH_SECONDS = 60
/** … and at most this many sheets (one per piece). */
export const MAX_SHEETS_PER_CALL = 12
/** A freeze shorter than this is not a hold worth its own piece. */
export const MIN_HOLD_SECONDS = 2
/** The adaptive thresholds for cuts, strongest first. */
export const CUT_THRESHOLDS = [0.3, 0.2, 0.12] as const
/** The weakest change that still marks a place to split a long shot. */
export const SOFT_CHANGE_SCORE = 0.06

const round = (value: number) => Number(value.toFixed(3))

/**
 * Shots from scene-change times: changes are sorted and deduplicated, and a shot shorter than
 * {@link MIN_SHOT_SECONDS} (a flash, a detector double-hit) is merged into the shot before it.
 */
export const planShots = (changes: readonly number[], durationSeconds: number): ReferenceCut[] => {
  const bounds: number[] = [0]
  for (const time of [...changes].filter(value => value > 0 && value < durationSeconds).sort((a, b) => a - b)) {
    if (time - bounds[bounds.length - 1]! >= MIN_SHOT_SECONDS) bounds.push(time)
  }
  // A last shot too short to stand is folded into the one before it.
  if (bounds.length > 1 && durationSeconds - bounds[bounds.length - 1]! < MIN_SHOT_SECONDS) bounds.pop()
  return bounds.map((start, index) => ({ index: index + 1, start: round(start), end: round(bounds[index + 1] ?? durationSeconds) }))
}

/**
 * Segments for the video model: consecutive shots up to {@link VIDEO_SEGMENT_SECONDS}, always ending
 * on a cut. A single shot longer than the limit is a segment of its own.
 */
export const videoSegments = (cuts: readonly ReferenceCut[], maxSeconds = VIDEO_SEGMENT_SECONDS): VideoSegment[] => {
  const segments: VideoSegment[] = []
  let current: VideoSegment | undefined
  for (const cut of cuts) {
    if (current && cut.end - current.start <= maxSeconds) {
      current.end = cut.end
      current.shots.push(cut.index)
      continue
    }
    current = { index: segments.length + 1, start: cut.start, end: cut.end, shots: [cut.index] }
    segments.push(current)
  }
  return segments
}

/**
 * Batches for the still-image path, by budget instead of by count: consecutive pieces until the
 * batch covers {@link BATCH_SECONDS} or holds {@link MAX_SHEETS_PER_CALL} sheets. A piece longer
 * than the time budget is a batch of its own.
 */
export const frameBatches = (cuts: readonly ReferenceCut[], budget: { seconds?: number; sheets?: number; frames?: number; framesOf?: (cut: ReferenceCut) => number } = {}): FrameBatch[] => {
  const seconds = budget.seconds ?? BATCH_SECONDS
  const sheets = budget.sheets ?? MAX_SHEETS_PER_CALL
  const frames = budget.frames ?? MAX_FRAMES_PER_CALL
  const framesOf = budget.framesOf ?? (() => 1)
  const batches: FrameBatch[] = []
  let current: { shots: number[]; start: number; frames: number } | undefined
  for (const cut of cuts) {
    const count = framesOf(cut)
    if (current && current.shots.length < sheets && cut.end - current.start <= seconds && current.frames + count <= frames) {
      current.shots.push(cut.index); current.frames += count; continue
    }
    current = { shots: [cut.index], start: cut.start, frames: count }
    batches.push({ index: batches.length + 1, shots: current.shots })
  }
  return batches
}

/** The two halves of a batch that failed whole: each is tried on its own. */
export const halves = (shots: readonly number[]): [number[], number[]] | undefined =>
  shots.length < 2 ? undefined : [shots.slice(0, Math.ceil(shots.length / 2)), shots.slice(Math.ceil(shots.length / 2))]

/** The cut times at the first threshold that is not implausibly sparse for the film's length (one change per 12 s is already a slow edit). */
export const adaptiveCuts = (changes: readonly SceneChange[], durationSeconds: number): number[] => {
  let times: number[] = []
  for (const threshold of CUT_THRESHOLDS) {
    times = changes.filter(change => change.score > threshold).map(change => change.time)
    if (times.length + 1 >= Math.max(1, Math.floor(durationSeconds / 12))) break
  }
  return times
}

const round3 = (value: number) => Number(value.toFixed(3))

/**
 * Splits one long span into pieces no longer than {@link SUB_SEGMENT_SECONDS}: at its strongest
 * soft changes first, then evenly where the picture barely changes (a slow continuous move).
 */
const splitSpan = (start: number, end: number, soft: readonly SceneChange[]): number[] => {
  const bounds = [start, end]
  const inside = soft.filter(change => change.time > start + MIN_PIECE_SECONDS && change.time < end - MIN_PIECE_SECONDS).sort((a, b) => b.score - a.score)
  const longest = () => {
    let at = 0
    for (let index = 1; index < bounds.length - 1; index += 1) if (bounds[index + 1]! - bounds[index]! > bounds[at + 1]! - bounds[at]!) at = index
    return at
  }
  for (const change of inside) {
    const at = longest()
    if (bounds[at + 1]! - bounds[at]! <= SUB_SEGMENT_SECONDS) break
    const position = bounds.findIndex(bound => bound > change.time)
    if (change.time - bounds[position - 1]! < MIN_PIECE_SECONDS || bounds[position]! - change.time < MIN_PIECE_SECONDS) continue
    bounds.splice(position, 0, change.time)
  }
  // What is still too long is cut evenly: its pieces are one continuous move.
  for (let index = 0; index < bounds.length - 1; index += 1) {
    const length = bounds[index + 1]! - bounds[index]!
    if (length <= SUB_SEGMENT_SECONDS * 1.5) continue
    const parts = Math.ceil(length / SUB_SEGMENT_SECONDS)
    const extra = Array.from({ length: parts - 1 }, (_, part) => bounds[index]! + length * (part + 1) / parts)
    bounds.splice(index + 1, 0, ...extra)
    index += extra.length
  }
  return bounds.map(round3)
}

/**
 * Pieces from the shots: a shot longer than {@link SUB_SEGMENT_SECONDS} is split at its freezes
 * (each a `hold` piece) and soft changes (`continuous` pieces). Pure, so the plan is tested
 * without ffmpeg; indexes are renumbered in order.
 */
export const refineCuts = (cuts: readonly ReferenceCut[], measured: { freezes?: readonly TimeSpan[]; soft?: readonly SceneChange[] } = {}): ReferenceCut[] => {
  const pieces: Array<Omit<ReferenceCut, 'index'>> = []
  const freezes = (measured.freezes ?? []).filter(span => span.end - span.start >= MIN_HOLD_SECONDS)
  const soft = (measured.soft ?? []).filter(change => change.score > SOFT_CHANGE_SCORE)
  for (const cut of cuts) {
    if (cut.end - cut.start <= SUB_SEGMENT_SECONDS) { pieces.push({ start: cut.start, end: cut.end }); continue }
    // Holds inside the shot, clipped to it; what lies between them is moving picture.
    const holds = freezes.map(span => ({ start: Math.max(cut.start, span.start), end: Math.min(cut.end, span.end) }))
      .filter(span => span.end - span.start >= MIN_HOLD_SECONDS).sort((a, b) => a.start - b.start)
    const spans: Array<{ start: number; end: number; hold: boolean }> = []
    let at = cut.start
    for (const hold of holds) {
      if (hold.end <= at) continue
      const begins = Math.max(hold.start, at)
      // Moving picture before the hold is its own span; a sliver too short to stand goes with the hold.
      const moving = begins - at >= MIN_PIECE_SECONDS
      if (moving) spans.push({ start: at, end: begins, hold: false })
      spans.push({ start: moving ? begins : at, end: hold.end, hold: true })
      at = hold.end
    }
    if (cut.end - at >= MIN_PIECE_SECONDS || !spans.length) spans.push({ start: at, end: cut.end, hold: false })
    else spans[spans.length - 1]!.end = cut.end
    let first = true
    for (const span of spans) {
      const bounds = span.hold ? [span.start, span.end] : splitSpan(span.start, span.end, soft)
      for (let index = 0; index < bounds.length - 1; index += 1) {
        pieces.push({ start: round3(bounds[index]!), end: round3(bounds[index + 1]!), ...(first ? {} : { continuous: true }), ...(span.hold ? { hold: true } : {}) })
        first = false
      }
    }
  }
  return pieces.map((piece, index) => ({ index: index + 1, ...piece }))
}

/** How densely a film's pieces are sampled; it thins out only to stay within {@link MAX_FRAMES}. `max` caps one sheet. */
export interface FramePlan { interval: number; min: number; max?: number }
export const DEFAULT_FRAME_PLAN: FramePlan = { interval: FRAME_INTERVAL_SECONDS, min: MIN_FRAMES_PER_PIECE }
export const ANALYSIS_FRAME_PLAN: FramePlan = { interval: ANALYSIS_FRAME_INTERVAL_SECONDS, min: MIN_ANALYSIS_FRAMES_PER_PIECE, max: MAX_ANALYSIS_FRAMES_PER_SHEET }

/**
 * Where a piece's stills are taken: one per `interval` seconds, at least `min`, at most a sheet's
 * worth, centred in their slots so none sits on a cut; a hold gets one.
 */
export const pieceFrameTimes = (cut: ReferenceCut, plan: FramePlan = DEFAULT_FRAME_PLAN): number[] => {
  const length = Math.max(0.001, cut.end - cut.start)
  if (cut.hold) return [round3(cut.start + length / 2)]
  const count = Math.min(plan.max ?? MAX_FRAMES_PER_SHEET, Math.max(plan.min, Math.round(length / plan.interval)))
  return Array.from({ length: count }, (_, slot) => round3(cut.start + length * (slot + 0.5) / count))
}

/** The densest plan that keeps the whole film's stills within {@link MAX_FRAMES}: fewer stills per short piece first, then a wider interval. */
export const framePlan = (cuts: readonly ReferenceCut[], base: FramePlan = DEFAULT_FRAME_PLAN): FramePlan => {
  const total = (plan: FramePlan) => cuts.reduce((sum, cut) => sum + pieceFrameTimes(cut, plan).length, 0)
  let plan = { ...base }
  while (plan.min > 1 && total(plan) > MAX_FRAMES) plan = { ...plan, min: plan.min - 1 }
  while (plan.interval < 120 && total(plan) > MAX_FRAMES) plan = { ...plan, interval: plan.interval * 1.5 }
  return plan
}

/**
 * Sections for the first layer of the summary: about {@link SUMMARY_SECTION_SECONDS} of consecutive
 * shots each. A video short enough for one section skips this layer.
 */
export const summarySections = (cuts: readonly ReferenceCut[], seconds = SUMMARY_SECTION_SECONDS): ReferenceCut[][] => {
  const sections: ReferenceCut[][] = []
  let current: ReferenceCut[] = []
  for (const cut of cuts) {
    if (current.length && cut.end - current[0]!.start > seconds) { sections.push(current); current = [] }
    current.push(cut)
  }
  if (current.length) sections.push(current)
  return sections
}

/** Evenly spaced picks, first and last included, for a whole-film view that must stay small. */
export const evenlySpaced = <T>(items: readonly T[], count: number): T[] => {
  if (items.length <= count) return [...items]
  if (count <= 1) return items.slice(0, Math.max(0, count))
  return Array.from({ length: count }, (_, index) => items[Math.round(index * (items.length - 1) / (count - 1))]!)
}

/** `R3`, `R3–R7` for a run of shots. */
export const shotRangeLabel = (shots: readonly number[]): string => shots.length === 0 ? ''
  : shots.length === 1 ? `R${shots[0]}` : `R${shots[0]}–R${shots[shots.length - 1]}`

/** Seconds as `m:ss.s` for timecodes shown to a model and a person. */
export const timecode = (seconds: number): string => {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds - minutes * 60
  return `${minutes}:${rest < 10 ? '0' : ''}${rest.toFixed(1)}`
}

/** A transcription request covers at most this much sound … */
export const SPEECH_WINDOW_SECONDS = 30
/** … and is cut, where it can be, in a silence at least this far in. */
export const MIN_SPEECH_WINDOW_SECONDS = 10

/**
 * Windows of the sound track to transcribe: up to {@link SPEECH_WINDOW_SECONDS}, ending in the
 * middle of a silence where one falls late enough, so words are not cut; windows that are almost
 * all silence are left out.
 */
export const speechWindows = (durationSeconds: number, silence: readonly TimeSpan[]): TimeSpan[] => {
  const windows: TimeSpan[] = []
  let start = 0
  while (start < durationSeconds - 0.3) {
    const limit = Math.min(durationSeconds, start + SPEECH_WINDOW_SECONDS)
    const pause = limit >= durationSeconds ? undefined
      : silence.map(span => (span.start + span.end) / 2).filter(middle => middle >= start + MIN_SPEECH_WINDOW_SECONDS && middle <= limit).at(-1)
    const end = round3(pause ?? limit)
    const silent = silence.reduce((sum, span) => sum + Math.max(0, Math.min(end, span.end) - Math.max(start, span.start)), 0)
    if (silent < (end - start) * 0.9) windows.push({ start: round3(start), end })
    start = end
  }
  return windows
}
