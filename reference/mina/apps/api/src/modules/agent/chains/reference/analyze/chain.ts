/**
 * Breaks a reference video down (docs/design/agent-plaza/11 §3). The file is measured first (cuts,
 * stills, sound); then each segment is read by the model, by watching it when the model takes video
 * (path A) or from three stills per shot (path B), in parallel; then the whole-film layers are
 * written from the shots. A segment that fails is recorded and can be read again alone.
 */
import type { UserModelMessage } from 'ai'
import {
  ReferenceBreakdownSchema, type ReferenceBreakdown, type ReferenceShot,
} from '@mina/contracts/modules/reference-video'
import type { MinaLocale } from '@mina/i18n'
import { DEFAULT_VIEWING_DETAIL, type ViewingDetail } from '@mina/contracts/modules/media/viewing-detail'

import { appLogger } from '../../../../../lib/logger/logger'
import { estimateTokens } from '../../../../../lib/ai/request-budget'
import { isVideoFetchFailure, isVideoInputRejection, NO_VIDEO_MARKER, VideoInputDroppedError, videoInputDropped, videoPart } from '../../../../../lib/ai/video-parts'
import { applicationFailure, ClassifiedChatAssistantError } from '../../../../chat/chat-error-classifier'
import { waitForModelRetry } from '../../../../../lib/ai/call-policy'
import type { ChainModule, ChainRuntimeDeps } from '../../../core/chain-module'
import { assembleSystemForChain } from '../../../core/prompting/assemble-prompt'
import { latestUserText, runLocale } from '../../../core/runtime/messages'
import { runProtocolCompletion, type ProtocolParser } from '../../../core/runtime/protocol-completion'
import { publishStep } from '../../../core/runtime/step-events'
import type { PreparedReference } from '../../../../reference-video/reference-video.service'
import type { SegmentResult, StoredCut } from '../../../../reference-video/reference.repository'
import { ANALYSIS_FRAME_PLAN, evenlySpaced, framePlan, frameBatches, framesPerCall, halves, pieceFrameTimes, shotRangeLabel, speechWindows, summarySections, timecode, videoSegments, type FramePlan } from '../../../../reference-video/segments'
import { referenceAnalyzePrompts as prompts } from './prompt'
import {
  parseSectionOutput, parseSynthesisOutput, parseUnitOutput,
  type SectionOutput, type SynthesisOutput, type UnitOutput, type UnitOverlay, type UnitShot,
} from './schema'

const chainKey = 'reference.analyze' as const
const VIDEO_CONCURRENCY = 4
const FRAME_CONCURRENCY = 8
const SPEECH_CONCURRENCY = 4
/** A light proxy larger than this is not sent at all: the segment is read from stills instead. */
const LIGHT_INLINE_MAX_BYTES = 24 * 1024 * 1024
/** Above this many characters of shot lines the final summary reads the section summaries only. */
const SHOT_LINES_IN_SYNTHESIS = 60_000

const definition: ChainModule['definition'] = {
  contextNeeds: { attachments: false, generationProfile: false, history: false, storyAssets: false, styleProfile: false },
  descriptionMessageKey: 'agent_chain_reference_analyze_description',
  family: 'production',
  key: chainKey,
  resultKind: 'text',
  titleMessageKey: 'agent_chain_reference_analyze_title',
}

interface Unit { key: string; kind: 'video' | 'frames'; shots: number[]; start: number; end: number }

const mapLimit = async <T, R>(items: readonly T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> => {
  const results = new Array<R>(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const at = next++; results[at] = await map(items[at]!) }
  }))
  return results
}

/** Runs of consecutive shots: a retry of failed shots never spans the shots that already succeeded. */
const contiguousRuns = (cuts: readonly StoredCut[]): StoredCut[][] => {
  const runs: StoredCut[][] = []
  for (const cut of cuts) {
    const last = runs[runs.length - 1]
    if (last && last[last.length - 1]!.index === cut.index - 1) last.push(cut)
    else runs.push([cut])
  }
  return runs
}

const aspectOf = (width?: number, height?: number): string | undefined => {
  if (!width || !height) return undefined
  const known: Array<[string, number]> = [['16:9', 16 / 9], ['9:16', 9 / 16], ['4:3', 4 / 3], ['3:4', 3 / 4], ['1:1', 1], ['21:9', 21 / 9], ['2.39:1', 2.39], ['4:5', 4 / 5]]
  const ratio = width / height
  const [label, value] = known.reduce((best, item) => Math.abs(item[1] - ratio) < Math.abs(best[1] - ratio) ? item : best)
  return Math.abs(value - ratio) / value < 0.04 ? label : `${width}:${height}`
}

/** What a piece is, beyond its times: the rest of a long shot (no cut before it), or a picture standing still. */
const pieceMarks = (cut: StoredCut, zh: boolean): string => [
  cut.continuous ? (zh ? '接上一镜，无剪辑点' : 'continues the piece before, no cut') : '',
  cut.hold ? (zh ? '画面静止' : 'picture stands still') : '',
].filter(Boolean).map(mark => ` · ${mark}`).join('')

const shotTable = (cuts: readonly StoredCut[], zh: boolean, offset = 0): string => cuts.map(cut => {
  const relative = offset ? ` (${zh ? '本段' : 'in this clip'} ${timecode(cut.start - offset)}–${timecode(cut.end - offset)})` : ''
  const sound = cut.soundShare === undefined ? '' : ` · ${zh ? '有声占比' : 'sound'} ${Math.round(cut.soundShare * 100)}%`
  return `R${cut.index} ${timecode(cut.start)}–${timecode(cut.end)}${relative} · ${(cut.end - cut.start).toFixed(1)}s${sound}${pieceMarks(cut, zh)}`
}).join('\n')

export interface TranscriptLine { start: number; end: number; text: string }

/** The transcribed words that fall in a span, for the request reading it; `offset` makes times relative to a clip. */
const transcriptBlock = (lines: readonly TranscriptLine[] | undefined, span: { start: number; end: number }, zh: boolean): string => {
  if (!lines) return zh
    ? '没有音轨转写：台词只按画面上的字幕逐字记录（speechSource 写 subtitle），读不到就留空。'
    : 'There is no transcript of the sound: record words only from on-screen subtitles, verbatim (speechSource "subtitle"); leave them empty when none can be read.'
  const inside = lines.filter(line => line.end > span.start && line.start < span.end && line.text.trim())
  if (!inside.length) return zh ? '音轨转写：这段没有识别到语音。' : 'Transcript of the sound: no speech was recognised in this span.'
  return [zh ? '音轨转写（按时间，逐字；把每句放进它所在的镜头，speechSource 写 audio）：' : 'Transcript of the sound (timed, verbatim; put each line in the shot it falls in, speechSource "audio"):',
    ...inside.map(line => `${timecode(line.start)}–${timecode(line.end)} ${line.text.trim()}`)].join('\n')
}

