import { spawn } from 'node:child_process'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { runBoundedCommand } from '../../lib/process/run-command'

/**
 * Joins clips with ffmpeg. Clips that share one encoding are concatenated by stream copy, which
 * takes seconds and loses nothing; anything else (mixed sizes, frame rates, a clip without
 * sound, a trim) is re-encoded onto the first clip's frame so every clip plays in full. Encoding goes one
 * clip at a time, so memory stays that of one decoder and one encoder however many clips there are.
 */
export interface ComposeInput {
  path: string
  audio?: 'keep' | 'mute'
  trimStartMs?: number
  trimEndMs?: number
  /** Editing beyond the trim (docs/design/agent-plaza/40 §3.3); see the edit protocol for what each does. */
  reframe?: { zoom: number; x: number; y: number }
  speed?: number
  holdMs?: number
  audioShiftMs?: number
  dissolveMs?: number
}

/** Whether a clip asks for more than a trim: only the one-graph timeline can do it. */
export const editsBeyondTrim = (input: ComposeInput): boolean =>
  Boolean((input.reframe && input.reframe.zoom > 1) || (input.speed !== undefined && input.speed !== 1) || input.holdMs || input.audioShiftMs || input.dissolveMs)

export interface ClipProbe {
  width: number
  height: number
  frameRate: string
  videoCodec: string
  pixelFormat: string
  audioCodec?: string
  audioRate?: number
  audioChannels?: number
  durationMs: number
}

const probeOutput = (path: string, signal?: AbortSignal): Promise<string> => new Promise((resolve, reject) => {
  const child = spawn('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  const abort = () => child.kill('SIGKILL')
  signal?.addEventListener('abort', abort, { once: true })
  child.stdout.on('data', chunk => { stdout += String(chunk) })
  child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-2_000) })
  child.once('error', reject)
  child.once('close', code => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    if (code === 0) resolve(stdout)
    else reject(new Error(`ffprobe failed with exit code ${code}: ${stderr.trim()}`))
  })
})

export const probeClip = async (path: string, signal?: AbortSignal): Promise<ClipProbe> => {
  const parsed = JSON.parse(await probeOutput(path, signal)) as {
    streams?: Array<Record<string, unknown>>; format?: { duration?: string }
  }
  const video = parsed.streams?.find(stream => stream.codec_type === 'video')
  if (!video) throw new Error('The clip has no video stream.')
  const audio = parsed.streams?.find(stream => stream.codec_type === 'audio')
  const seconds = Number(parsed.format?.duration ?? video.duration ?? 0)
  return {
    width: Number(video.width), height: Number(video.height), frameRate: String(video.avg_frame_rate ?? video.r_frame_rate ?? '30/1'),
    videoCodec: String(video.codec_name), pixelFormat: String(video.pix_fmt ?? ''),
    ...(audio ? { audioCodec: String(audio.codec_name), audioRate: Number(audio.sample_rate), audioChannels: Number(audio.channels) } : {}),
    durationMs: Math.round((Number.isFinite(seconds) ? seconds : 0) * 1000),
  }
}

/** Stream copy is safe only when every clip decodes with the same parameters and none is trimmed. */
export const canStreamCopy = (inputs: readonly ComposeInput[], probes: readonly ClipProbe[]): boolean => {
  if (inputs.some(input => input.audio === 'mute' || input.trimStartMs !== undefined || input.trimEndMs !== undefined || editsBeyondTrim(input))) return false
  const first = probes[0]
  if (!first) return false
  return probes.every(probe => probe.width === first.width && probe.height === first.height && probe.frameRate === first.frameRate
    && probe.videoCodec === first.videoCodec && probe.pixelFormat === first.pixelFormat
    && probe.audioCodec === first.audioCodec && probe.audioRate === first.audioRate && probe.audioChannels === first.audioChannels)
}

const seconds = (ms: number): string => (ms / 1000).toFixed(3)
const even = (value: number): number => Math.max(2, Math.round(value / 2) * 2)

/** The source range a clip uses. */
export const sourceSpanMs = (input: ComposeInput, probe: ClipProbe): number =>
  Math.max(0, Math.min(input.trimEndMs ?? probe.durationMs, probe.durationMs) - (input.trimStartMs ?? 0))
/** How long a clip lasts on the timeline: its source range at its speed, then its held last frame. */
export const clipDurationMs = (input: ComposeInput, probe: ClipProbe): number =>
  Math.round(sourceSpanMs(input, probe) / (input.speed ?? 1)) + (input.holdMs ?? 0)

