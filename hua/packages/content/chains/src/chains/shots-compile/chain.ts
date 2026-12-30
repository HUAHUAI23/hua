/** 按稳定镜号生成制作描述，在分镜原序中编译预览。 */
import { promptNames } from '../../asset-names.ts'
import { compilePlanGraph, parseShotEnvelope, type PlanShot } from '@hua/compiler'
import { extractReferences, type ShotId } from '@hua/contracts'
import type { ChainContext } from '../../input.ts'
import { ChainError, type ChainDiagnostic } from '../../errors.ts'
import type { ChainOutputParseResult } from '../../json-output.ts'
import type { ChainExecution, ChainModule } from '../../registry.ts'
import { runChainOutput, toChainFailureCompletion } from '../../repair.ts'
import type { ChainIntents, ChainRequest } from '../../requests.ts'
import type { ChainCompletion } from '../../results.ts'
import { workUnits } from '../../work-units.ts'
import { parseStoryboardDocument, type StoryboardDocumentShot } from '../../writing/storyboard/protocol.ts'
import { shotsCompileProtocols } from './prompt.ts'
import { shotCapabilities } from './snapshot.ts'

type Production = { readonly body: string; readonly firstFrame?: string; readonly duration: number }
type Edit = NonNullable<ChainIntents['shots_compile']['edits']>[number]

/**
 * @param raw - 单镜模型回复，可带一层文本围栏。
 * @param shot - 当前分镜，提供诊断镜号和必须保留的引用。
 * @param edit - 本次明确锁定的描述。
 * @returns 制作描述或可修复的单镜错误。
 */
export function parseShotsCompileOutput(
  raw: string, shot: StoryboardDocumentShot, edit?: Edit,
): ChainOutputParseResult<Production> {
  const parsed = parseShotEnvelope(raw)
  if (!parsed.ok || !parsed.value.body || parsed.value.duration?.kind !== 'seconds'
    || raw.match(/^[ \t]*---+[ \t]*$/gm)?.length !== 1 || /^\s*#shot\b/im.test(raw)) {
    return {
      ok: false, kind: 'format',
      issues: [{
        code: 'INVALID_SHOT_PRODUCTION', path: '$', ...(shot.shotId && { shotId: shot.shotId }),
        message: '单镜制作协议缺少有效时长或正文，或含有多个镜头。',
        repairMessage: 'Return one duration in seconds, one --- separator, a video body and an optional keyframe section.',
      }],
    }
  }
  const body = edit?.body ?? parsed.value.body
  const firstFrame = edit?.firstFrame === null ? undefined : edit?.firstFrame ?? shot.firstFrame ?? parsed.value.keyframe?.prompt
  if (!edit?.body) {
    const keys = new Set(extractReferences([body, firstFrame].join('\n')).map(ref => ref.refKey))
    const missing = extractReferences(shot.body).filter(ref => !keys.has(ref.refKey))
    if (missing.length) {
      return {
        ok: false, kind: 'semantic',
        issues: [{
          code: 'MISSING_SHOT_REFERENCES', path: 'body', ...(shot.shotId && { shotId: shot.shotId }),
          message: '制作描述遗漏了源分镜的稳定引用。',
          repairMessage: `Keep the original references: ${missing.map(ref => ref.token).join(' ')}`,
        }],
      }
    }
  }
  return { ok: true, value: { body, ...(firstFrame && { firstFrame }), duration: parsed.value.duration.seconds } }
}

function selectedShots(content: string, shotIds: readonly ShotId[]) {
  const parsed = parseStoryboardDocument(content)
  if (!parsed.ok) throw new ChainError('HUA_CHAIN_INVALID_INPUT', { diagnostics: parsed.errors.map(
    ({ code, message, shotId }) => ({ code, message, ...(shotId && { shotId }) }),
  ) })
  const selected = new Set(shotIds)
  const sources = new Map<ShotId, StoryboardDocumentShot>()
  for (const shot of parsed.shots) {
    if (!shot.shotId) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    if (!selected.has(shot.shotId)) continue
    if (!shot.body.trim() || shot.unreadContinuation || (shot.continues && !sources.has(shot.continues.shotId))) {
      throw new ChainError('HUA_CHAIN_INVALID_INPUT', { diagnostics: [{
        code: 'INVALID_SHOT_SOURCE', shotId: shot.shotId, message: '请检查镜头正文并同时选中接续前驱。',
      }] })
    }
    sources.set(shot.shotId, shot)
  }
  if (sources.size !== selected.size) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  return sources
}