const unitRepair = (header: string) => (raw: string, errors: string[]) => [
  header, `Invalid output:\n${raw}`, `Parser errors:\n${errors.map(error => `- ${error}`).join('\n')}`,
  'Rewrite it as exactly the JSON the output protocol requires, for the listed shots only. No commentary.',
].join('\n\n')

export const referenceAnalyzeChain: ChainModule = {
  definition,
  prompts,
  createExecutor: deps => async input => {
    const intent = input.run?.runIntent
    const service = deps.referenceVideos
    if (intent?.mode !== 'analyze_reference' || !service) throw applicationFailure('CHAT_ASSISTANT_RESPONSE_FAILED', 'Reference analysis needs a reference video of this episode.', { chainKey })
    const locale = runLocale(input)
    const zh = locale === 'zh-Hans'
    const signal = input.control?.signal
    const system = await assembleSystemForChain(deps, input, chainKey, prompts)
    const request = latestUserText(input.history).trim()

    // The model that watches: the account's video-understanding model when one is chosen, else this conversation's.
    const chosen = await deps.videoModelFactory?.().catch(() => undefined)
    const factory = chosen ?? deps.modelFactory
    const modelId = factory.modelId?.()
    const facts = modelId ? await deps.languageModelFacts?.(modelId).catch(() => undefined) : undefined
    if (facts?.vision === false) {
      throw applicationFailure('CHAT_ASSISTANT_RESPONSE_FAILED', `The model ${modelId} reads neither video nor images; choose a model that reads images to analyse a reference video.`, { chainKey })
    }
    // A route seen reading video counts as much as the catalogue saying so; one that refused or dropped video does not.
    const confirmed = factory.videoInputConfirmed?.() === true
    let watch = (facts?.video === true || confirmed) && !factory.videoInputRefused?.()
    const llm: ChainRuntimeDeps = { ...deps, modelFactory: factory }

    const referenceId = intent.referenceId
    const record = await service.get(input.accountId, referenceId)
    await service.repository.update(input.accountId, referenceId, { status: 'analyzing', error: null, ...(input.run ? { analysisRunId: input.run.id } : {}), progress: { done: 0, total: 0, stage: 'prepare' } })
    try {
      const outcome = await service.withPrepared(input.accountId, referenceId, async prepared => {
        const cuts = prepared.cuts
        // A retry of this same run after a crash keeps what its first attempt finished, as a "failed" retry does.
        const resume = intent.scope === 'failed' || (input.run?.attempt ?? 1) > 1
        const kept = resume ? Object.entries(prepared.record.segments).filter(([, result]) => result.status === 'succeeded') : []
        if (!resume) await service.repository.update(input.accountId, referenceId, { segments: {} })
        const covered = new Set(kept.flatMap(([, result]) => (result.shots as UnitShot[]).map(shot => shot.index)))
        const transcript = await transcribeSound(deps, prepared, resume, signal)
        const pending = cuts.filter(cut => !covered.has(cut.index))
        // How densely this run reads stills: two a second, thinned only to keep the whole film within budget.
        const stillsPlan = framePlan(cuts, ANALYSIS_FRAME_PLAN)
        const framesOf = (cut: StoredCut) => pieceFrameTimes(cut, stillsPlan).length
        // The person's choice of detail: source-resolution stills one per image, or readable stills several per image.
        const detail = intent.detail ?? DEFAULT_VIEWING_DETAIL
        const perCall = framesPerCall(detail)
        const unitsFor = (frames: boolean): Unit[] => contiguousRuns(pending).flatMap((run): Unit[] => frames
          ? frameBatches(run, { framesOf, frames: perCall }).map(batch => {
            const inBatch = run.filter(cut => batch.shots.includes(cut.index))
            return { key: `f:${shotRangeLabel(batch.shots)}`, kind: 'frames' as const, shots: batch.shots, start: inBatch[0]!.start, end: inBatch[inBatch.length - 1]!.end }
          })
          : videoSegments(run).map(segment => ({ key: `v:${shotRangeLabel(segment.shots)}`, kind: 'video' as const, shots: segment.shots, start: segment.start, end: segment.end })))
        const units = unitsFor(!watch)
        let done = 0
        const total = units.length
        const results: Array<[string, SegmentResult]> = [...kept]
        const record = async (key: string, result: SegmentResult) => {
          results.push([key, result])
          await service.saveSegment(prepared.record, key, result)
        }
        const progress = async () => {
          done += 1
          await service.repository.update(input.accountId, referenceId, { progress: { done, total, stage: 'analyze' } })
          publishStep(input, 'reference.progress', 'compile', 'delta', { data: { chainKey, done, total } })
        }

        /** One batch read twice at most; a batch that still fails is split in half and each half read alone, down to single pieces. */
        const readBatch = async (shots: number[]): Promise<void> => {
          let lastError: unknown
          for (let attempt = 1; attempt <= 2; attempt += 1) {
            try {
              const output = await withProviderBackoff(() => readStills(llm, input, prepared, shots, system, request, locale, transcript.lines, stillsPlan, detail), signal)
              await record(`f:${shotRangeLabel(shots)}`, { status: 'succeeded', method: 'frames', shots: output.shots, cast: output.cast, overlays: output.overlays, notes: output.notes, attempts: attempt })
              return
            } catch (error) {
              if (signal?.aborted) throw error
              lastError = error
            }
          }
          const split = halves(shots)
          if (split) { for (const half of split) await readBatch(half); return }
          await record(`f:${shotRangeLabel(shots)}`, { status: 'failed', method: 'frames', shots: [], cast: [], attempts: 2, error: errorText(lastError) })
        }
        const readFrames = async (shots: number[]): Promise<void> => {
          for (const batch of frameBatches(cuts.filter(cut => shots.includes(cut.index)), { framesOf, frames: perCall })) await readBatch(batch.shots)
        }

        await mapLimit(units, watch ? VIDEO_CONCURRENCY : FRAME_CONCURRENCY, async unit => {
          signal?.throwIfAborted()
          if (unit.kind === 'frames' || !watch) { await readFrames(unit.shots); await progress(); return }
          for (const mode of ['auto', 'light'] as const) {
            if (!watch) break
            try {
              const output = await watchSegment(llm, input, prepared, unit, mode, system, request, locale, { confirmed, transcript: transcript.lines })
              await record(unit.key, { status: 'succeeded', method: 'video', shots: output.shots, cast: output.cast, overlays: output.overlays, notes: output.notes, attempts: 1 })
              await progress()
              return
            } catch (error) {
              if (signal?.aborted) throw error
              // Refused outright, or accepted and never shown to the model: every later segment is read from stills.
              if (isVideoInputRejection(error) || error instanceof VideoInputDroppedError) { factory.rejectVideoInput?.(); watch = false; break }
              // A video the endpoint could not fetch or take whole is sent again light and inline; anything else is read from stills.
              if (!(mode === 'auto' && isVideoFetchFailure(error))) break
            }
          }
          await readFrames(unit.shots)
          await progress()
        })

        const succeeded = results.filter(([, result]) => result.status === 'succeeded')
        if (!succeeded.length) throw applicationFailure('CHAT_ASSISTANT_RESPONSE_FAILED', `No part of the reference could be read: ${results.map(([, result]) => result.error).filter(Boolean).slice(0, 2).join('; ') || 'unknown error'}`, { chainKey })
        await service.repository.update(input.accountId, referenceId, { progress: { done: total, total, stage: 'summary' } })
        return withProviderBackoff(() => summarise(llm, input, prepared, succeeded, system, request, locale, transcript), signal)
      }, { ...(signal ? { signal } : {}), onStage: async (stage, done, total) => {
        await service.repository.update(input.accountId, referenceId, { progress: { done, total, stage } })
        publishStep(input, `reference.${stage}`, 'compile', 'delta', { data: { chainKey, done, total } })
      } })
      const saved = await service.repository.saveBreakdown(input.accountId, referenceId, outcome.breakdown, undefined, {
        status: 'ready', method: outcome.method, model: modelId ?? null, progress: null, error: null })
      const breakdown = saved?.breakdown ?? outcome.breakdown
      const missing = breakdown.shots.filter(shot => shot.method === 'none').length
      const how = outcome.method === 'video' ? (zh ? '看视频' : 'watching the video') : outcome.method === 'frames' ? (zh ? '逐镜静帧' : 'stills of each shot') : (zh ? '看视频与逐镜静帧' : 'video and stills')
      const text = zh
        ? `已拆解参考片「${record.sourceName}」：${breakdown.overview.shotCount} 个镜头，${breakdown.overview.durationSeconds.toFixed(1)} 秒，方式：${how}${missing ? `；${missing} 个镜头未解析` : ''}。`
        : `Broke down "${record.sourceName}": ${breakdown.overview.shotCount} shots, ${breakdown.overview.durationSeconds.toFixed(1)}s, by ${how}${missing ? `; ${missing} shots could not be read` : ''}.`
      return { status: 'sent', parts: [{ type: 'text', text }] }
    } catch (error) {
      await service.repository.update(input.accountId, referenceId, { status: 'failed', progress: null, error: errorText(error).slice(0, 1_000) }).catch(() => undefined)
      throw error
    }
  },
}