export interface PlacedClip { start: number; span: number; end: number; dissolveMs: number }
/**
 * Where each clip sits on the timeline, as the edit protocol's `editTimeline` places them: a dissolve
 * overlaps the end of the clip before, at most the shorter of the two, and the first clip has none.
 */
export const placeClips = (inputs: readonly ComposeInput[], probes: readonly ClipProbe[]): PlacedClip[] => {
  const placed: PlacedClip[] = []
  for (const [index, input] of inputs.entries()) {
    const span = clipDurationMs(input, probes[index]!), previous = placed[index - 1]
    const dissolveMs = previous ? Math.max(0, Math.min(input.dissolveMs ?? 0, previous.span - previous.dissolveMs, span)) : 0
    const start = previous ? previous.end - dissolveMs : 0
    placed.push({ start, span, end: start + span, dissolveMs })
  }
  return placed
}
export const timelineDurationMs = (inputs: readonly ComposeInput[], probes: readonly ClipProbe[]): number => placeClips(inputs, probes).at(-1)?.end ?? 0

export interface Frame { width: number; height: number }

/** Every clip is fitted onto the first clip's frame, at one rate and one sound format, so the parts join by copy. */
export const frameOf = (probes: readonly ClipProbe[]): Frame => ({ width: even(probes[0]!.width), height: even(probes[0]!.height) })

/**
 * The arguments that bring one clip onto the common frame. The sound stays uncompressed until the final join, so the
 * joins carry no encoder gaps; a clip without sound gets silence, and sound shorter than the picture is padded.
 */