/**
 * @param input - 已报价的选镜请求。
 * @param execution - Host 的模型流、编译版本、取消信号与进度。
 * @returns 逐镜预览，包含阻塞报告，或不发布部分计划的失败终态。
 */
export async function executeShotsCompileChain(input: ChainRequest, execution: ChainExecution): Promise<ChainCompletion> {
  if (input.chain !== 'shots_compile') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  workUnits(input)
  const { model, compilerVersion, signal } = execution
  if (!model) throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')
  const { intent, locale } = input
  const context = model.context(0)
  const names = promptNames(context.assets)
  const storyboard = context.documents[0]
  if (!compilerVersion?.trim() || !storyboard || !context.shotReferences) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const sources = selectedShots(names.encode(storyboard.content), intent.shotIds)
  const generated = new Map<ShotId, Production>()
  const diagnostics: ChainDiagnostic[] = []
  for (const [unit, shotId] of intent.shotIds.entries()) {
    const source = sources.get(shotId)
    if (!source) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    const edit = intent.edits?.find(item => item.shotId === shotId)
    const output = await runChainOutput({
      unit, model, signal, locale, parse: raw => names.parse(raw, text => parseShotsCompileOutput(text, source, edit)),
    })
    diagnostics.push(...output.diagnostics.map(item => ({ ...item, shotId })))
    if (!output.ok) return { ...toChainFailureCompletion(output, model.usage), diagnostics }
    generated.set(shotId, output.value)
    execution.progress(unit + 1, model.usage)
  }
  signal.throwIfAborted()
  return compileShots(input, context, compilerVersion, sources, model.usage, diagnostics, generated)
}

/** 仅使用已保存的分镜和显式修改。没有模型流、提示词包或修复入口。 */
export function compileDraft(
  input: ChainRequest<'shots_compile'>, context: ChainContext, compilerVersion: string,
  durations?: ReadonlyMap<ShotId, number>,
): ChainCompletion {
  workUnits(input)
  const storyboard = context.documents[0]
  if (!storyboard) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  return compileShots(input, context, compilerVersion, selectedShots(promptNames(context.assets).encode(storyboard.content), input.intent.shotIds),
    { amount: 0, currency: 'CNY', metrics: { calls: 0 } }, [], undefined, durations)
}

function compileShots(
  input: ChainRequest<'shots_compile'>, context: ChainContext, compilerVersion: string,
  sources: ReturnType<typeof selectedShots>, usage: ChainCompletion['usage'], diagnostics: ChainDiagnostic[],
  generated?: ReadonlyMap<ShotId, Production>, durations?: ReadonlyMap<ShotId, number>,
): ChainCompletion {
  const { intent, locale } = input
  if (!context.shotReferences || !compilerVersion.trim()) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const names = promptNames(context.assets)
  const shots: PlanShot[] = Array.from(sources, ([shotId, source]) => {
    const value = generated?.get(shotId)
    const adjusted = durations?.get(shotId)
    const sourceDuration = adjusted === undefined ? source.duration : { kind: 'seconds' as const, seconds: adjusted }
    if (generated && !value) throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    const edit = intent.edits?.find(item => item.shotId === shotId)
    const firstFrame = value ? value.firstFrame : edit?.firstFrame === null ? undefined : edit?.firstFrame ?? source.firstFrame
    return {
      shotId, ordinal: source.index, title: source.title ?? shotId, body: names.encode(value?.body ?? edit?.body ?? source.body), sourceShotBody: source.body,
      ...(firstFrame && { keyframe: { prompt: names.encode(firstFrame) } }),
      ...(sourceDuration ? { sourceDuration } : value && { duration: { kind: 'seconds', seconds: value.duration } }),
      ...(source.continues && { continuesFromShotId: source.continues.shotId }),
    }
  })
  const result = compilePlanGraph({
    documentId: intent.storyboard.documentId, shots, snapshot: context.shotReferences,
    video: intent.video, capabilities: shotCapabilities(context, intent, shots),
    ...(intent.firstFrame && { firstFrame: intent.firstFrame }), ...(intent.style && { style: intent.style }),
    locale, compilerVersion,
  })
  if (!result.ok) {
    diagnostics.push({ code: result.code, message: '分镜顺序无法编译。' })
    return { status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID', diagnostics, usage }
  }
  return { status: 'succeeded', candidate: { chain: 'shots_compile', graph: result.graph }, diagnostics, usage }
}

/** 由 Host 注册并执行的逐镜预览模块。 */
export const shotsCompileChain: ChainModule = {
  key: 'shots_compile', protocols: shotsCompileProtocols, execute: executeShotsCompileChain,
}
