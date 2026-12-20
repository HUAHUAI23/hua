/** 按稳定镜号对齐分镜和既有证据。审阅不读取媒体，也不重新执行上游链。 */
import type { PlanItem, ShotId } from '@hua/contracts'
import type { ChainIntents } from '../../requests.ts'
import type { ChainCandidate, WatchObservation } from '../../results.ts'
import { parseStoryboardDocument } from '../../writing/storyboard/protocol.ts'
import { NO_MEDIA_MARKER, NO_VIDEO_MARKER } from '../watch/prompt.ts'

type Subject = Extract<ChainCandidate, { chain: 'watch' | 'shots_compile' }>

/** 同一镜的模型输入和输出引用校验依据。 */
export interface ReviewMaterial {
  readonly shotId: ShotId
  readonly storyboard: string
  readonly unverifiedContinuation?: boolean
  readonly referenceShots: readonly number[]
  readonly requirements?: string
  readonly subject:
    | { readonly chain: 'shots_compile'; readonly plan: readonly string[] }
    | { readonly chain: 'watch'; readonly observations: readonly string[]; readonly unknowns: readonly string[] }
}

// mina production.review 的参考镜头行只指明对照范围，不代表已经看过参考画面。
function followedReferenceShots(block: string): number[] {
  const match = /(?:Reference shots|参考镜头)\s*[:：]\s*R(\d+)(?:\s*[–-]\s*R(\d+))?/.exec(block)
  if (!match) return []
  const from = Number(match[1])
  const to = Number(match[2] ?? match[1])
  return Number.isSafeInteger(to) && from <= to && to - from < 40
    ? Array.from({ length: to - from + 1 }, (_, offset) => from + offset) : []
}

function planLines({ nodes, edges, report }: PlanItem): string[] {
  const lines = nodes.map(node => node.nodeType === 'text' ? node.text : node.prompt)
  if (report.durationSeconds !== undefined) lines.push(`duration: ${report.durationSeconds}s`)
  if (report.mode) lines.push(report.mode)
  for (const edge of edges) if (edge.kind === 'continuation') lines.push(`continues: ${edge.source}`)
  for (const { code, before, after } of report.adjustments) lines.push(`${code}: ${before} → ${after}`)
  for (const { refKey, reason } of report.blockedRefs) lines.push(`${refKey}: ${reason}`)
  for (const { code, message } of report.issues) lines.push(message ? `${code}: ${message}` : code)
  return lines.filter(line => line.trim())
}

function watchLines(observed: readonly WatchObservation[], shotId: ShotId, single: boolean) {
  // WatchSegment 没有镜号，多镜时正文和每个附属条目都须唯一指向本镜。
  function belongsToShot(line: string): boolean {
    const ids = line.toLowerCase().match(/\bsh_[a-z0-9]{4,8}\b/g)
    return ids ? ids.every(id => id === shotId) : single
  }
  const observations: string[] = []
  const unknowns: string[] = []
  for (const { fromMs, toMs, observation, matches, differences, unknowns: gaps } of observed) {
    if (!belongsToShot(observation)) continue
    unknowns.push(...gaps.filter(belongsToShot))
    if (!observation.trim() || observation.includes(NO_MEDIA_MARKER) || observation.includes(NO_VIDEO_MARKER)) continue
    const range = `${fromMs / 1000}s–${toMs / 1000}s`
    observations.push(`${range} ${observation}`)
    for (const line of [...matches, ...differences]) {
      if (line.trim() && belongsToShot(line)) observations.push(`${range} ${line}`)
    }
  }
  return { chain: 'watch' as const, observations, unknowns }
}

/**
 * @param intent - 报价前的完整选镜顺序及参考要求。
 * @param content - 已授权的分镜版本片段。
 * @param subject - 同域成功的计划或看片候选。
 * @returns 每镜独立的对照材料，缺失或有歧义的分镜不借用邻镜正文。
 */
export function reviewMaterials(intent: ChainIntents['review'], content: string, subject: Subject): ReviewMaterial[] {
  const parsed = parseStoryboardDocument(content)
  const blocks = new Map(parsed.shots.map(shot => [shot.shotId, shot]))
  // 解析器保留首个同号块，后续重复块的镜号只保留在错误中。
  for (const error of parsed.errors) {
    if (error.code === 'duplicate_shot_id') blocks.delete(error.shotId)
  }
  // 损坏的镜头头可能被读入前一镜正文，且错误未必带镜号。
  const brokenHeader = (error: { code: string }) =>
    error.code === 'invalid_shot_header' || error.code === 'unanchored_shot_header'
  const checkHeaders = parsed.errors.some(brokenHeader)
  const plans = new Map<ShotId, PlanItem>()
  if (subject.chain === 'shots_compile') {
    for (const item of subject.graph.items) {
      if (item.identity.documentId === intent.storyboard.documentId) plans.set(item.identity.shotId, item)
    }
  }
  return intent.shotIds.map(shotId => {
    const shot = blocks.get(shotId)
    const ambiguous = checkHeaders && shot && parseStoryboardDocument(shot.raw).errors.some(brokenHeader)
    const storyboard = !ambiguous && shot?.body.trim() ? shot.raw : ''
    const item = plans.get(shotId)
    return {
      shotId, storyboard, referenceShots: followedReferenceShots(storyboard),
      ...(storyboard && shot?.unreadContinuation && { unverifiedContinuation: true }),
      ...(intent.requirements && { requirements: intent.requirements }),
      subject: subject.chain === 'watch'
        ? watchLines(subject.observations, shotId, intent.shotIds.length === 1)
        : { chain: 'shots_compile', plan: item ? planLines(item) : [] },
    }
  })
}

/**
 * @param material - 报价中冻结的单镜材料。
 * @returns 分镜可定位时能直接引用的计划或观察原文。空集由 Host 直接报告缺口。
 */
export function reviewSources(material: ReviewMaterial): readonly string[] {
  if (!material.storyboard) return []
  const { subject } = material
  return subject.chain === 'watch' ? subject.observations : subject.plan
}