export const normalizeArguments = (input: ComposeInput, probe: ClipProbe, frame: Frame, output: string, threads: number): string[] => {
  const duration = seconds(clipDurationMs(input, probe))
  const sound = probe.audioCodec ? '[0:a:0]' : '[1:a:0]'
  return ['-filter_complex_threads', '1', '-threads', String(threads), '-ss', seconds(input.trimStartMs ?? 0), '-t', duration, '-i', input.path,
    ...(probe.audioCodec ? [] : ['-f', 'lavfi', '-t', duration, '-i', 'anullsrc=r=48000:cl=stereo']),
    '-filter_complex', `[0:v:0]scale=${frame.width}:${frame.height}:force_original_aspect_ratio=decrease,pad=${frame.width}:${frame.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v];`
      + `${sound}aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo,apad[a]`,
    '-map', '[v]', '-map', '[a]', '-t', duration,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-threads', String(threads), '-c:a', 'pcm_s16le', '-f', 'mov', output]
}

/** The final join of normalized parts: the picture is copied, the sound encoded once across every boundary. */
export const joinArguments = (list: string, output: string, threads: number): string[] =>
  ['-threads', String(threads), '-f', 'concat', '-safe', '0', '-i', list, '-map', '0:v:0', '-map', '0:a:0',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output]

export interface ComposeResult { method: 'copy' | 'encode'; durationMs: number; width: number; height: number; peakRssBytes?: number }

export interface ComposeOptions {
  layers?: AudioLayer[]
  audioCrossfadeMs?: number
  advanced?: boolean
  workDir: string
  signal?: AbortSignal
  /** Threads one ffmpeg run may use. ffmpeg would otherwise size itself to the host's cores, not the container's. */
  threads?: number
  /** Memory one ffmpeg run may hold before it is stopped. */
  maxRssBytes?: number
  niceness?: number
  /** Time one ffmpeg run may take for this much video. */
  timeoutFor?: (mediaMs: number) => number
  /** Told before each step, for progress and for saying where a failure happened. */
  onStage?: (stage: string) => void
  /** Delete each clip once its encoded part exists, so a re-encode needs little more disk than the clips. */
  removeInputs?: boolean
}

const DEFAULT_THREADS = 2
const defaultTimeout = (mediaMs: number): number => 60_000 + mediaMs * 10

const listFile = async (workDir: string, name: string, paths: readonly string[]): Promise<string> => {
  const list = join(workDir, name)
  await writeFile(list, paths.map(path => `file '${path.replaceAll("'", "'\\''")}'`).join('\n'))
  return list
}

export const composeClips = async (inputs: readonly ComposeInput[], output: string, options: ComposeOptions): Promise<ComposeResult> => {
  if (inputs.length === 0) throw new Error('Nothing to compose.')
  const threads = options.threads ?? DEFAULT_THREADS
  const timeoutFor = options.timeoutFor ?? defaultTimeout
  let peakRssBytes: number | undefined
  const run = async (args: string[], mediaMs: number) => {
    const stats = await runBoundedCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], {
      timeoutMs: timeoutFor(mediaMs), ...(options.signal ? { signal: options.signal } : {}),
      ...(options.maxRssBytes ? { maxRssBytes: options.maxRssBytes } : {}), ...(options.niceness ? { niceness: options.niceness } : {}),
    })
    if (stats.peakRssBytes !== undefined) peakRssBytes = Math.max(peakRssBytes ?? 0, stats.peakRssBytes)
  }
  options.onStage?.('reading clips')
  const probes: ClipProbe[] = []
  const known = new Map<string, ClipProbe>()
  for (const input of inputs) {
    const probe = known.get(input.path) ?? await probeClip(input.path, options.signal)
    known.set(input.path, probe)
    probes.push(probe)
  }
  const durationMs = timelineDurationMs(inputs, probes)
  const frame = frameOf(probes)
  const done = (method: ComposeResult['method']): ComposeResult => ({ method, durationMs, ...frame, ...(peakRssBytes !== undefined ? { peakRssBytes } : {}) })
  if (!options.layers?.length && !options.advanced && options.audioCrossfadeMs === undefined && canStreamCopy(inputs, probes)) {
    options.onStage?.('joining by copy')
    const list = await listFile(options.workDir, 'clips.txt', inputs.map(input => input.path))
    try {
      await run(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', output], durationMs)
      return { ...done('copy'), width: probes[0]!.width, height: probes[0]!.height }
    } catch (error) {
      // Parameters that look equal can still refuse to join (differing extradata); encoding always can.
      if (options.signal?.aborted) throw error
    }
  }
  if (options.layers?.length || options.advanced || options.audioCrossfadeMs !== undefined || inputs.some(editsBeyondTrim)) {
    options.onStage?.('encoding timeline')
    const fade = options.audioCrossfadeMs ?? 30
    if (inputs.length <= 48) {
      await run(timelineArguments(inputs, probes, frame, output, threads, fade, options.layers), durationMs)
    } else {
      // Render with neighbours on both sides of each boundary. Crop the overlapping
      // handles in frames and samples, then mix independent regions once in project time.
      const placed = placeClips(inputs, probes)
      const parts: ComposeInput[] = []
      const info: ClipProbe[] = []
      const frameAt = (time: number) => Math.round(time * 30 / 1000)
      for (let i = 0; i < inputs.length; i += 32) {
        const next = Math.min(inputs.length, i + 32)
        const first = Math.max(0, i - 2), last = Math.min(inputs.length, next + 2)
        const from = placed[i]!.start, to = placed[next]?.start ?? durationMs
        const count = frameAt(to)-frameAt(from)
        if (count <= 0) continue
        const offset = from - placed[first]!.start
        const path = join(options.workDir, `render-${i}.mov`)
        const args = timelineArguments(inputs.slice(first,last),probes.slice(first,last),frame,path,threads,fade)
        const filter = args.indexOf('-filter_complex')+1
        args[filter] += `;[v]tpad=stop_mode=clone:stop_duration=0.1,trim=start_frame=${frameAt(offset)}:end_frame=${frameAt(offset)+count},setpts=PTS-STARTPTS[partv];[a]apad,atrim=start_sample=${offset*48}:end_sample=${(offset+to-from)*48},asetpts=PTS-STARTPTS[parta]`
        args.splice(filter+1,args.length, '-map','[partv]','-map','[parta]','-c:v','libx264','-crf','16','-preset','veryfast','-threads',String(threads),'-c:a','pcm_s16le',path)
        await run(args, to-from)
        parts.push({path,trimEndMs:to-from})
        info.push({ ...await probeClip(path,options.signal), durationMs:to-from })
      }
      await run(timelineArguments(parts,info,frame,output,threads,0,options.layers),durationMs)
    }
    const actual = await probeClip(output, options.signal)
    if (Math.abs(actual.durationMs - durationMs) > 1000 / 30 + 1) throw new Error(`Timeline duration ${actual.durationMs} ms differs from its clips (${durationMs} ms) by more than one frame.`)
    return { ...done('encode'), durationMs: actual.durationMs }
  }
  const lastUse = new Map(inputs.map((input, index) => [input.path, index]))
  const parts: string[] = []
  for (const [index, input] of inputs.entries()) {
    options.onStage?.(`encoding clip ${index + 1}/${inputs.length}`)
    const part = join(options.workDir, `part-${String(index).padStart(3, '0')}.mov`)
    await run(normalizeArguments(input, probes[index]!, frame, part, threads), clipDurationMs(input, probes[index]!))
    parts.push(part)
    if (options.removeInputs && lastUse.get(input.path) === index) await rm(input.path, { force: true })
  }
  options.onStage?.('joining encoded clips')
  await run(joinArguments(await listFile(options.workDir, 'parts.txt', parts), output, threads), durationMs)
  return done('encode')
}