/**
 * Waits between attempts when the provider itself failed (overloaded, unavailable, rate limited):
 * a busy upstream usually recovers within a minute or two, and the analysis would otherwise end on
 * the first refusal (docs/design/agent-plaza/30 §E24). Errors of the request or the reply are not waited on.
 */
export const PROVIDER_BACKOFF_MS = [15_000, 45_000, 90_000, 180_000] as const
const PASSING_CODES = new Set(['AI_PROVIDER_UNAVAILABLE', 'AI_PROVIDER_RATE_LIMITED', 'AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_NETWORK'])
const providerFailed = (error: unknown): boolean => {
  if (!(error instanceof ClassifiedChatAssistantError) || error.classification.origin === 'application') return false
  const { code, debugMessage } = error.classification
  // A relay often reports a busy upstream as a plain request failure; its words tell it apart from a refused request.
  return PASSING_CODES.has(code) || (code === 'AI_PROVIDER_REQUEST_FAILED' && /overload|unavailable|busy|capacity|try again|\b(429|50[0-4]|529)\b/i.test(debugMessage))
}
export const withProviderBackoff = async <T>(work: () => Promise<T>, signal: AbortSignal | undefined, waits: readonly number[] = PROVIDER_BACKOFF_MS): Promise<T> => {
  for (let attempt = 0; ; attempt += 1) {
    try { return await work() } catch (error) {
      if (signal?.aborted || attempt >= waits.length || !providerFailed(error)) throw error
      const wait = process.env.NODE_ENV === 'test' ? 0 : Math.max(waits[attempt]!, (error as ClassifiedChatAssistantError).classification.retryAfterMs ?? 0)
      await waitForModelRetry(wait, signal)
    }
  }
}

const errorText = (error: unknown): string => {
  const record = error as { classification?: { debugMessage?: string }; message?: string } | undefined
  return record?.classification?.debugMessage ?? (error instanceof Error ? error.message : String(error))
}


type RunInput = Parameters<ReturnType<ChainModule['createExecutor']>>[0]

const requireValue = <T>(completion: { value?: T; errors: string[] }, what: string): T => {
  if (completion.value !== undefined) return completion.value
  throw applicationFailure('CHAT_ASSISTANT_RESPONSE_FAILED', `${what}: ${completion.errors.slice(0, 3).join('; ') || 'no valid output'}`, { chainKey })
}

/** Only the listed shots, each once; what the model left out is an empty shot of this unit. */
const fitShots = (output: UnitOutput, shots: readonly number[]): UnitOutput => {
  const wanted = new Set(shots)
  const byIndex = new Map(output.shots.filter(shot => wanted.has(shot.index)).map(shot => [shot.index, shot]))
  return { ...output, shots: [...byIndex.values()].sort((a, b) => a.index - b.index) }
}

const requestLine = (request: string, zh: boolean) => request ? `${zh ? '用户的要求' : 'What the person asked'}:\n${request}` : ''

