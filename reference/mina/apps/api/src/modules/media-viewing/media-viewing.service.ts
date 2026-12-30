import { createWriteStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { MediaObservationSchema, type MediaObservation, type MediaViewingResult } from '@mina/contracts/modules/production/edit-protocol'
import type { ScratchSpace } from '../../lib/process/scratch'
import { HttpError } from '../../lib/http/http-error'
import type { ReferenceMedia } from '../reference-video/reference-video.service'
import { measureAudio, audioClip, detectHardCuts, detectSilence, probeVideo, proxyClip } from './media-processing'
import { frameSheets, soundTimeline, type ViewingRange } from './processing'
import type { ViewingKey, ViewingRepository } from './viewing.repository'

export interface ViewingModel {
  key: string; video: boolean; vision: boolean
  observe(input: { method: 'video' | 'frames'; from: number; to: number; frames?: Array<{ times: number[]; bytes: Uint8Array }>; video?: Uint8Array | string; mime?: string; signal: AbortSignal }): Promise<{ result: MediaObservation; tokens: number }>
  listen?(bytes: Uint8Array, startMs: number, signal: AbortSignal): Promise<{ summary: string; tokens: number }>
  rejectVideo(reason: string): void
  transcribe?(bytes: Uint8Array, signal?: AbortSignal): Promise<Array<{ start: number; end: number; text: string }>>
}
export type ViewingResult = MediaViewingResult
export class MediaViewingService {
  constructor(private readonly deps: { media: ReferenceMedia; repository: ViewingRepository; scratch: ScratchSpace; maxBytes?: number }) {}
  private audioCache = new Map<string,ReturnType<typeof measureAudio>>()
  async audio(accountId:string, mediaObjectId:string) {
    const source = await this.deps.media.getReadyMediaObject(accountId,mediaObjectId)
    const key=JSON.stringify([accountId,mediaObjectId])
    const cached=this.audioCache.get(key)
    if(cached) return cached
    const max=this.deps.maxBytes ?? 512*1024**2
    const work=this.deps.scratch.use('mina-audio-',(source.byteSize??max)+1024**2,async dir=>{
      const signal=AbortSignal.timeout(180000)
      const path=join(dir.path,'source')
      await pipeline(Readable.fromWeb(await this.deps.media.readObjectStream(accountId,mediaObjectId,max,signal) as never),createWriteStream(path),{signal})
      return measureAudio(path,signal)
    })
    if(this.audioCache.size>=256) this.audioCache.delete(this.audioCache.keys().next().value!)
    this.audioCache.set(key,work)
    try { return await work } catch(error){ this.audioCache.delete(key); throw error }
  }
  async watch(accountId: string, mediaObjectId: string, range: [number, number] | undefined, model: ViewingModel, signal?: AbortSignal, detail: 'quality' | 'economy' = 'economy'): Promise<ViewingResult> {
    const source = await this.deps.media.getReadyMediaObject(accountId, mediaObjectId)
    if (source.kind === 'audio') {
      signal?.throwIfAborted()
      const measured = await this.audio(accountId, mediaObjectId)
      signal?.throwIfAborted()
      const start = Math.round(range?.[0] ?? 0)
      const end = Math.min(measured.durationMs, Math.round(range?.[1] ?? measured.durationMs))
      if (start < 0 || end <= start) throw new HttpError(422, 'MEDIA_VIEWING_RANGE', 'Choose a range inside this audio file.')
      const pauses = measured.silence.filter(s => s.startMs < end && s.endMs > start)
        .map(s => ({ from: Math.max(start, s.startMs) / 1000, to: Math.min(end, s.endMs) / 1000 }))
      const from = Math.floor(start * measured.waveform.length / measured.durationMs)
      const to = Math.ceil(end * measured.waveform.length / measured.durationMs)
      const levels = measured.waveform.slice(from, to)
      let heard: { summary: string; tokens: number } | undefined
      if (model.listen && end - start <= 120000) {
        const max = this.deps.maxBytes ?? 512 * 1024 ** 2
        const stop = signal ? AbortSignal.any([signal, AbortSignal.timeout(180000)]) : AbortSignal.timeout(180000)
        try {
          heard = await this.deps.scratch.use('mina-listen-', (source.byteSize ?? max) + 1024 ** 2, async dir => {
            const path = join(dir.path, 'source')
            await pipeline(Readable.fromWeb(await this.deps.media.readObjectStream(accountId, mediaObjectId, max, stop) as never), createWriteStream(path), { signal: stop })
            const bytes = await audioClip(path, start / 1000, end / 1000, dir.path, stop)
            return model.listen!(bytes, start, stop)
          })
        } catch (error) {
          signal?.throwIfAborted()
          // Only a model without audio support can degrade to measurements here.
          // Propagate policy, quota, IO and other failures through normal job handling.
          if (!(error instanceof Error) || !/^(Audio unavailable|unsupported)$|(?:audio|file).{0,48}(?:unsupported|not supported)|(?:unsupported|does not support).{0,48}audio/i.test(error.message)) throw error
        }
      }
      const summary = heard?.summary.slice(0, 7000) ?? (end - start > 120000
        ? 'Waveform only. Use ranges of up to 120 seconds for native audio analysis.'
        : 'Waveform only. Timbre, words and rhythm have not been verified.')
      return { mediaObjectId, range: [start, end], method: heard ? 'audio' : 'waveform', cached: false,
        tokens: heard?.tokens ?? 0, sourceDurationMs: measured.durationMs,
        result: { picture: [], defects: [], usable: [], sound: { speech: [], recognized: false, pauses },
          summary: summary + '\nNormalized peaks at ' + (measured.durationMs / measured.waveform.length).toFixed(1) + ' ms intervals from bin ' + from + ': ' + JSON.stringify(levels) } }
    }
    const image = source.kind === 'image'
    if (!model.vision && (!model.video || image)) throw new HttpError(422, 'MEDIA_VIEWING_NO_VISION', { fallbackMessage: 'No model that can read images is available. The picture cannot be checked.' })
    const fromMs = range ? Math.round(range[0]) : 0
    const toMs = range ? Math.round(range[1]) : Math.round((source.durationSeconds ?? (image ? 0.001 : 0)) * 1000)
    if (range && range[1] <= range[0]) throw new HttpError(422, 'MEDIA_VIEWING_RANGE', { fallbackMessage: 'The range must end after it starts.' })
    const knownMs = !image && source.durationSeconds ? Math.round(Number(source.durationSeconds) * 1000) : undefined
    // A range past the material's end is said as it is, never shrunk to the last frame and watched (docs/design/agent-plaza/40 §4.2).
    const outside = (durationMs: number) => new HttpError(422, 'MEDIA_VIEWING_RANGE_OUTSIDE', { fallbackMessage: `The requested range ${fromMs}–${toMs} ms starts at or after the end of this material, which is ${durationMs} ms long. Ranges are milliseconds of the material's own time.` })
    if (range && knownMs !== undefined && fromMs >= knownMs) throw outside(knownMs)
    const withLength = <T extends object>(value: T) => knownMs !== undefined ? { ...value, sourceDurationMs: knownMs } : value
    // A `quality` viewing is its own cache entry: its frames are the source's own, so an economy result never stands in for it.
    const density = range ? 'close:250:768:12:v1' : image ? 'image:v1' : 'scan:500:512:v1'
    const base = { accountId, mediaObjectId, rangeFromMs: fromMs, rangeToMs: toMs, density: detail === 'quality' && !image ? `${density}:full` : density, model: model.key }
    const methods: Array<'video' | 'frames'> = model.video && !image ? ['video', 'frames'] : ['frames']
    const whole = !range && !image
    const find = async () => { for (const method of methods) { const record = await this.deps.repository.find({ ...base, method, ...(whole ? { whole } : {}) }); if (record) return withLength({ mediaObjectId, range: [record.rangeFromMs, record.rangeToMs] as [number, number], method, cached: true, result: record.result, tokens: 0 }) } }
    const cached = await find(); if (cached) return cached
    // The whole material is one viewing, whatever length its latest probe measured.
    return this.deps.repository.exclusive({ accountId, id: JSON.stringify(whole ? { ...base, rangeToMs: 'whole' } : base) }, async leaseSignal => {
      signal = signal ? AbortSignal.any([signal, leaseSignal]) : leaseSignal
      const already = await find(); if (already) return already
      signal?.throwIfAborted()
      const maxBytes = image ? 24 * 1024 ** 2 : this.deps.maxBytes ?? 512 * 1024 ** 2
      if ((source.byteSize ?? 0) > maxBytes) throw new HttpError(413, 'MEDIA_VIEWING_TOO_LARGE', { fallbackMessage: 'This material is too large to watch on this server.' })
      return this.deps.scratch.use('mina-viewing-', (source.byteSize ?? maxBytes) + 24 * 1024 ** 2, async dir => {
        const started = Date.now(), controller = new AbortController()
        const abort = () => controller.abort(signal?.reason)
        if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true })
        const stop = dir.watch(() => controller.abort(new Error('The viewing exceeded its scratch reservation.')))
        const deadline = setTimeout(() => controller.abort(new Error('The viewing timed out.')), 15 * 60_000)
        try {
          const path = join(dir.path, 'source')
          await pipeline(Readable.fromWeb(await this.deps.media.readObjectStream(accountId, mediaObjectId, maxBytes, controller.signal) as never), createWriteStream(path), { signal: controller.signal })
          const probe = image ? undefined : await probeVideo(path, controller.signal)
          const durationMs = image ? 1 : Math.round(probe!.durationSeconds * 1000)
          if (range && fromMs >= durationMs) throw outside(durationMs)
          const selected: ViewingRange = { fromMs, toMs: Math.min(toMs || durationMs, durationMs), close: Boolean(range) }
          if (selected.toMs <= selected.fromMs) throw new HttpError(422, 'MEDIA_VIEWING_RANGE_OUTSIDE', { fallbackMessage: `This material has no picture in ${fromMs}–${toMs} ms; it is ${durationMs} ms long.` })
          const from = selected.fromMs / 1000, to = selected.toMs / 1000
          const pauses = probe?.hasAudio ? await detectSilence(path, probe.durationSeconds, controller.signal) : [{ start: 0, end: to }]
          const sound = soundTimeline(pauses, from, to)
          // Measured, like the sound: where the take's compositions meet. A failed measurement leaves them out.
          const cuts = image ? undefined : await detectHardCuts(path, from, to, controller.signal).catch(() => { controller.signal.throwIfAborted(); return undefined })
          if (probe?.hasAudio && model.transcribe) {
            try {
              const transcript = await model.transcribe(await audioClip(path, from, to, dir.path, controller.signal), controller.signal)
              if (transcript.length) { sound.speech = transcript.map(line => ({ from: from + line.start, to: Math.min(to, from + line.end), text: line.text })); sound.recognized = true }
            } catch { controller.signal.throwIfAborted() }
          }
          let fallbackReason: string | undefined
          for (const method of methods) {
            if (method === 'frames' && !model.vision) throw new Error('No model that can read images is available. The picture cannot be checked.')
            let temporaryId: string | undefined
            try {
              controller.signal.throwIfAborted()
              const frames = method === 'frames' ? image ? [{ times: [0], bytes: new Uint8Array(await readFile(path)) }] : await frameSheets(path, selected, dir.path, controller.signal, detail) : undefined
              let video: Uint8Array | string | undefined
              if (method === 'video') {
                const bytes = await proxyClip(path, from, to, 'light', dir.path, probe!.hasAudio, controller.signal)
                if (bytes.byteLength <= 15 * 1024 ** 2) video = bytes
                else { const temporary = await this.deps.media.createFromBuffer({ accountId, body: bytes, kind: 'video', mimeType: 'video/mp4', origin: 'system_generated', purpose: 'temporary', retention: 'temporary', signal: controller.signal }); temporaryId = temporary.id; video = await this.deps.media.createReadUrl(accountId, temporary.id) }
              }
              const observed = await model.observe({ method, from, to, signal: controller.signal, ...(frames ? { frames, mime: image ? source.mimeType ?? 'image/jpeg' : 'image/jpeg' } : {}), ...(video ? { video } : {}) })
              const result = MediaObservationSchema.parse({ ...observed.result, sound, cuts })
              for (const list of [result.picture, result.defects, result.usable]) for (const span of list) { span.from = Math.max(from, Math.min(to, span.from)); span.to = Math.max(span.from, Math.min(to, span.to)) }
              const key: ViewingKey = { ...base, method }
              await this.deps.repository.save({ ...key, result, metadata: { tokens: observed.tokens, bytes: source.byteSize, elapsedMs: Date.now() - started, ...(fallbackReason ? { fallbackReason } : {}) } })
              return { mediaObjectId, range: [selected.fromMs, selected.toMs] as [number, number], method, cached: false, result, tokens: observed.tokens, sourceDurationMs: durationMs, ...(fallbackReason ? { fallbackReason } : {}) }
            } catch (error) {
              controller.signal.throwIfAborted()
              if (method !== 'video') throw error
              fallbackReason = error instanceof Error ? error.message.slice(0, 300) : 'Video input was refused.'
              if (/video|timed?\s*out|timeout|unsupported|media|400|422/i.test(fallbackReason)) model.rejectVideo(fallbackReason)
            } finally { if (temporaryId) await this.deps.media.discard(accountId, temporaryId).catch(() => undefined) }
          }
          throw new Error('This material could not be watched.')
        } finally { clearTimeout(deadline); stop(); signal?.removeEventListener('abort', abort) }
      })
    })
  }
}