/** atempo takes 0.5–2 per stage: a rate outside that is reached by several stages. */
export const atempoChain = (speed: number): string[] => {
  const stages: string[] = []
  let rest = speed
  while (rest > 2) { stages.push('atempo=2'); rest /= 2 }
  while (rest < 0.5) { stages.push('atempo=0.5'); rest /= 0.5 }
  if (Math.abs(rest - 1) > 1e-6) stages.push(`atempo=${rest.toFixed(6)}`)
  return stages
}

/** The picture cropped around (x, y) by `zoom`, kept inside the frame; it is scaled to the common frame after. */
const cropFilter = (reframe: NonNullable<ComposeInput['reframe']>): string => {
  const z = reframe.zoom.toFixed(6), half = (reframe.zoom * 2).toFixed(6)
  return `crop=w=iw/${z}:h=ih/${z}:x=min(max(iw*${reframe.x.toFixed(6)}-iw/${half}\\,0)\\,iw-iw/${z}):y=min(max(ih*${reframe.y.toFixed(6)}-ih/${half}\\,0)\\,ih-ih/${z})`
}

/**
 * One graph, one video encoder and one audio encoder (docs/design/agent-plaza/40 §3.3).
 * Picture: each clip is trimmed, played at its speed, cropped, fitted to the frame, held on its last
 * frame and cut to a whole number of frames by cumulative time; clips meet by concatenation, or by a
 * crossfade where a clip dissolves in. Sound runs as one track with its own cut points: a cut sits at
 * the picture cut moved by the clip's audioShiftMs, the sound on each side reaching past it by half the
 * crossfade; a dissolve crossfades the sound over the dissolve. Sound beyond the footage is silence.
 */