/**
 * Path A: the model watches the segment, given its cut list. A relay may accept the video and pass
 * on only the text; that shows as an answer of {@link NO_VIDEO_MARKER} or, on a route not yet seen
 * reading video, as far fewer input tokens than a watched clip costs. Either way the segment is
 * read again from stills ({@link VideoInputDroppedError}).
 */
const watchSegment = async (deps: ChainRuntimeDeps, input: RunInput, prepared: PreparedReference, unit: Unit, mode: 'auto' | 'light', system: string, request: string, locale: MinaLocale,
  options: { confirmed: boolean; transcript: readonly TranscriptLine[] | undefined }): Promise<UnitOutput> => {
  const zh = locale === 'zh-Hans'
  const service = deps.referenceVideos!
  const proxy = await service.proxyUrl(prepared, unit, mode === 'light' ? 'light' : 'standard', mode === 'light' ? 'inline' : 'auto', input.control?.signal)
  if (mode === 'light' && proxy.bytes > LIGHT_INLINE_MAX_BYTES) throw new Error('The light proxy is still too large to send.')
  const cuts = prepared.cuts.filter(cut => unit.shots.includes(cut.index))
  const header = [
    zh ? `## 任务：逐镜拆解这段视频（参考片 ${shotRangeLabel(unit.shots)}）` : `## Task: break this clip down shot by shot (reference ${shotRangeLabel(unit.shots)})`,
    zh ? `这段视频从全片 ${timecode(unit.start)} 开始。镜头由剪辑点测得，按下表逐镜返回：` : `The clip starts at ${timecode(unit.start)} of the whole film. Its shots were measured at the cuts; return them as listed:`,
    shotTable(cuts, zh, unit.start),
    transcriptBlock(options.transcript, unit, zh),
    zh ? `如果你实际收不到这段视频的画面，只返回空的 shots，并在 notes 里写 ${NO_VIDEO_MARKER}，不要依据文字猜测画面。`
      : `If no picture of this video actually reached you, return empty shots with ${NO_VIDEO_MARKER} in notes; do not guess the picture from the text.`,
    requestLine(request, zh),
  ].filter(Boolean).join('\n\n')
  try {
    let inputTokens: number | undefined
    const completion = await runProtocolCompletion(deps, { data: { chainKey, unit: unit.key, method: 'video' }, input, stepId: `reference.watch.${unit.shots[0]}` }, {
      buildRepairPrompt: unitRepair(header), parse: parseUnitOutput as ProtocolParser<UnitOutput>, system,
      content: [{ type: 'text', text: header }, videoPart(proxy.url, `reference ${shotRangeLabel(unit.shots)}`)],
      onUsage: usage => { inputTokens = usage.inputTokens },
    })
    const output = requireValue(completion, 'The clip breakdown was not valid')
    if (output.notes.includes(NO_VIDEO_MARKER)) throw new VideoInputDroppedError()
    // Token counts are only a hint where no route has been seen reading video; a confirmed route is trusted.
    if (!options.confirmed && videoInputDropped({ inputTokens, textTokens: estimateTokens(system) + estimateTokens(header), videoSeconds: unit.end - unit.start })) throw new VideoInputDroppedError()
    return fitShots(output, unit.shots)
  } finally {
    await service.releaseProxy(prepared.record.accountId, proxy.mediaObjectId)
  }
}

/** When each still on a piece's sheet was taken, as the request states it (older analyses took three, at 10/50/90%). */
const sheetCaption = (cut: StoredCut, zh: boolean, taken: readonly number[] | undefined = cut.frameTimes): string => {
  if (!taken?.length) return zh ? '图中从左到右是该镜头 10%、50%、90% 处的三帧' : 'its stills at 10%, 50% and 90% of the piece, left to right'
  const times = taken.map(time => timecode(time)).join(zh ? '、' : ', ')
  return taken.length === 1 ? (zh ? `一帧，${times}` : `one still, at ${times}`)
    : zh ? `${taken.length} 帧，按从左到右、从上到下依次为 ${times}` : `${taken.length} stills, left to right then top to bottom, at ${times}`
}

