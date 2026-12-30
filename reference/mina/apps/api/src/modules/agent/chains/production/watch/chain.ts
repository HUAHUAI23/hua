import { createHash } from 'node:crypto'
import type { UserModelMessage } from 'ai'
import { MediaObservationSchema, WatchChainResultSchema, type MediaViewingFailure, type WatchObservation } from '@mina/contracts/modules/production/edit-protocol'
import { NO_VIDEO_MARKER, videoInputDropped, videoPart } from '../../../../../lib/ai/video-parts'
import { ScratchSpaceError } from '../../../../../lib/process/scratch'
import type { ViewingModel } from '../../../../media-viewing/media-viewing.service'
import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import type { ChainModule, ChainRuntimeDeps } from '../../../core/chain-module'
import { streamChainText } from '../../../core/runtime/llm-stream'
import { promptPackModules } from '../../prompt-pack'
import { isNetworkFailure, parseObservation, watchFailure } from './result'

const protocol = `Describe only directly observed picture, actions, expressions, camera movement, visible words and physical defects. Use absolute source timestamps in seconds. Every field is plain text. Do not judge a storyboard or invent unseen content. Identify usable spans. Return one JSON object: picture[{from,to,place,people,action,expression,camera,words?,body?,gaze?,lens?,light?}] (body: where body, head and eyes point and how people move their weight, gait and pace; gaze: where each eyeline falls against the lens; lens: perspective, compression, where focus lies and how far the background is blurred; light: where the key comes from, lit and shadow sides of faces, people against the background; leave out what is not seen), defects[{kind,from,to,note}], usable[{from,to,note}], sound:{speech:[],pauses:[],recognized:false}, summary. If no video reached you return ${NO_VIDEO_MARKER}. Sound is measured separately; never guess speech.`
export async function viewingModel(deps: ChainRuntimeDeps, input: GenerateAssistantMessageInput): Promise<ViewingModel> {
  const preferred = await deps.videoModelFactory?.().catch(() => undefined)
  const factory = preferred ?? deps.modelFactory
  const facts = await deps.languageModelFacts?.(factory.modelId?.() ?? '').catch(() => undefined)
  const audio = await deps.audioModelFactory?.().catch(() => undefined)
  const listener = audio?.audioInputConfirmed?.() ? audio : deps.modelFactory.audioInputConfirmed?.() ? deps.modelFactory : undefined
  const model: ViewingModel = {
    ...(listener ? { listen: async (bytes: Uint8Array, startMs: number, signal: AbortSignal) => {
      let tokens = 0
      const listening = input.control ? { ...input, control: { ...input.control, signal } } : input
      const summary = await streamChainText({ ...deps, modelFactory: listener }, listening, {
        system: 'Report audible changes in energy, instrumental texture, speech presence, transitions and useful cut points at source timestamps. Do not transcribe lyrics or infer unheard material. If audio was not received respond NO_AUDIO.',
        messages: [{ role: 'user', content: [
          { type: 'text', text: 'Audio starts at ' + startMs + ' ms.' },
          { type: 'file', data: bytes, mediaType: 'audio/mpeg', filename: 'clip.mp3' },
        ] }],
        purpose: 'generate', stepId: 'watch.audio.' + startMs, maxAttempts: 1,
        onUsage: usage => { tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) },
      })
      signal.throwIfAborted()
      if (!summary.trim() || summary.includes('NO_AUDIO')) throw new Error('Audio unavailable')
      return { summary: summary.slice(0, 8000), tokens }
    } } : {}),
    key: `${factory.modelId?.() ?? factory.providerName()}:${createHash('sha256').update(factory.configurationHash?.() ?? '').digest('hex').slice(0, 16)}`,
    vision: facts?.vision !== false, video: Boolean(facts?.video || factory.videoInputConfirmed?.()) && !factory.videoInputRefused?.(),
    rejectVideo: () => { factory.rejectVideoInput?.(); model.video = false },
    ...(audio?.transcribe && !audio.audioInputRefused?.() ? { transcribe: async (bytes: Uint8Array, signal?: AbortSignal) => {
      const result = await audio.transcribe!({ bytes, mime: 'audio/mpeg', format: 'mp3', name: 'sound.mp3' }, signal)
      return result.segments ?? []
    } } : {}),
    observe: async request => {
      let tokens = 0, inputTokens: number | undefined
      const caption = `Source range ${request.from}–${request.to} seconds; ${request.method === 'video' ? 'video time 0 corresponds to source ' + request.from : 'all frame times are absolute source times'}.`
      const content: Exclude<UserModelMessage['content'], string> = [{ type: 'text', text: caption }]
      if (request.video) content.push(videoPart(typeof request.video === 'string' ? request.video : `data:video/mp4;base64,${Buffer.from(request.video).toString('base64')}`, 'material'))
      for (const sheet of request.frames ?? []) { content.push({ type: 'text', text: `Frames left to right, top to bottom: ${sheet.times.join(', ')} seconds.` }); content.push({ type: 'file', data: sheet.bytes, mediaType: request.mime ?? 'image/jpeg' }) }
      if (content.length < 2) throw new Error('No visual input was supplied.')
      const raw = await streamChainText({ ...deps, modelFactory: factory }, { ...input, control: { deadlineAt: Math.min(input.control?.deadlineAt ?? Infinity, Date.now() + 15 * 60_000), signal: request.signal, assertActive: async () => { request.signal.throwIfAborted(); await input.control?.assertActive() } } }, { messages: [{ role: 'user', content }], system: protocol, purpose: 'generate', stepId: `watch.${request.method}.${request.from}.${request.to}`, maxAttempts: 1,
        ...(request.method === 'frames' ? { outputSchema: MediaObservationSchema } : {}),
        onUsage: usage => { inputTokens = usage.inputTokens; tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) } })
      if (request.method === 'video' && (raw.includes(NO_VIDEO_MARKER) || videoInputDropped({ inputTokens, textTokens: Math.ceil((protocol.length + caption.length) / 4), videoSeconds: request.to - request.from }))) throw new Error('The model did not receive the video (NO_VIDEO_RECEIVED).')
      return { result: parseObservation(raw), tokens }
    },
  }
  return model
}
/** How many materials one viewing watches at the same time. */
export const WATCH_CONCURRENCY = 3