type AudioLayer = NonNullable<import('@mina/contracts/modules/media/composition').CompositionTimeline['audioRegions']>[number] & { path: string }
export function timelineArguments(inputs: readonly ComposeInput[], probes: readonly ClipProbe[], frame: Frame, output: string, threads = 2, crossfadeMs = 30, layers: AudioLayer[] = []): string[] {
  const FPS = 30, frameAt = (ms: number) => Math.round(ms * FPS / 1000)
  const placed = placeClips(inputs, probes), total = placed.at(-1)?.end ?? 0
  const graph: string[] = []
  // Picture.
  const pictures: Array<{ label: string; index: number } | undefined> = []
  for (const [i, input] of inputs.entries()) {
    const probe = probes[i]!, clip = placed[i]!, start = input.trimStartMs ?? 0, end = start + sourceSpanMs(input, probe)
    if (end <= start) throw new Error(`Clip ${i + 1} has no picture in the requested range.`)
    const count = frameAt(clip.end) - frameAt(clip.start)
    if (count <= 0) { pictures.push(undefined); continue }
    const speed = input.speed ?? 1
    graph.push(`[${i}:v:0]trim=start=${seconds(start)}:end=${seconds(end)},setpts=PTS-STARTPTS${speed !== 1 ? `,setpts=PTS/${speed}` : ''}`
      + `${input.reframe && input.reframe.zoom > 1 ? `,${cropFilter(input.reframe)}` : ''},scale=${frame.width}:${frame.height}:force_original_aspect_ratio=decrease,pad=${frame.width}:${frame.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS},format=yuv420p,`
      + `tpad=stop_mode=clone:stop_duration=${seconds((input.holdMs ?? 0) + 100)},trim=end_frame=${count},settb=1/${FPS},setpts=N/(${FPS}*TB)[v${i}]`)
    pictures.push({ label: `v${i}`, index: i })
  }
  const shown = pictures.filter((item): item is { label: string; index: number } => Boolean(item))
  if (!shown.length) throw new Error('The edit is shorter than a video frame.')
  let video = shown[0]!.label
  for (const [n, item] of shown.slice(1).entries()) {
    const clip = placed[item.index]!, overlap = frameAt(clip.start + clip.dissolveMs) - frameAt(clip.start), next = `vj${n + 1}`
    graph.push(overlap > 0
      ? `[${video}][${item.label}]xfade=transition=fade:duration=${(overlap / FPS).toFixed(6)}:offset=${(frameAt(clip.start) / FPS).toFixed(6)}[${next}]`
      : `[${video}][${item.label}]concat=n=2:v=1:a=0,settb=1/${FPS}[${next}]`)
    video = next
  }
  graph.push(`[${video}]null[v]`)
  // Sound: the cut into each clip, at the picture cut moved by its shift, kept in order and inside the clips around it.
  const cuts: number[] = [0]
  for (let i = 1; i < inputs.length; i++) {
    const clip = placed[i]!
    if (clip.dissolveMs > 0) { cuts.push(clip.start); continue }
    // Not before the clip before it has finished dissolving in, nor past where the clip after it
    // dissolves in: a dissolve's sound overlaps over the whole dissolve.
    const after = placed[i + 1], low = Math.max(cuts[i - 1]!, placed[i - 1]!.start + placed[i - 1]!.dissolveMs) + 1, high = (after && after.dissolveMs > 0 ? after.start : clip.end) - 1
    cuts.push(Math.max(low, Math.min(high, clip.start + (inputs[i]!.audioShiftMs ?? 0))))
  }
  const ends = inputs.map((_, i) => i + 1 < inputs.length ? (placed[i + 1]!.dissolveMs > 0 ? placed[i]!.end : cuts[i + 1]!) : total)
  const cores = inputs.map((_, i) => ends[i]! - cuts[i]!)
  const fade = Math.max(0, Math.min(crossfadeMs, ...cores.map(core => core / 2)))
  for (const [i, input] of inputs.entries()) {
    const probe = probes[i]!, clip = placed[i]!, speed = input.speed ?? 1, from = input.trimStartMs ?? 0
    const hardIn = i > 0 && clip.dissolveMs === 0, hardOut = i + 1 < inputs.length && placed[i + 1]!.dissolveMs === 0
    const a0 = i === 0 ? 0 : hardIn ? cuts[i]! - fade / 2 : clip.start
    const a1 = i + 1 === inputs.length ? total : hardOut ? cuts[i + 1]! + fade / 2 : clip.end
    const length = a1 - a0
    // Timeline time t of this clip shows source time from + (t - start) × speed, beyond its range too.
    const s0 = from + (a0 - clip.start) * speed, s1 = from + (a1 - clip.start) * speed
    const low = Math.max(0, s0), high = Math.min(probe.durationMs, s1)
    if (!probe.audioCodec || input.audio === 'mute' || high <= low) graph.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${seconds(length)},asetpts=PTS-STARTPTS[a${i}]`)
    else graph.push(`[${i}:a:0]atrim=start=${seconds(low)}:end=${seconds(high)},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo`
      + `${atempoChain(speed).map(stage => `,${stage}`).join('')},adelay=${Math.round((low - s0) / speed)}:all=1,apad,atrim=duration=${seconds(length)}[a${i}]`)
  }
  let audio = 'a0'
  for (let i = 1; i < inputs.length; i++) {
    const next = `mix${i}`, overlap = placed[i]!.dissolveMs > 0 ? placed[i]!.dissolveMs : fade
    graph.push(overlap > 0 ? `[${audio}][a${i}]acrossfade=d=${seconds(overlap)}:c1=tri:c2=tri[${next}]` : `[${audio}][a${i}]concat=n=2:v=0:a=1[${next}]`)
    audio = next
  }
  const active = layers.filter(r => !r.mute && r.startMs < total)
  if (active.length) {
    const sources = active.map((r, index) => {
      const fadeIn = r.fadeInMs ? `,afade=t=in:d=${seconds(r.fadeInMs)}` : ''
      const fadeOut = r.fadeOutMs ? `,afade=t=out:st=${seconds(r.sourceOutMs-r.sourceInMs-r.fadeOutMs)}:d=${seconds(r.fadeOutMs)}` : ''
      graph.push(`[${inputs.length+index}:a:0]atrim=start=${seconds(r.sourceInMs)}:end=${seconds(r.sourceOutMs)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume=${r.gainDb}dB${fadeIn}${fadeOut},adelay=${r.startMs}:all=1[layer${index}]`)
      return `[layer${index}]`
    })
    graph.push(`[${audio}]${sources.join('')}amix=inputs=${active.length+1}:duration=first:normalize=0,alimiter=limit=0.98:level=0:latency=1[mixed]`)
    audio = 'mixed'
  }
  graph.push(`[${audio}]apad,atrim=duration=${seconds(total)}[a]`)
  return ['-filter_complex_threads', '1', ...[...inputs, ...active].flatMap(input => ['-threads', '1', '-i', input.path]), '-filter_complex', graph.join(';'),
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-threads', String(threads), '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output]
}
