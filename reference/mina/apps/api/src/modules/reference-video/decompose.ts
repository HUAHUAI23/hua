import { stepTimeoutMs, type SilenceSpan } from '../media-viewing/media-processing'
export { probeVideo, detectSilence, audioClip, proxyClip, stepTimeoutMs, type ReferenceProbe, type SilenceSpan, type ProxyQuality } from '../media-viewing/media-processing'
const round = (value: number, digits = 3): number => Number(value.toFixed(digits))
/**
 * The deterministic half of reference-video analysis (docs/design/agent-plaza/11 §3.4): what can be
 * measured from the file without a model. Every step runs the bundled ffmpeg/ffprobe with its own
 * deadline on a local copy of the video; nothing here reads the whole file into memory.
 */
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { runMediaCommand } from '../chat/media-command'
import { adaptiveCuts, DEFAULT_FRAME_PLAN, pieceFrameTimes, planShots, refineCuts, SOFT_CHANGE_SCORE, type FramePlan, type ReferenceCut, type SceneChange, type TimeSpan } from './segments'

/**
 * One pass over the picture (a 320-wide decode, so a long video stays cheap): every change above
 * {@link SOFT_CHANGE_SCORE} with its scene score, and the spans where the picture stands still.
 */
export const measurePicture = async (path: string, durationSeconds: number): Promise<{ changes: SceneChange[]; freezes: TimeSpan[] }> => {
  const result = await runMediaCommand('ffmpeg', ['-hide_banner', '-nostats', '-i', path, '-an', '-sn',
    '-vf', `scale=320:-2,freezedetect=n=0.003:d=2,select='gt(scene\\,${SOFT_CHANGE_SCORE})',metadata=print`, '-f', 'null', '-'],
    stepTimeoutMs(durationSeconds), { keepStderr: 'all' })
  const changes: SceneChange[] = []
  const freezes: TimeSpan[] = []
  let time: number | undefined
  let frozen: number | undefined
  for (const line of result.stderr.split('\n')) {
    const at = /pts_time:([0-9.]+)/.exec(line)
    if (at) { time = Number(at[1]); continue }
    const score = /lavfi\.scene_score=([0-9.]+)/.exec(line)
    if (score && time !== undefined) { changes.push({ time: round(time), score: Number(score[1]) }); time = undefined; continue }
    const opened = /freeze_start:\s*([0-9.]+)/.exec(line)
    if (opened) { frozen = Number(opened[1]); continue }
    const closed = /freeze_end:\s*([0-9.]+)/.exec(line)
    if (closed && frozen !== undefined) { freezes.push({ start: round(frozen), end: round(Number(closed[1])) }); frozen = undefined }
  }
  // A freeze still open at the end runs to the end.
  if (frozen !== undefined) freezes.push({ start: round(frozen), end: durationSeconds })
  return { changes: changes.filter(change => Number.isFinite(change.time) && Number.isFinite(change.score)), freezes }
}

/**
 * The pieces of a video (docs/design/agent-plaza/19 §C1): cuts at an adaptive threshold (a softly
 * edited video reads few changes at the usual 0.3), then long shots split at their freezes and
 * soft changes. Shots shorter than 0.4 s are merged into a neighbour by `planShots`. If the
 * measurement fails the video is one piece per 8 s, so the analysis still runs.
 */
export const detectCuts = async (path: string, durationSeconds: number): Promise<ReferenceCut[]> => {
  const measured = await measurePicture(path, durationSeconds).catch(() => undefined)
  if (!measured) return refineCuts(planShots([], durationSeconds))
  return refineCuts(planShots(adaptiveCuts(measured.changes, durationSeconds), durationSeconds), { freezes: measured.freezes, soft: measured.changes })
}

/** Spans of silence; the rest of the track carries sound (voice, music or effects). */
/** The share of a span that carries sound, given the silent spans. */
export const soundShare = (silence: readonly SilenceSpan[], start: number, end: number): number => {
  const length = Math.max(0.001, end - start)
  const silent = silence.reduce((sum, span) => sum + Math.max(0, Math.min(end, span.end) - Math.max(start, span.start)), 0)
  return round(Math.max(0, 1 - silent / length), 2)
}

/** Each still's place on a sheet of `count`, as xstack positions (all stills share one size). */
export const gridLayout = (count: number): string[] => {
  const columns = count <= 3 ? count : count <= 9 ? 3 : 4
  const offset = (axis: 'w' | 'h', steps: number) => steps === 0 ? '0' : Array.from({ length: steps }, () => `${axis}0`).join('+')
  return Array.from({ length: count }, (_, index) => `${offset('w', index % columns)}_${offset('h', Math.floor(index / columns))}`)
}

