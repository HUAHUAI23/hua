import { withProviderBackoff } from '../../reference/analyze/chain'
import type { UserModelMessage } from 'ai'
import { inOrder, viewingModel, WATCH_CONCURRENCY } from '../watch/chain'
import { isNetworkFailure, watchFailure } from '../watch/result'

import type { ChainModule } from '../../../core/chain-module'
import { buildChainContext, renderContextDocuments } from '../../../core/context/chain-context'
import { DEFAULT_VIEWING_DETAIL } from '@mina/contracts/modules/media/viewing-detail'
import { referenceShotLines } from '@mina/contracts/modules/reference-video'
import { normalizeStoryboardText, parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import { seamReviewText } from '@mina/contracts/modules/series/shot-continuity-facts'
import { editingFactsText } from '@mina/contracts/modules/production/editing-facts'
import { referenceBriefFor } from '../../../core/context/reference-brief'
import { assembleSystemForChain } from '../../../core/prompting/assemble-prompt'
import { clampAssistantText, streamChainText } from '../../../core/runtime/llm-stream'
import { callerContextText } from '../../../core/context/caller-context'
import { latestUserText, runLocale } from '../../../core/runtime/messages'
import { productionReviewPrompts as prompts } from './prompt'

const chainKey = 'production.review' as const

const definition: ChainModule['definition'] = {
  contextNeeds: {
    attachments: false,
    documents: { storyboard: true },
    generationProfile: false,
    history: false,
    storyAssets: false,
    styleProfile: false,
    reference: true,
  },
  // Runs only inside an agent session, never from a canvas conversation.
  accepts: [],
  descriptionMessageKey: 'agent_chain_production_review_description',
  family: 'production',
  key: chainKey,
  resultKind: 'text',
  titleMessageKey: 'agent_chain_production_review_title',
}

const seconds = (value: number): string => `${Number(value.toFixed(1))}s`

/** This shot's own block of the storyboard: from its `#shot … [id]` line to the next shot. */
export const storyboardBlock = (storyboard: string | undefined, shotId: string): string | undefined => {
  if (!storyboard) return undefined
  const start = storyboard.split('\n').findIndex(line => line.startsWith('#shot') && line.includes(`[${shotId}]`))
  if (start < 0) return undefined
  const lines = storyboard.split('\n')
  const end = lines.findIndex((line, index) => index > start && line.startsWith('#shot'))
  return lines.slice(start, end < 0 ? undefined : end).join('\n').trim()
}

/** The reference shots a storyboard block names on its "Reference shots: Ra–Rb" line. */
export const followedReferenceShots = (block: string): number[] => {
  const match = /(?:Reference shots|参考镜头)\s*[:：]\s*R(\d+)(?:\s*[–-]\s*R(\d+))?/.exec(block)
  if (!match) return []
  const from = Number(match[1]), to = Number(match[2] ?? match[1])
  return to >= from && to - from < 40 ? Array.from({ length: to - from + 1 }, (_, offset) => from + offset) : []
}

/**
 * Looks at rendered shots (docs/design/agent-plaza/23 §四): each shot's video is read as one sheet
 * of stills, shown beside the storyboard and the reference it follows, and the model says what each
 * shot actually shows against them. It describes; whether anything is redone is the agent's call.
 */
export const productionReviewChain: ChainModule = {
  definition,
  prompts,
  createExecutor: (deps) => async (input, onDelta) => {
    const intent = input.run?.runIntent
    if (intent?.mode !== 'review_shots') throw new Error('A shot review names the rendered shots to look at.')
    // The observation timeline comes from the shared media-viewing engine; the pictures of both sides
    // are cut by the reference-video service. Either alone still makes a review.
    const viewing = deps.mediaViewing
    const referenceVideos = deps.referenceVideos
    if (!viewing && !referenceVideos) throw new Error('Rendered shots cannot be read on this server.')
    const locale = runLocale(input)
    const zh = locale === 'zh-Hans'
    const [system, context] = await Promise.all([assembleSystemForChain(deps, input, chainKey, prompts), buildChainContext(deps, input, definition.contextNeeds)])
    const request = latestUserText(input.history).trim()
    const content: Exclude<UserModelMessage['content'], string> = [{ type: 'text', text: [
      callerContextText(input),
      renderContextDocuments(context.documents, locale),
      context.reference ? referenceBriefFor(context.reference, locale) : '',
      request ? `${zh ? '## 请求' : '## Request'}\n${request}` : '',
    ].filter(Boolean).join('\n\n') }]
    const model = await viewingModel(deps, input)
    const shotsOfReference = context.reference?.breakdown?.shots ?? []
    // Shot continuity (docs/design/agent-plaza/36): a shot that continues another is judged at its seam too.
    const workflowId = input.thread?.workflowId
    const continuityOn = workflowId && deps.generationProfileService?.shotContinuity
      ? await deps.generationProfileService.shotContinuity(input.accountId, workflowId).catch(() => true) : true
    const storyboardShots = continuityOn && context.documents.storyboard?.content
      ? parseStoryboardProtocol(normalizeStoryboardText(context.documents.storyboard.content)).value : []
    const continuedFrom = (shotId: string) => {
      const continues = storyboardShots.find(entry => entry.shotId === shotId)?.continues
      return continues ? storyboardShots.find(entry => entry.shotId === continues.shotId) : undefined
    }
    if (intent.shots.some(shot => continuedFrom(shot.id))) content.push({ type: 'text', text: seamReviewText(locale) })
    const detail = intent.detail ?? DEFAULT_VIEWING_DETAIL
    const castName = (id: string) => context.reference?.breakdown?.cast.find(cast => cast.id === id)?.name ?? id
    const pictures = (images: Array<{ data: Uint8Array; times: number[] }>, label: string) => images.flatMap((image, index) => [
      { type: 'text' as const, text: zh
        ? `[${label}${images.length > 1 ? ` · 第 ${index + 1}/${images.length} 张` : ''} · 下一张图是 ${image.times.map(seconds).join('、')} 的画面]`
        : `[${label}${images.length > 1 ? ` · image ${index + 1} of ${images.length}` : ''} · the next image holds its picture at ${image.times.map(seconds).join(', ')}]` },
      { type: 'file' as const, data: image.data, mediaType: 'image/jpeg' },
    ])
    // A shot is set beside what it was meant to show, picture beside picture (docs/design/agent-plaza/30 §A5):
    // its storyboard block and the reference shots it follows, whole; the reference shots' stills; the
    // rendered shot's stills; and the observation timeline. A side that cannot be read is said so.
    // Shots are read side by side, a few at a time, and set down in the order asked (40 §2.5).
    type Part = Exclude<UserModelMessage['content'], string>[number]
    const shotParts = async (shot: (typeof intent.shots)[number]): Promise<Part[]> => {
      const parts: Part[] = []
      const block = storyboardBlock(context.documents.storyboard?.content, shot.id)
      const followed = block ? shotsOfReference.filter(entry => followedReferenceShots(block).includes(entry.index)) : []
      const previous = continuedFrom(shot.id)
      if (previous) {
        const looked = intent.shots.find(entry => entry.id === previous.shotId)
        parts.push({ type: 'text', text: zh
          ? `[${shot.label} 接续第 ${previous.index} 镜（${previous.shotId}），渲染时那一镜视频的最后一帧是它的图1（@prev）。${looked ? `那一镜的画面在本次查看里（${looked.label}）。` : '那一镜不在本次查看里，没有它的画面。'}]`
          : `[${shot.label} continues shot ${previous.index} (${previous.shotId}); when it rendered, the last frame of that shot's video was its image 1 (@prev). ${looked ? `That shot's picture is in this look (${looked.label}).` : 'That shot is not in this look; its picture is not here.'}]` })
        if (shot.compiledPrompt) parts.push({ type: 'text', text: `${zh ? `### ${shot.label} 编译后的视频提示词（正文对 @prev 的写法决定接缝是同一画面延续还是一次剪辑）` : `### ${shot.label}'s compiled video prompt (how its body names @prev decides whether the seam continues one picture or is a cut)`}\n${shot.compiledPrompt}` })
      }
      if (block || followed.length) parts.push({ type: 'text', text: [
        block ? `${zh ? `### ${shot.label} 的分镜` : `### ${shot.label} in the storyboard`}\n${block}` : '',
        followed.length ? `${zh ? '它复刻的参考镜头' : 'The reference shots it follows'}:\n${followed.map(entry => referenceShotLines(entry, zh, castName)).join('\n')}` : '',
      ].filter(Boolean).join('\n\n') })
      if (followed.length && context.reference && referenceVideos?.shotImages) {
        const referenceImages = await referenceVideos.shotImages(input.accountId, context.reference.id, followed.map(entry => entry.index), detail, input.control?.signal).catch(() => [])
        for (const entry of followed) {
          const found = referenceImages.find(item => item.shot === entry.index)
          if (found) parts.push(...pictures(found.images, zh ? `参考镜头 R${entry.index}` : `Reference shot R${entry.index}`))
          else parts.push({ type: 'text', text: zh ? `[参考镜头 R${entry.index} · 画面读取失败，这一镜的参考只对照文字]` : `[Reference shot R${entry.index} · its picture could not be read; compare it by text only]` })
        }
      }
      if (referenceVideos?.videoImages) {
        const rendered = await referenceVideos.videoImages(input.accountId, shot.mediaObjectId, detail, input.control?.signal).catch(() => undefined)
        if (rendered?.images.length) parts.push(...pictures(rendered.images, zh ? `生成镜头 ${shot.label} · ${seconds(rendered.seconds)}` : `Rendered ${shot.label} · ${seconds(rendered.seconds)}`))
        else parts.push({ type: 'text', text: zh ? `[生成镜头 ${shot.label} · 画面读取失败]` : `[Rendered ${shot.label} · its picture could not be read]` })
      }
      if (viewing) {
        // An observation whose connection failed is tried once more before the shot is reported unread;
        // one that went silent past its limit is not, as watch does (40 §4.6).
        const watchOnce = () => viewing.watch(input.accountId, shot.mediaObjectId, undefined, model, input.control?.signal, detail)
        const observation = await watchOnce().catch(error => { input.control?.signal?.throwIfAborted(); if (!isNetworkFailure(watchFailure(error))) throw error; return watchOnce() })
          .catch(error => { input.control?.signal?.throwIfAborted(); const failure = watchFailure(error); return { error: `${failure.code}: ${failure.message}${failure.cause ? ` — ${failure.cause}` : ''}` } })
        parts.push({ type: 'text', text: JSON.stringify({ shot: shot.label, observation }) })
      }
      // The shot's other takes, as their saved viewings found them (40 §2.1): whether editing can repair
      // an issue is judged from footage that exists. Nothing is watched for them here.
      if (shot.otherTakes?.length) parts.push({ type: 'text', text: [
        zh ? `### ${shot.label} 的其他版本（来自已保存的观看结果；没看过的版本只写"未看过"）` : `### ${shot.label}'s other takes (from their saved viewings; a take never watched says so)`,
        ...shot.otherTakes.map(take => take.observed
          ? `${take.label} · ${take.mediaObjectId}: ${JSON.stringify(take.observed)}`
          : `${take.label} · ${take.mediaObjectId}: ${zh ? '未看过' : 'not watched'}`),
      ].join('\n') })
      return parts
    }
    for (const parts of await inOrder(intent.shots, WATCH_CONCURRENCY, shotParts)) content.push(...parts)
    // Editing facts where editing can take ranges of takes; in simple mode the final cut joins each shot's current take whole (40 §2.2).
    const editor = intent.editing !== 'simple'
    content.push({ type: 'text', text: editor ? editingFactsText(locale) : zh
      ? '## 剪辑模式：简单\n成片按分镜顺序整段拼接每个镜头的当前版本；没有剪辑表，不取片段，也不换用其他版本。'
      : '## Editing mode: simple\nThe final cut joins each shot\'s current take whole, in storyboard order; there is no edit, no ranges are taken and no other take is used.' })
    // A relay that is briefly away is waited for: the pictures and observations are already in hand,
    // and losing the whole comparison to one refusal costs the round.
    const text = await withProviderBackoff(() => streamChainText(deps, input, {
      data: { chainKey, shots: intent.shots.length },
      messages: [{ role: 'user', content }],
      onText: (delta, streamed) => onDelta({ delta, text: streamed }),
      purpose: 'generate',
      stepId: 'review.generate',
      system: system + '\nThe pictures of both sides are attached where they could be cut: the reference shots\' stills and the rendered shot\'s stills, with their times; compare picture with picture, and use the observation timeline for timing and sound. A side whose picture could not be read is compared by text only, and the report says so. ' + (editor
        ? 'In an observation, range is milliseconds; every other time (picture, defects, usable, cuts, sound) is seconds of that take\'s own time, and so are the times of other takes. For each issue state its timestamp and one of three conclusions: editing can resolve it (say with which take and which range, or which editing change, by the editing facts given), regeneration is needed, or unknown (the takes that might hold it were never watched; name them). Never claim to have seen a failed observation.'
        : 'In an observation, range is milliseconds; every other time (picture, defects, usable, cuts, sound) is seconds of that take\'s own time. For each issue state its timestamp and whether regeneration is needed. Never claim to have seen a failed observation.'),
    }), input.control?.signal)
    return { parts: [{ type: 'text' as const, text: clampAssistantText(text) }], status: 'sent' as const }
  },
}