/** Path B: each piece's stills, the whole cut list, the transcribed words, and the last piece before the batch for continuity. */
const readStills = async (deps: ChainRuntimeDeps, input: RunInput, prepared: PreparedReference, shots: number[], system: string, request: string, locale: MinaLocale,
  transcript: readonly TranscriptLine[] | undefined, plan?: FramePlan, detail: ViewingDetail = DEFAULT_VIEWING_DETAIL): Promise<UnitOutput> => {
  const zh = locale === 'zh-Hans'
  const service = deps.referenceVideos!
  const accountId = prepared.record.accountId
  const cuts = prepared.cuts.filter(cut => shots.includes(cut.index))
  const before = prepared.cuts.find(cut => cut.index === cuts[0]!.index - 1)
  const how = detail === 'quality'
    ? zh ? '每个片段按时间取若干静帧，每一帧单独一张图、保持原片分辨率（时间见每张图前的说明）。' : 'Each piece comes as several stills in time order, each its own image at the source\'s resolution (the time is given before each image).'
    : zh ? '每个片段按时间取若干静帧，排在一张或几张图上（时间见图前的说明）。' : 'Each piece comes as stills in time order laid out on one or more images (the times are given before each image).'
  const header = [
    zh ? `## 任务：依据静帧逐镜拆解参考片 ${shotRangeLabel(shots)}` : `## Task: break down reference shots ${shotRangeLabel(shots)} from their stills`,
    zh ? `${how}只能看到这些静帧。标着「接上一镜，无剪辑点」的片段与上一片段是同一个连续镜头；标着「画面静止」的片段整段画面不动。`
      : `${how} Only these stills are seen. A piece marked "continues the piece before, no cut" is the same continuous shot as the one before; one marked "picture stands still" does not move at all.`,
    `${zh ? '全片剪辑表（供判断位置与节奏）' : 'The whole cut list (for position and pacing)'}:\n${shotTable(prepared.cuts, zh)}`,
    transcriptBlock(transcript, { start: cuts[0]!.start, end: cuts[cuts.length - 1]!.end }, zh),
    requestLine(request, zh),
  ].filter(Boolean).join('\n\n')
  const content: Exclude<UserModelMessage['content'], string> = [{ type: 'text', text: header }]
  const image = async (mediaObjectId: string) => ({ type: 'file' as const, data: await service.readImage(accountId, mediaObjectId), mediaType: 'image/jpeg' })
  if (before?.sheetMediaId) {
    content.push({ type: 'text', text: zh ? `[R${before.index}：上一批的最后一个镜头，仅用于衔接，不要返回它。]` : `[R${before.index}: the last shot before this batch, for continuity only; do not return it.]` })
    content.push(await image(before.sheetMediaId))
  }
  // Each piece is read at this run's density and detail, cut from the source now; when that fails the stored sheet stands in.
  const stillsOf = async (cut: StoredCut): Promise<Array<{ data: Uint8Array; times: readonly number[] | undefined }>> => {
    if (plan && service.analysisImages) {
      try {
        const made = await service.analysisImages(prepared, cut, plan, detail)
        if (made.length) return made
      } catch (error) {
        appLogger.warn({ error, referenceId: prepared.record.id, piece: cut.index }, 'Analysis stills could not be cut; the stored sheet is read instead.')
      }
    }
    return cut.sheetMediaId ? [{ data: await service.readImage(accountId, cut.sheetMediaId), times: cut.frameTimes }] : []
  }
  for (const cut of cuts) {
    const stills = await stillsOf(cut)
    const piece = `R${cut.index} · ${timecode(cut.start)}–${timecode(cut.end)} · ${(cut.end - cut.start).toFixed(1)}s${pieceMarks(cut, zh)}`
    if (!stills.length) { content.push({ type: 'text', text: `[${piece} · ${zh ? '静帧读取失败，这个片段看不到画面' : 'its stills could not be read; this piece has no picture'}]` }); continue }
    for (const [index, still] of stills.entries()) {
      const part = stills.length > 1 ? (zh ? ` · 第 ${index + 1}/${stills.length} 张` : ` · image ${index + 1} of ${stills.length}`) : ''
      content.push({ type: 'text', text: `[${piece}${part} · ${sheetCaption(cut, zh, still.times)}${zh ? ' · 紧随其后的图片只属于这个片段' : ' · the image right after belongs to this piece only'}]` })
      content.push({ type: 'file' as const, data: still.data, mediaType: 'image/jpeg' })
    }
  }
  const completion = await runProtocolCompletion(deps, { data: { chainKey, unit: shotRangeLabel(shots), method: 'frames', detail }, input, stepId: `reference.stills.${shots[0]}` }, {
    buildRepairPrompt: unitRepair(header), parse: parseUnitOutput as ProtocolParser<UnitOutput>, system, content,
  })
  return fitShots(requireValue(completion, 'The stills breakdown was not valid'), shots)
}

/** What became of the sound track: transcribed (wholly or in part), or why its words come from subtitles. */
export interface SoundTranscript {
  lines?: TranscriptLine[]
  state: 'transcribed' | 'partial' | 'no_sound' | 'no_model' | 'refused' | 'failed' | 'reused'
}

/**
 * The sound track transcribed by the account's speech model (docs/design/agent-plaza/19 §C5), in
 * windows cut at silences and read in parallel. Optional in every way: no sound, no model, a model
 * that does not take audio, or every window failing leaves `lines` undefined and the analysis reads
 * the words from subtitles. A retry of failed shots reuses the transcript already saved.
 */
const transcribeSound = async (deps: ChainRuntimeDeps, prepared: PreparedReference, resume: boolean, signal?: AbortSignal): Promise<SoundTranscript> => {
  if (!prepared.probe.hasAudio) return { state: 'no_sound' }
  const saved = prepared.record.breakdown?.transcript
  if (resume && saved?.length) return { lines: saved, state: 'reused' }
  const factory = await deps.audioModelFactory?.().catch(() => undefined)
  if (!factory?.transcribe) return { state: 'no_model' }
  if (factory.audioInputRefused?.()) return { state: 'refused' }
  const service = deps.referenceVideos!
  const windows = speechWindows(prepared.probe.durationSeconds, prepared.probe.silence ?? [])
  if (!windows.length) return { lines: [], state: 'transcribed' }
  let refused = false
  const results = await mapLimit(windows, SPEECH_CONCURRENCY, async window => {
    if (refused) return undefined
    try {
      const bytes = await service.audioClip(prepared, window)
      const heard = await factory.transcribe!({ bytes, mime: 'audio/mpeg', format: 'mp3', name: `reference-${Math.round(window.start)}.mp3` }, signal)
      // Timed pieces when the endpoint gives them, else the whole window as one line.
      return heard.segments.length
        ? heard.segments.map(segment => ({ start: Number((window.start + segment.start).toFixed(2)), end: Number((window.start + Math.min(segment.end, window.end - window.start)).toFixed(2)), text: segment.text }))
        : heard.text ? [{ start: window.start, end: window.end, text: heard.text }] : []
    } catch (error) {
      if (signal?.aborted) throw error
      if ((error as { refused?: boolean }).refused) refused = true
      return undefined
    }
  })
  const done = results.filter((lines): lines is TranscriptLine[] => lines !== undefined)
  if (!done.length) return { state: refused ? 'refused' : 'failed' }
  return { lines: done.flat(), state: done.length === windows.length ? 'transcribed' : 'partial' }
}

export interface ReadShot extends UnitShot { method: 'video' | 'frames' }

const shotLine = (cut: StoredCut, shot: ReadShot | undefined, zh: boolean): string => !shot
  ? `R${cut.index} ${timecode(cut.start)}–${timecode(cut.end)}${pieceMarks(cut, zh)} · ${zh ? '未解析' : 'not read'}`
  : [`R${cut.index} ${timecode(cut.start)}–${timecode(cut.end)} (${(cut.end - cut.start).toFixed(1)}s)${pieceMarks(cut, zh)}${shot.layer === 'graphic' ? (zh ? ' · 后期图形画面' : ' · graphic added in the edit') : ''}`, [shot.framing, shot.angle, shot.camera].filter(Boolean).join(', '),
    shot.cast.length ? `[${shot.cast.join(', ')}]` : '', shot.action, shot.content, shot.transition ? `${zh ? '转场' : 'transition'}: ${shot.transition}` : '',
    shot.position ? `${zh ? '机位与画框' : 'camera position'}: ${shot.position}` : '', shot.lens ? `${zh ? '焦段与景深' : 'lens'}: ${shot.lens}` : '', shot.light ? `${zh ? '光' : 'light'}: ${shot.light}` : '',
    shot.performance ? `${zh ? '表情与身体' : 'faces and bodies'}: ${shot.performance}` : '', shot.crowd ? `${zh ? '群像' : 'crowd'}: ${shot.crowd}` : '', shot.gaze ? `${zh ? '视线' : 'eyelines'}: ${shot.gaze}` : '',
    shot.onScreenText ? `${zh ? '画面文字' : 'on-screen words'}: ${shot.onScreenText}` : '', shot.speech ? `${zh ? '口播' : 'speech'}: ${shot.speech}` : '', shot.sound ? `${zh ? '声音' : 'sound'}: ${shot.sound}` : '']
    .filter(Boolean).join(' · ')

