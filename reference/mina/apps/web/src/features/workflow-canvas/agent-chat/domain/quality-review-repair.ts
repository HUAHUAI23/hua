import type { ChatMessagePart, ChatQualityReviewPart, CreateChatMessageInput } from '@mina/contracts/modules/chat'
import type { NodeFormSnapshot } from '@mina/contracts/modules/canvas/node-form-revise'

/** Only an explicit selection can become a paid revision request. No render/run API is involved. */
export function qualityRepairRequest(input: {
  report: ChatQualityReviewPart
  messageId: string
  parts: ChatMessagePart[]
  selectedIds: string[]
  text: string
  episodeId?: string | undefined
  formTarget?: NodeFormSnapshot | undefined
}): CreateChatMessageInput | undefined {
  const { report } = input
  const findings = report.findings.filter(finding => input.selectedIds.includes(finding.id))
  if (!['completed', 'partial'].includes(report.status) || !findings.length || findings.length !== new Set(input.selectedIds).size) return undefined
  const chainKey = report.subject === 'assets' ? 'assets.curation'
    : report.subject === 'node_form' ? 'production.node_form_revise'
      : report.subject === 'video_prompts' ? 'production.storyboard_to_video' : 'writing.storyboard'
  const request: CreateChatMessageInput = {
    chainKey,
    clientMessageId: `quality-repair:${input.messageId}:${report.reviewId}:${findings.map(finding => finding.id).sort().join(',')}`,
    runIntent: { mode: 'revise', targetIds: [...new Set(findings.flatMap(finding => finding.targetIds))],
      qualityReview: { messageId: input.messageId, reviewId: report.reviewId, findingIds: findings.map(finding => finding.id) },
    },
    parts: [{ type: 'text', text: `${input.text}\n\n${findings.map(finding => `${finding.title}\n${finding.suggestion}`).join('\n\n')}` }],
  }
  if (report.subject === 'node_form') {
    const proposal = input.parts.find(part => part.type === 'node_form_proposal')
    if (!proposal || !input.formTarget || input.formTarget.baseHash !== proposal.baseHash) return undefined
    request.formTarget = input.formTarget
  } else if (report.subject !== 'assets') {
    const document = input.parts.find(part => part.type === 'document')
    if (document) {
      if (document.protocol !== 'storyboard' || document.landing?.kind !== 'committed') return undefined
      request.documentTarget = { docType: 'storyboard', baseVersion: document.landing.toVersion,
        ...(input.episodeId ? { episodeId: input.episodeId } : {}),
      }
    } else {
      // A review run again names the storyboard it read; the server builds on its current version.
      if (!report.documentId) return undefined
      request.documentTarget = { docType: 'storyboard', ...(input.episodeId ? { episodeId: input.episodeId } : {}) }
    }
  }
  return request
}

/** Ask for an unfinished review again: it reads the result as it is now and generates nothing. */
export function qualityReviewAgainRequest(input: { report: ChatQualityReviewPart; messageId: string; text: string }): CreateChatMessageInput | undefined {
  const { report } = input
  if (report.subject === 'node_form') return undefined
  return {
    chainKey: report.subject === 'assets' ? 'assets.curation' : report.subject === 'video_prompts' ? 'production.storyboard_to_video' : 'writing.storyboard',
    clientMessageId: `quality-review-again:${input.messageId}:${report.reviewId}:${globalThis.crypto.randomUUID()}`,
    runIntent: { mode: 'review_again', messageId: input.messageId, reviewId: report.reviewId },
    parts: [{ type: 'text', text: input.text }],
  }
}

