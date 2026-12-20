/** 逐镜对照已冻结的计划或看片记录，仅发布完整的只读报告。 */
import { z } from 'zod'
import { ChainError, type ChainDiagnostic } from '../../errors.ts'
import { jsonOutputParser, type ChainOutputParseResult } from '../../json-output.ts'
import type { ChainExecutor, ChainModule } from '../../registry.ts'
import { runChainOutput, toChainFailureCompletion } from '../../repair.ts'
import type { ShotReview } from '../../results.ts'
import { workUnits } from '../../work-units.ts'
import { reviewSources, type ReviewMaterial } from './evidence.ts'
import { reviewProtocols } from './prompt.ts'

const items = z.array(z.string().trim().min(1))
const parse = jsonOutputParser(z.strictObject({
  shotId: z.string(), evidence: z.string(), deviations: items, suggestions: items, unknowns: items,
}))

function parseReview(raw: string, material: ReviewMaterial): ChainOutputParseResult<ShotReview> {
  const parsed = parse(raw)
  if (!parsed.ok) return parsed
  const { shotId } = material
  const result = parsed.value
  if (result.shotId !== shotId) {
    return { ok: false, kind: 'semantic', issues: [{
      code: 'REVIEW_SHOT_MISMATCH', path: 'shotId', shotId, message: '审阅镜号与当前分镜不符。',
      repairMessage: 'Copy the current shotId exactly.',
    }] }
  }
  const unknownOnly = !result.evidence && !result.deviations.length && !result.suggestions.length && result.unknowns.length
  if (!unknownOnly && !reviewSources(material).includes(result.evidence)) {
    return { ok: false, kind: 'semantic', issues: [{
      code: 'REVIEW_EVIDENCE_MISMATCH', path: 'evidence', shotId, message: '请引用本镜的计划或看片原文，依据不足时只列无法判断项。',
      repairMessage: 'Copy one entire plan or observation entry verbatim. Without evidence give only unknowns.',
    }] }
  }
  return { ok: true, value: { ...result, shotId } }
}

/** 按请求顺序审阅。缺少分镜或可归属证据时直接记录无法判断项，不派发模型调用。 */
export const executeReviewChain: ChainExecutor = async (input, execution) => {
  if (input.chain !== 'review') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  workUnits(input)
  const { model, signal } = execution
  if (!model) throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')
  const { locale } = input
  const shots: ShotReview[] = []
  const diagnostics: ChainDiagnostic[] = []
  for (const [unit, shotId] of input.intent.shotIds.entries()) {
    signal.throwIfAborted()
    const material = model.context(unit).review
    if (material?.shotId !== shotId) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    const { subject } = material
    const gaps = subject.chain === 'watch' ? [...subject.unknowns] : []
    if (material.unverifiedContinuation) {
      gaps.push(locale === 'zh-Hans'
        ? '当前分镜片段无法核对本镜与前驱镜头的接续。'
        : 'The available storyboard excerpt cannot verify continuity with the previous shot.')
    }
    if (!reviewSources(material).length) {
      const reason = material.storyboard
        ? locale === 'zh-Hans' ? '没有可归属到本镜的计划或看片证据。' : 'No plan or observation can be attributed to this shot.'
        : locale === 'zh-Hans' ? '无法定位本镜的分镜正文。' : 'The storyboard block for this shot is unavailable.'
      shots.push({ shotId, evidence: '', deviations: [], suggestions: [], unknowns: [reason, ...gaps] })
    } else {
      const result = await runChainOutput({ unit, model, signal, locale, parse: raw => parseReview(raw, material) })
      diagnostics.push(...result.diagnostics.map(item => ({ ...item, shotId })))
      if (!result.ok) return { ...toChainFailureCompletion(result, model.usage), diagnostics }
      shots.push({ ...result.value, unknowns: [...new Set([...gaps, ...result.value.unknowns])] })
    }
    execution.progress(unit + 1, model.usage)
  }
  signal.throwIfAborted()
  return { status: 'succeeded', candidate: { chain: 'review', shots }, diagnostics, usage: model.usage }
}

/** 可注册到 ChainRegistry 的只读审阅链。 */
export const reviewChain: ChainModule = { key: 'review', protocols: reviewProtocols, execute: executeReviewChain }