/** The optional observations of a shot, only those that were written. */
const observedDetail = (shot: UnitShot | undefined) => Object.fromEntries((['position', 'lens', 'performance', 'crowd', 'gaze', 'light'] as const)
  .flatMap(field => shot?.[field]?.trim() ? [[field, shot[field]!.trim()]] : [])) as Partial<Pick<UnitShot, 'position' | 'lens' | 'performance' | 'crowd' | 'gaze' | 'light'>>

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The whole-film layers: section summaries for a long film, then one synthesis; then assembled with the measured facts. */
const summarise = async (deps: ChainRuntimeDeps, input: RunInput, prepared: PreparedReference, succeeded: Array<[string, SegmentResult]>, system: string, request: string, locale: MinaLocale,
  transcript: SoundTranscript = { state: 'no_model' }): Promise<{ breakdown: ReferenceBreakdown; method: 'video' | 'frames' | 'mixed' }> => {
  const zh = locale === 'zh-Hans'
  const read = new Map<number, ReadShot>()
  for (const [, result] of succeeded) for (const shot of result.shots as UnitShot[]) read.set(shot.index, { ...shot, method: result.method })
  // One candidate per name and look: the synthesis merges the same subject into one, its looks into states.
  const castCandidates = new Map<string, { name: string; type: string; description: string; look: string; shots: Set<number> }>()
  for (const [, result] of succeeded) for (const cast of result.cast as UnitOutput['cast']) {
    // Segments saved by an older analysis have no look.
    const look = (cast.look ?? '').trim()
    const key = `${cast.name.trim().toLowerCase()}|${look}`
    const appears = (result.shots as UnitShot[]).filter(shot => (shot.cast ?? []).some(name => sameName(name, cast.name))).map(shot => shot.index)
    const known = castCandidates.get(key)
    if (!known) castCandidates.set(key, { name: cast.name, type: cast.type, description: cast.description ?? '', look, shots: new Set(appears) })
    else {
      if (cast.description.length > known.description.length) known.description = cast.description
      for (const index of appears) known.shots.add(index)
    }
  }
  const overlays = succeeded.flatMap(([, result]) => (result.overlays ?? []) as UnitOverlay[])
  const cuts = prepared.cuts
  const lines = cuts.map(cut => shotLine(cut, read.get(cut.index), zh))
  const sections = summarySections(cuts)
  let sectionSummaries: Array<SectionOutput & { shots: string }> = []
  if (sections.length > 1) {
    sectionSummaries = await mapLimit(sections, FRAME_CONCURRENCY, async section => {
      const range = shotRangeLabel(section.map(cut => cut.index))
      const header = [
        zh ? `## 任务：概括参考片的这一段（${range}，${timecode(section[0]!.start)}–${timecode(section[section.length - 1]!.end)}）` : `## Task: summarise this section of the reference (${range}, ${timecode(section[0]!.start)}–${timecode(section[section.length - 1]!.end)})`,
        lines.slice(section[0]!.index - 1, section[section.length - 1]!.index).join('\n'),
      ].join('\n\n')
      const completion = await runProtocolCompletion(deps, { data: { chainKey, section: range }, input, stepId: `reference.section.${section[0]!.index}` }, {
        buildRepairPrompt: unitRepair(header), parse: parseSectionOutput as ProtocolParser<SectionOutput>, system, content: [{ type: 'text', text: header }],
      })
      return { ...requireValue(completion, 'The section summary was not valid'), shots: range }
    })
  }
  const probe = prepared.probe
  const aspect = aspectOf(probe.width, probe.height)
  const shotText = lines.join('\n')
  const header = [
    zh ? '## 任务：写出参考片的整体层：结构与节奏、画面风格、出场清单、叙事、声音、空间与调度、原片的世界' : '## Task: write the whole-film layers of the reference: structure and pacing, look, cast, narrative, sound, space and staging, the world it shows',
    `${zh ? '测得的事实' : 'Measured facts'}: ${probe.durationSeconds.toFixed(1)}s, ${cuts.length} ${zh ? '个镜头' : 'shots'}, ${zh ? '平均' : 'average'} ${(probe.durationSeconds / Math.max(1, cuts.length)).toFixed(1)}s${aspect ? `, ${aspect}` : ''}${probe.fps ? `, ${probe.fps}fps` : ''}, ${probe.hasAudio ? (zh ? '有音轨' : 'has sound') : (zh ? '无音轨' : 'no sound track')}`,
    sectionSummaries.length ? `${zh ? '分段概括' : 'Section summaries'}:\n${sectionSummaries.map(section => `- ${section.label} (${section.shots}): ${section.purpose} ${section.pacing} ${section.beats.map(beat => `${beat.label}: ${beat.text}`).join(' / ')}`).join('\n')}` : '',
    shotText.length <= SHOT_LINES_IN_SYNTHESIS ? `${zh ? '逐镜' : 'Shots'}:\n${shotText}` : '',
    overlays.length ? `${zh ? '各段报告的画面包装（后期叠加或替换画面的图形、字卡、拼贴等；它们不是出场）' : 'Edit graphics the segments reported (titles, cards, collages laid over or in place of the picture; they are not cast)'}:\n${overlays.map(overlay => `- ${overlay.kind} (${shotRangeLabel(overlay.shots)}): ${overlay.description}${overlay.text ? ` 「${overlay.text}」` : ''}`).join('\n')}` : '',
    transcript.lines?.length ? `${zh ? '音轨转写' : 'Transcript of the sound'}:\n${transcript.lines.map(line => `${timecode(line.start)}–${timecode(line.end)} ${line.text}`).join('\n')}` : '',
    castCandidates.size ? `${zh
      ? '各段报告的出场（同一主体合并成一项，给出全片统一的 id 与名称，aliases 列出各段用过的名字；它的不同外观写成 states，每个状态列出所在镜头。是否同一主体按后面各候选首次出现的画面判断，不只看名字）'
      : 'Cast reported by the segments (merge the same subject into one entry with a film-wide id and name, aliases listing every name the segments used; its different looks become states, each with its shots. Judge whether two are one subject by the pictures of where each candidate first appears, given below, not by the names alone)'}:\n${[...castCandidates.values()].map(cast => `- ${cast.name} (${cast.type}): ${cast.description}${cast.look ? ` · ${zh ? '外观' : 'look'}: ${cast.look}` : ''}${cast.shots.size ? ` · ${shotRangeLabel([...cast.shots].sort((a, b) => a - b))}` : ''}`).join('\n')}` : '',
    zh ? '下面几张图是全片总览，每格是一个镜头的中间帧，按镜头顺序排列。' : 'The images below are the whole-film overview: one middle still per shot, in shot order.',
    requestLine(request, zh),
  ].filter(Boolean).join('\n\n')
  const service = deps.referenceVideos!
  const overview = await Promise.all(evenlySpaced(prepared.record.overviewSheetIds, 4).map(async id => ({ type: 'file' as const, data: await service.readImage(prepared.record.accountId, id), mediaType: 'image/jpeg' })))
  const firstLooks: Exclude<UserModelMessage['content'], string> = []
  for (const pick of firstAppearances([...castCandidates.values()], cuts)) {
    const data = await service.readImage(prepared.record.accountId, pick.sheetMediaId).catch(() => undefined)
    if (!data) continue
    firstLooks.push({ type: 'text', text: zh ? `[候选「${pick.name}」${pick.look ? `（外观：${pick.look}）` : ''}首次出现于 R${pick.shot}，紧随其后的图片是该镜头的静帧]` : `[Candidate "${pick.name}"${pick.look ? ` (look: ${pick.look})` : ''} first appears in R${pick.shot}; the image right after is that shot's stills]` })
    firstLooks.push({ type: 'file', data, mediaType: 'image/jpeg' })
  }
  const completion = await runProtocolCompletion(deps, { data: { chainKey, stage: 'synthesis' }, input, stepId: 'reference.synthesis' }, {
    buildRepairPrompt: unitRepair(header), parse: parseSynthesisOutput as ProtocolParser<SynthesisOutput>, system,
    content: [{ type: 'text', text: header }, ...overview, ...firstLooks],
  })
  const synthesis = requireValue(completion, 'The whole-film summary was not valid')
  return assembleBreakdown(prepared, read, synthesis, locale, { overlays, transcript })
}