/** Where a piece's stills are taken (see `pieceFrameTimes`). */
export const sheetTimes = (cut: ReferenceCut, plan: FramePlan = DEFAULT_FRAME_PLAN): number[] => pieceFrameTimes(cut, plan)

/**
 * One image per piece: its stills in time order, left to right and then top to bottom — a row of
 * up to three at 480 px, or a 3×2 grid at 320 px. Several moments are what lets a model that sees
 * only images tell a push-in from a pan from a static frame. Times are given to the model as text,
 * so nothing is drawn on the picture.
 */
export const shotSheet = async (path: string, cut: ReferenceCut, workDir: string, plan: FramePlan = DEFAULT_FRAME_PLAN): Promise<Uint8Array> => {
  // A name of its own: a stored sheet and an analysis sheet of the same piece may be cut side by side.
  const output = join(workDir, `sheet-${cut.index}-${crypto.randomUUID().slice(0, 8)}.jpg`)
  const times = sheetTimes(cut, plan)
  const width = times.length > 3 ? 320 : 480
  const scaled = times.map((_, index) => `[${index}:v]scale=${width}:-2,setsar=1[f${index}]`).join(';')
  const labels = times.map((_, index) => `[f${index}]`).join('')
  // One row up to three; then rows of three, and of four past nine. A short last row is padded with black.
  const layout = times.length <= 3
    ? `${labels}hstack=inputs=${times.length}`
    : `${labels}xstack=inputs=${times.length}:layout=${gridLayout(times.length).join('|')}:fill=black`
  await runMediaCommand('ffmpeg', ['-hide_banner', '-y',
    ...times.flatMap(time => ['-ss', String(time), '-i', path]),
    '-filter_complex', times.length === 1 ? `[0:v]scale=${width}:-2,setsar=1` : `${scaled};${layout}`,
    '-frames:v', '1', '-q:v', '4', output], 30_000 + times.length * 5_000)
  try { return new Uint8Array(await readFile(output)) } finally { await rm(output, { force: true }) }
}

/** In `economy`, each still's longer side: faces and bodies stay readable while several share one image. */
export const ECONOMY_STILL_LONG_SIDE = 640
/** In `economy`, the most rows on one image; past it a piece's stills continue on the next image. */
export const ECONOMY_SHEET_ROWS = 3

/** Positions of `count` equal stills in rows of `columns`, as xstack layout entries. */
export const columnLayout = (count: number, columns: number): string[] => {
  const offset = (axis: 'w' | 'h', steps: number) => steps === 0 ? '0' : Array.from({ length: steps }, () => `${axis}0`).join('+')
  return Array.from({ length: count }, (_, index) => `${offset('w', index % columns)}_${offset('h', Math.floor(index / columns))}`)
}

/**
 * A piece's stills as an analysis shows them (docs/design/agent-plaza/30 §A1). `quality`: every
 * still its own image at the source's resolution, nothing scaled. `economy`: stills scaled to a
 * {@link ECONOMY_STILL_LONG_SIDE} longer side and laid out several to an image — three a row for a
 * wide picture, four for a tall one, at most {@link ECONOMY_SHEET_ROWS} rows — so a long piece takes
 * several images rather than smaller stills. Times travel as text; nothing is drawn on the picture.
 */
