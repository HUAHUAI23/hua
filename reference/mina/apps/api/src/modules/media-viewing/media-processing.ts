import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runMediaCommand } from '../chat/media-command'

export interface ReferenceProbe {
  durationSeconds: number
  width?: number
  height?: number
  fps?: number
  hasAudio: boolean
  /** Spans without sound, kept with the measurement so it is not taken again. */
  silence?: SilenceSpan[]
}

export interface SilenceSpan { start: number; end: number }

const round = (value: number, digits = 3) => Number(value.toFixed(digits))

/** Generous for the slowest step (cut detection decodes every frame), proportional to length. */
export const stepTimeoutMs = (durationSeconds: number, base = 30_000, perSecond = 400): number =>
  Math.round(base + Math.max(0, durationSeconds) * perSecond)

const ratio = (text: string | undefined): number | undefined => {
  if (!text) return undefined
  const [numerator, denominator] = text.split('/').map(Number)
  const value = denominator ? numerator! / denominator : numerator
  return value !== undefined && Number.isFinite(value) && value > 0 ? round(value, 2) : undefined
}

export const probeVideo = async (path: string, signal?: AbortSignal): Promise<ReferenceProbe> => {
  const result = await runMediaCommand('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], 30_000, { ...(signal ? { signal } : {}) })
  const parsed = JSON.parse(result.stdout || '{}') as {
    format?: { duration?: string }
    streams?: Array<{ codec_type?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; duration?: string; tags?: { rotate?: string }; side_data_list?: Array<{ rotation?: number }> }>
  }
  const video = parsed.streams?.find(stream => stream.codec_type === 'video')
  if (!video) throw new Error('The file has no video stream.')
  const durationSeconds = Number(parsed.format?.duration ?? video.duration)
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new Error('The video has no readable duration.')
  const rotation = Math.abs(Number(video.tags?.rotate ?? video.side_data_list?.find(item => item.rotation !== undefined)?.rotation ?? 0)) % 180
  const [width, height] = rotation === 90 ? [video.height, video.width] : [video.width, video.height]
  const fps = ratio(video.avg_frame_rate) ?? ratio(video.r_frame_rate)
  return {
    durationSeconds: round(durationSeconds), hasAudio: Boolean(parsed.streams?.some(stream => stream.codec_type === 'audio')),
    ...(width ? { width } : {}), ...(height ? { height } : {}), ...(fps ? { fps } : {}),
  }
}


export const detectSilence = async (path: string, durationSeconds: number, signal?: AbortSignal): Promise<SilenceSpan[]> => {
  const result = await runMediaCommand('ffmpeg', ['-hide_banner', '-nostats', '-i', path, '-vn', '-sn',
    '-af', 'silencedetect=noise=-35dB:d=0.4', '-f', 'null', '-'], stepTimeoutMs(durationSeconds, 30_000, 100), { keepStderr: 'all', ...(signal ? { signal } : {}) })
  const spans: SilenceSpan[] = []
  let start: number | undefined
  for (const line of result.stderr.split('\n')) {
    const opened = /silence_start:\s*([0-9.]+)/.exec(line)
    if (opened) { start = Number(opened[1]); continue }
    const closed = /silence_end:\s*([0-9.]+)/.exec(line)
    if (closed && start !== undefined) { spans.push({ start: round(start), end: round(Number(closed[1])) }); start = undefined }
  }
  if (start !== undefined) spans.push({ start: round(start), end: durationSeconds })
  return spans
}


/** A change of picture this strong between two frames is a hard cut, as reference analysis reads one. */
export const HARD_CUT_SCORE = 0.3

/**
 * The hard cuts inside [from, to] (absolute seconds), measured from the file on a 320-wide decode.
 * Changes closer than 0.3 s to each other or to either end are one cut, or none.
 */
export const detectHardCuts = async (path: string, from: number, to: number, signal?: AbortSignal): Promise<number[]> => {
  const result = await runMediaCommand('ffmpeg', ['-hide_banner', '-nostats', '-i', path, '-an', '-sn',
    '-vf', `scale=320:-2,select='gt(scene\\,${HARD_CUT_SCORE})',metadata=print`, '-f', 'null', '-'],
    stepTimeoutMs(to, 30_000, 400), { keepStderr: 'all', ...(signal ? { signal } : {}) })
  const cuts: number[] = []
  for (const line of result.stderr.split('\n')) {
    const at = /pts_time:([0-9.]+)/.exec(line)
    if (!at) continue
    const time = round(Number(at[1]))
    if (!Number.isFinite(time) || time <= from + 0.3 || time >= to - 0.3) continue
    if (cuts.length && time - cuts.at(-1)! < 0.3) continue
    cuts.push(time)
  }
  return cuts
}

export const audioClip = async (path: string, start: number, end: number, workDir: string, signal?: AbortSignal): Promise<Uint8Array> => {
  const output = join(workDir, `audio-${Math.round(start * 1000)}.mp3`)
  await runMediaCommand('ffmpeg', ['-hide_banner', '-y', '-ss', String(start), '-to', String(end), '-i', path,
    '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', output], stepTimeoutMs(end - start, 30_000, 500), { ...(signal ? { signal } : {}) })
  return new Uint8Array(await readFile(output))
}


export type ProxyQuality = 'standard' | 'light'

/**
 * A span of the video re-encoded for a model to watch: 720p at its own frame rate (at most 30), or
 * 480p at 2 fps when that is still too large. Video models sample one or two frames a second, so the
 * light version loses little of what they read.
 */
export const proxyClip = async (path: string, start: number, end: number, quality: ProxyQuality, workDir: string, hasAudio: boolean, signal?: AbortSignal): Promise<Uint8Array> => {
  const output = join(workDir, `proxy-${quality}-${Math.round(start * 1000)}.mp4`)
  const video = quality === 'standard'
    ? ['-vf', "scale='if(gt(ih,iw),min(720,iw),-2)':'if(gt(ih,iw),-2,min(720,ih))',fps='min(30,source_fps)'", '-crf', '30']
    : ['-vf', "scale='if(gt(ih,iw),min(480,iw),-2)':'if(gt(ih,iw),-2,min(480,ih))',fps=2", '-crf', '32']
  await runMediaCommand('ffmpeg', ['-hide_banner', '-y', '-ss', String(start), '-to', String(end), '-i', path,
    ...video, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '48k', '-ac', '1'] : ['-an']), '-movflags', '+faststart', output], stepTimeoutMs(end - start, 30_000, 1_500), { ...(signal ? { signal } : {}) })
  return new Uint8Array(await readFile(output))
}