/** Most pictures of first appearances sent to the synthesis, people first. */
export const MAX_FIRST_LOOKS = 12

/**
 * Where each cast candidate first appears, as the shot sheet to show beside its name, so the
 * synthesis can tell one subject in two looks from two subjects: one sheet per candidate, people
 * first, no sheet twice, at most {@link MAX_FIRST_LOOKS}.
 */
export const firstAppearances = (candidates: ReadonlyArray<{ name: string; type: string; look: string; shots: ReadonlySet<number> }>, cuts: ReadonlyArray<Pick<StoredCut, 'index' | 'sheetMediaId'>>) => {
  const order = (type: string) => type === 'character' ? 0 : type === 'prop' ? 1 : 2
  const picks: Array<{ name: string; look: string; shot: number; sheetMediaId: string }> = []
  const used = new Set<string>()
  for (const candidate of [...candidates].sort((a, b) => order(a.type) - order(b.type))) {
    if (picks.length >= MAX_FIRST_LOOKS) break
    const first = [...candidate.shots].sort((a, b) => a - b).map(index => cuts.find(cut => cut.index === index)).find(cut => cut?.sheetMediaId && !used.has(cut.sheetMediaId))
    if (!first?.sheetMediaId) continue
    used.add(first.sheetMediaId)
    picks.push({ name: candidate.name, look: candidate.look, shot: first.index, sheetMediaId: first.sheetMediaId })
  }
  return picks
}

/** Overlays the segments reported, merged where the same graphic runs on across pieces, numbered G1…; times come from the measured pieces. */
const assembleOverlays = (cuts: readonly StoredCut[], reported: readonly UnitOverlay[]): ReferenceBreakdown['overlays'] => {
  const merged: Array<UnitOverlay & { shots: number[] }> = []
  for (const overlay of [...reported].sort((a, b) => Math.min(...a.shots, Infinity) - Math.min(...b.shots, Infinity))) {
    const same = merged.find(item => item.kind === overlay.kind && item.text === overlay.text && (item.description === overlay.description || Boolean(item.text))
      && overlay.shots.some(shot => item.shots.some(other => Math.abs(other - shot) <= 1)))
    if (same) { same.shots = [...new Set([...same.shots, ...overlay.shots])].sort((a, b) => a - b); if (overlay.description.length > same.description.length) same.description = overlay.description }
    else merged.push({ ...overlay, shots: [...new Set(overlay.shots)].sort((a, b) => a - b) })
  }
  return merged.filter(item => item.shots.length).map((item, index) => {
    const covered = cuts.filter(cut => item.shots.includes(cut.index))
    return { id: `G${index + 1}`, kind: item.kind, start: covered[0]?.start ?? 0, end: covered[covered.length - 1]?.end ?? 0, description: item.description, text: item.text, shots: item.shots }
  })
}

/**
 * The spaces the synthesis described, numbered here (P1…, setups P1A…) rather than by the model, with
 * shot lists kept to the measured shots. A space lists its setups' shots too.
 */
export const assembleStaging = (spaces: SynthesisOutput['staging'], known: readonly number[]): ReferenceBreakdown['staging'] => {
  const real = new Set(known)
  const only = (shots: readonly number[]) => [...new Set(shots.filter(index => real.has(index)))].sort((a, b) => a - b)
  return spaces.map((space, index) => {
    const id = `P${index + 1}`
    const setups = space.setups.map((setup, order) => ({
      id: `${id}${order < 26 ? String.fromCharCode(65 + order) : order + 1}`, label: setup.label, shots: only(setup.shots),
      camera: setup.camera, sees: setup.sees, screen: setup.screen,
    }))
    return {
      id, label: space.label, shots: only([...space.shots, ...setups.flatMap(setup => setup.shots)]),
      layout: space.layout, axis: space.axis, crowd: space.crowd, movement: space.movement, setups,
    }
  })
}

