import { createHash } from 'node:crypto'
import { ScriptSplitPlanSchema, type ScriptBatch, type ScriptSplitPlan } from '@mina/contracts/modules/series/script-batch'
import { hasScriptBody, analyzeScriptSource } from '@mina/contracts/modules/series/script-source'
import { HttpError } from '../../lib/http/http-error'

export const splitContentHash = (content: string) => createHash('sha256').update(content).digest('hex')

export function createSplitPlan(input: Omit<ScriptSplitPlan, 'version' | 'sourceHash' | 'sourceLength' | 'contentHash' | 'contentLength'> & {
  source: string; content: string
}): ScriptSplitPlan {
  const { source, content, ...plan } = input
  return ScriptSplitPlanSchema.parse({ ...plan, version: 1, sourceHash: splitContentHash(source), sourceLength: source.length,
    contentHash: splitContentHash(content), contentLength: content.length })
}

const invalid = () => new HttpError(409, 'SCRIPT_SPLIT_PLAN_STALE', {
  fallbackMessage: 'The screenplay no longer matches its split plan. Generate and review a new split before continuing.',
})

export function assertSplitPlanContent(content: string, plan: ScriptSplitPlan): void {
  if (!ScriptSplitPlanSchema.safeParse(plan).success || plan.contentLength !== content.length || plan.contentHash !== splitContentHash(content)) throw invalid()
}

/** Legacy drafts are converted once from reviewed anchors or an unambiguous, count-matched heading run. */
export function batchSplitPlan(batch: Pick<ScriptBatch, 'document' | 'summary' | 'outline'>): ScriptSplitPlan {
  const content = batch.document.content, summary = batch.summary
  if (!summary?.episodes.length) throw invalid()
  let plan = summary.splitPlan
  if (!plan) {
    let anchors = batch.outline.filter(entry => entry.level === 'episode').map(entry => entry.anchor)
    if (anchors.length !== summary.episodes.length) {
      const legacy = analyzeScriptSource(content)
      if (legacy.issue || legacy.restarts.length || legacy.markers.length !== summary.episodes.length
        || legacy.markers.some((marker, index) => marker.episodeNumber !== summary.episodes[index]!.episodeNumber)) throw invalid()
      anchors = legacy.markers.map(marker => content.slice(marker.start).split('\n')[0]!.trim())
    }
    if (anchors.length !== summary.episodes.length || new Set(anchors).size !== anchors.length) throw invalid()
    let offset = 0
    const lines = content.split('\n').map(text => { const line = { text: text.trim(), start: offset }; offset += text.length + 1; return line })
    const starts = anchors.map(anchor => {
      const found = lines.filter(line => line.text === anchor.trim())
      if (found.length !== 1) throw invalid()
      return found[0]!.start
    })
    plan = createSplitPlan({ source: content, content, sourceVersion: batch.document.version, bodyStart: 0, bodyEnd: content.length,
      segments: starts.map((start, index) => ({ start: index === 0 ? 0 : start, end: starts[index + 1] ?? content.length,
        sourceStart: index === 0 ? 0 : start, sourceEnd: starts[index + 1] ?? content.length, headingStart: start })) })
  }
  assertSplitPlanContent(content, plan)
  if (plan.segments.length !== summary.episodes.length) throw invalid()
  for (const [index, segment] of plan.segments.entries()) {
    if (!hasScriptBody(content.slice(segment.start, segment.end), [batch.document.title])) {
      throw new HttpError(422, 'SCRIPT_SOURCE_EPISODE_EMPTY', { fallbackMessage: 'An episode contains only titles. Review the split and include its screenplay body.',
        params: { episode: summary.episodes[index]!.episodeNumber } })
    }
  }
  return plan
}

export function splitBatchEpisodes(batch: Pick<ScriptBatch, 'document' | 'summary' | 'outline'>) {
  const plan = batchSplitPlan(batch)
  return plan.segments.map((segment, index) => ({ episodeNumber: batch.summary!.episodes[index]!.episodeNumber,
    title: batch.summary!.episodes[index]!.title, synopsis: batch.summary!.episodes[index]!.synopsis,
    scriptText: batch.document.content.slice(segment.start, segment.end) }))
}

/** Renumber only approved structural headings and carry adjusted offsets forward. */
export function renumberSplitPlan(content: string, plan: ScriptSplitPlan, startingAt: number) {
  assertSplitPlanContent(content, plan)
  let cursor = 0
  const segments: ScriptSplitPlan['segments'] = []
  const pieces = plan.segments.map((segment, index) => {
    let piece = content.slice(segment.start, segment.end)
    const relativeHeading = segment.headingStart === undefined ? undefined : segment.headingStart - segment.start
    if (relativeHeading !== undefined) {
      const newline = piece.indexOf('\n', relativeHeading)
      const end = newline < 0 ? piece.length : newline
      const heading = piece.slice(relativeHeading, end)
      const replacement = heading.replace(/(第\s*)[0-9０-９〇零一二两三四五六七八九十百千]+(?=\s*[集话話])|((?:EP|Episode)[\s.]*)[0-9]+/i,
        (_match, chinese: string | undefined, english: string | undefined) => `${chinese ?? english}${startingAt + index}`)
      piece = piece.slice(0, relativeHeading) + replacement + piece.slice(end)
    }
    segments.push({ ...segment, start: cursor, end: cursor + piece.length,
      ...(relativeHeading === undefined ? {} : { headingStart: cursor + relativeHeading }) })
    cursor += piece.length
    return piece
  })
  const output = pieces.join('')
  return { content: output, plan: { ...plan, contentHash: splitContentHash(output), contentLength: output.length, segments } }
}