/** One peak per equal-size window. No PCM buffers retained on the server. */
export async function measureAudio(path:string,signal?:AbortSignal) {
  const options = signal ? {signal} : {}
  const probe=await runMediaCommand('ffprobe',['-v','error','-select_streams','a:0','-show_entries','stream=sample_rate,duration:format=duration','-of','json',path],30000,options)
  const {streams,format}=JSON.parse(probe.stdout)
  const seconds=Number(streams?.[0]?.duration??format?.duration)
  const rate=Number(streams?.[0]?.sample_rate)
  if(!Number.isFinite(seconds)||seconds<=0||!rate) throw new Error('No measurable audio stream.')
  const size=Math.ceil(seconds*rate/512)
  const {stderr}=await runMediaCommand('ffmpeg',['-hide_banner','-nostats','-i',path,'-map','0:a:0','-vn','-af',
    'asetnsamples=n='+size+':p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.Peak_level',
    '-f','null','-'],stepTimeoutMs(seconds),{...options,keepStderr:'all'})
  const db=[...stderr.matchAll(/Overall\.Peak_level=(-?[\d.]+|-inf)/g)].map(m=>Number(m[1]))
  if(!db.length) throw new Error('Missing audio measurements.')
  const waveform=db.map(v=>Number.isFinite(v)?Number((10**(v/20)).toFixed(5)):0)
  const peak=Math.max(...db.filter(Number.isFinite))
  const silence=(await detectSilence(path,seconds,signal)).map(({start,end})=>({startMs:Math.round(start*1000),endMs:Math.round(end*1000)}))
  return {durationMs:Math.round(seconds*1000),peakDb:Number.isFinite(peak)?peak:null,waveform,silence}
}