/** The breakdown from the measured cuts, the shot readings and the synthesis; names are resolved to cast ids here, not by the model. */
export const assembleBreakdown = (prepared: Pick<PreparedReference, 'cuts' | 'probe'>, read: Map<number, ReadShot>, synthesis: SynthesisOutput, locale: MinaLocale,
  extra: { overlays?: readonly UnitOverlay[]; transcript?: SoundTranscript } = {}): { breakdown: ReferenceBreakdown; method: 'video' | 'frames' | 'mixed' } => {
  const zh = locale === 'zh-Hans'
  const cuts = prepared.cuts
  const castIdOf = (name: string) => synthesis.cast.find(cast => sameName(cast.name, name) || cast.aliases.some(alias => sameName(alias, name)))?.id
  // A subject's looks are numbered S1… in its own list; a shot has the look whose shots name it.
  const statesOf = new Map(synthesis.cast.map(cast => [cast.id, cast.states.map((state, index) => ({ id: `S${index + 1}`, ...state }))]))
  const staging = assembleStaging(synthesis.staging ?? [], cuts.map(cut => cut.index))
  // A shot names the first setup whose shots list it.
  const setupOf = new Map<number, string>()
  for (const space of staging) for (const setup of space.setups) for (const index of setup.shots) if (!setupOf.has(index)) setupOf.set(index, setup.id)
  const shots: ReferenceShot[] = cuts.map(cut => {
    const shot = read.get(cut.index)
    const castIds = [...new Set((shot?.cast ?? []).map(castIdOf).filter((id): id is string => Boolean(id)))]
    const castStates = castIds.flatMap(castId => {
      const looks = statesOf.get(castId) ?? []
      const state = looks.length > 1 ? looks.find(look => look.shots.includes(cut.index)) : undefined
      return state ? [{ castId, stateId: state.id }] : []
    })
    return {
      index: cut.index, start: cut.start, end: cut.end, framing: shot?.framing ?? '', angle: shot?.angle ?? '', camera: shot?.camera ?? '', action: shot?.action ?? '',
      content: shot?.content ?? '', ...observedDetail(shot), castIds, ...(castStates.length ? { castStates } : {}), transition: shot?.transition ?? '',
      onScreenText: shot?.onScreenText ?? '', speech: shot?.speech ?? '', sound: shot?.sound ?? '', method: shot?.method ?? 'none',
      ...(cut.sheetMediaId ? { sheetMediaId: cut.sheetMediaId } : {}),
      ...(cut.continuous ? { continuous: true } : {}), ...(cut.hold ? { hold: true } : {}),
      ...(shot?.speech && shot.speechSource ? { speechSource: shot.speechSource } : {}),
      ...(shot?.layer === 'graphic' ? { layer: 'graphic' as const } : {}),
      ...(setupOf.has(cut.index) ? { setup: setupOf.get(cut.index)! } : {}),
    }
  })
  const timeOf = (index: number, edge: 'start' | 'end') => cuts.find(cut => cut.index === index)?.[edge] ?? (edge === 'start' ? 0 : prepared.probe.durationSeconds)
  const methods = new Set(shots.filter(shot => shot.method !== 'none').map(shot => shot.method))
  const method = methods.size > 1 ? 'mixed' : methods.has('video') ? 'video' : 'frames'
  const unread = shots.filter(shot => shot.method === 'none').map(shot => shot.index)
  const limitations = [...synthesis.limitations]
  const transcript = extra.transcript
  const heard = Boolean(transcript?.lines)
  if (methods.has('frames')) limitations.push(zh ? `${method === 'mixed' ? '部分' : '全部'}镜头由按时间取的静帧读取：运镜为推断${heard ? '' : '，声音只来自画面文字'}。` : `${method === 'mixed' ? 'Some' : 'All'} shots were read from stills taken through each piece: camera movement is inferred${heard ? '' : ', and sound comes only from on-screen text'}.`)
  if (!prepared.probe.hasAudio) limitations.push(zh ? '参考片没有音轨。' : 'The reference has no sound track.')
  else if (!heard) limitations.push(zh ? '未识别音频：台词仅来自画面字幕。' : 'The sound was not transcribed: words come only from on-screen subtitles.')
  else if (transcript?.state === 'partial') limitations.push(zh ? '音轨只有部分识别成功：其余段落的台词来自画面字幕。' : 'Only part of the sound was transcribed: elsewhere words come from on-screen subtitles.')
  if (unread.length) limitations.push(zh ? `${unread.length} 个镜头未能解析（${unread.map(index => `R${index}`).join('、')}），可只重新解析失败部分。` : `${unread.length} shots could not be read (${unread.map(index => `R${index}`).join(', ')}); the failed part can be read again alone.`)
  const breakdown = ReferenceBreakdownSchema.parse({
    overview: {
      durationSeconds: prepared.probe.durationSeconds, ...(aspectOf(prepared.probe.width, prepared.probe.height) ? { aspect: aspectOf(prepared.probe.width, prepared.probe.height) } : {}),
      shotCount: cuts.length, averageShotSeconds: Number((prepared.probe.durationSeconds / Math.max(1, cuts.length)).toFixed(2)),
      pacing: synthesis.overview.pacing, tone: synthesis.overview.tone, medium: synthesis.overview.medium,
      structure: synthesis.overview.structure.map(section => ({ label: section.label, start: timeOf(Math.min(section.firstShot, section.lastShot), 'start'), end: timeOf(Math.max(section.firstShot, section.lastShot), 'end'), purpose: section.purpose })),
    },
    style: synthesis.style,
    shots,
    cast: synthesis.cast.map(cast => {
      const appears = shots.filter(shot => shot.castIds.includes(cast.id)).map(shot => shot.index)
      // A look keeps only the shots the subject is in; the state ids match those on the shots.
      const states = (statesOf.get(cast.id) ?? []).map(state => ({ id: state.id, label: state.label, description: state.description, shots: state.shots.filter(index => appears.includes(index)) }))
      return { id: cast.id, type: cast.type, name: cast.name, description: cast.description, shots: appears, states }
    }),
    overlays: assembleOverlays(cuts, extra.overlays ?? []),
    staging,
    world: synthesis.world ?? { people: '', era: '', region: '' },
    narrative: synthesis.narrative,
    audio: synthesis.audio,
    transcript: transcript?.lines ?? [],
    limitations,
  })
  return { breakdown, method }
}