/** Runs work over items with at most `limit` at once; results keep the items' order. */
export async function inOrder<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const lane = async () => { while (next < items.length) { const index = next++; results[index] = await work(items[index]!) } }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane))
  return results
}

export const productionWatchChain: ChainModule = {
  definition: { key: 'production.watch', family: 'production', resultKind: 'text', titleMessageKey: 'agent_chain_production_watch_title', descriptionMessageKey: 'agent_chain_production_watch_description', contextNeeds: { attachments: false, generationProfile: false, history: false, storyAssets: false, styleProfile: false } },
  prompts: { defaultModules: promptPackModules('production.watch'), outputProtocol: () => protocol, systemProtocol: () => protocol },
  createExecutor: deps => async input => {
    const intent = input.run?.runIntent
    if (intent?.mode !== 'watch_media' || !deps.mediaViewing) throw new Error('Watching needs material and the media-viewing service.')
    const model = await viewingModel(deps, input)
    const lackedSpace = new Set<number>()
    const watchOne = async (item: (typeof intent.items)[number], index = -1, retriedAfter?: string): Promise<WatchObservation> => {
      input.control?.signal?.throwIfAborted()
      const retried = retriedAfter ? { retriedAfter } : {}
      try {
        const watched = await deps.mediaViewing!.watch(input.accountId, item.mediaObjectId, item.range, model, input.control?.signal, intent.detail)
        let comparison: string | undefined, comparisonFailure: MediaViewingFailure | undefined
        if (item.comparison) {
          try {
            comparison = await streamChainText(deps, input, { messages: [{ role: 'user', content: JSON.stringify({ observation: watched.result, compareAgainst: item.comparison, ...(input.run?.callerContext?.personWords ? { personSaid: input.run.callerContext.personWords } : {}) }) }], system: 'Compare only the supplied observed facts with the person’s description and exact words (personSaid holds everything the person said in the session, in order). Identify matches, mismatches and unknowns. No additional imagined visual details.', purpose: 'generate', stepId: `watch.asset.${item.id}` })
          } catch (error) {
            input.control?.signal?.throwIfAborted()
            comparisonFailure = watchFailure(error, 'compare')
          }
        }
        return { id: item.id, ...watched, ...(comparison ? { comparison } : {}), ...(comparisonFailure ? { comparisonFailure } : {}), ...retried }
      } catch (error) {
        input.control?.signal?.throwIfAborted()
        if (error instanceof ScratchSpaceError && index >= 0) lackedSpace.add(index)
        const failure = watchFailure(error)
        // Watching only reads: when the connection to the model failed, the material is watched once more (40 §4.6).
        if (!retriedAfter && isNetworkFailure(failure)) return watchOne(item, index, `${failure.code}: ${failure.message}`)
        return { id: item.id, mediaObjectId: item.mediaObjectId, error: failure.message, failure, ...retried }
      }
    }
    // Materials are watched side by side, a few at a time; each keeps its own result, in the order asked.
    const results = await inOrder(intent.items.map((item, index) => ({ item, index })), WATCH_CONCURRENCY, ({ item, index }) => watchOne(item, index))
    // One that found no room beside the others is watched again on its own, once they are done.
    for (const index of [...lackedSpace].sort((a, b) => a - b)) results[index] = await watchOne(intent.items[index]!)
    return { parts: [{ type: 'text', text: JSON.stringify(WatchChainResultSchema.parse({ observations: results })) }], status: 'sent' }
  },
}