export const analysisImages = async (path: string, cut: ReferenceCut, workDir: string, plan: FramePlan, detail: 'quality' | 'economy',
  picture: { width?: number | undefined; height?: number | undefined } = {}): Promise<Array<{ data: Uint8Array; times: number[] }>> => {
  const times = sheetTimes(cut, plan)
  const tag = crypto.randomUUID().slice(0, 8)
  const images: Array<{ data: Uint8Array; times: number[] }> = []
  if (detail === 'quality') {
    for (const [index, time] of times.entries()) {
      const output = join(workDir, `still-${cut.index}-${index}-${tag}.jpg`)
      await runMediaCommand('ffmpeg', ['-hide_banner', '-y', '-ss', String(time), '-i', path, '-frames:v', '1', '-q:v', '2', output], 30_000)
      try { images.push({ data: new Uint8Array(await readFile(output)), times: [time] }) } finally { await rm(output, { force: true }) }
    }
    return images
  }
  const tall = Boolean(picture.width && picture.height && picture.height > picture.width)
  const columns = tall ? 4 : 3
  const scale = tall ? `scale=-2:${ECONOMY_STILL_LONG_SIDE}` : `scale=${ECONOMY_STILL_LONG_SIDE}:-2`
  for (let offset = 0; offset < times.length; offset += columns * ECONOMY_SHEET_ROWS) {
    const group = times.slice(offset, offset + columns * ECONOMY_SHEET_ROWS)
    const output = join(workDir, `sheet-${cut.index}-${offset}-${tag}.jpg`)
    const scaled = group.map((_, index) => `[${index}:v]${scale},setsar=1[f${index}]`).join(';')
    const labels = group.map((_, index) => `[f${index}]`).join('')
    const graph = group.length === 1 ? `[0:v]${scale},setsar=1`
      : `${scaled};${labels}xstack=inputs=${group.length}:layout=${columnLayout(group.length, Math.min(columns, group.length)).join('|')}:fill=black`
    await runMediaCommand('ffmpeg', ['-hide_banner', '-y', ...group.flatMap(time => ['-ss', String(time), '-i', path]),
      '-filter_complex', graph, '-frames:v', '1', '-q:v', '3', output], 30_000 + group.length * 5_000)
    try { images.push({ data: new Uint8Array(await readFile(output)), times: group }) } finally { await rm(output, { force: true }) }
  }
  return images
}

/** One still of the source at a time, at its own resolution: a picture another image can be made from. */
export const referenceFrame = async (path: string, time: number, workDir: string): Promise<Uint8Array> => {
  const output = join(workDir, `frame-${Math.round(time * 1000)}-${crypto.randomUUID().slice(0, 8)}.jpg`)
  await runMediaCommand('ffmpeg', ['-hide_banner', '-y', '-ss', String(time), '-i', path, '-frames:v', '1', '-q:v', '2', output], 30_000)
  try { return new Uint8Array(await readFile(output)) } finally { await rm(output, { force: true }) }
}

/** A span of the sound track for speech recognition: 16 kHz mono mp3, small enough to send inline. */
/** The middle still of a piece: what the whole-film view shows for it. */
const middleTime = (cut: ReferenceCut): number => { const times = sheetTimes(cut); return times[Math.floor(times.length / 2)]! }

/** A grid of one still per shot (the middle one), up to 24 per image, for the whole-film view. */
export const overviewSheets = async (path: string, cuts: readonly ReferenceCut[], workDir: string, perSheet = 24): Promise<Uint8Array[]> => {
  const dir = await mkdtemp(join(workDir, 'overview-'))
  try {
    for (const cut of cuts) {
      await runMediaCommand('ffmpeg', ['-hide_banner', '-y', '-ss', String(middleTime(cut)), '-i', path,
        '-vf', 'scale=240:-2,setsar=1', '-frames:v', '1', '-q:v', '5', join(dir, `f-${String(cut.index).padStart(5, '0')}.jpg`)], 30_000)
    }
    const frames = (await readdir(dir)).filter(name => name.startsWith('f-')).sort()
    const sheets: Uint8Array[] = []
    for (let offset = 0; offset < frames.length; offset += perSheet) {
      const group = frames.slice(offset, offset + perSheet)
      const list = join(dir, `list-${offset}.txt`)
      await Bun.write(list, group.map(name => `file '${join(dir, name)}'`).join('\n'))
      const columns = Math.min(6, group.length), rows = Math.ceil(group.length / columns)
      const output = join(dir, `sheet-${offset}.jpg`)
      await runMediaCommand('ffmpeg', ['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', list,
        '-vf', `scale=240:240:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=240:240:(ow-iw)/2:(oh-ih)/2,tile=${columns}x${rows}`, '-frames:v', '1', '-q:v', '4', output], 60_000)
      sheets.push(new Uint8Array(await readFile(output)))
    }
    return sheets
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** A span cut for a video model to follow (a reference video), 720p with sound, kept faithful. */
export const referenceClip = async (path: string, start: number, end: number, workDir: string, hasAudio: boolean): Promise<Uint8Array> => {
  const output = join(workDir, `clip-${Math.round(start * 1000)}-${Math.round(end * 1000)}.mp4`)
  await runMediaCommand('ffmpeg', ['-hide_banner', '-y', '-ss', String(start), '-to', String(end), '-i', path,
    '-vf', "scale='if(gt(ih,iw),min(720,iw),-2)':'if(gt(ih,iw),-2,min(720,ih))'", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '96k'] : ['-an']), '-movflags', '+faststart', output], stepTimeoutMs(end - start, 30_000, 1_500))
  return new Uint8Array(await readFile(output))
}
