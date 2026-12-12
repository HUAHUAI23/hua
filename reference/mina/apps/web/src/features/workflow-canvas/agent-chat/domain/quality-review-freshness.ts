import { useCallback, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ChatMessagePart, ChatQualityReviewPart } from '@mina/contracts/modules/chat'
import { parseStoryboardProtocol, reviewShotText } from '@mina/contracts/modules/series/storyboard-protocol'
import { getStoryDocument } from '../../../series-studio/api/story-documents.client'

const sha256Hex = async (text: string): Promise<string> => {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** The storyboard a shot review read: its reply's own document, or the one a review run again names. */
export const reviewedDocumentId = (report: ChatQualityReviewPart, parts: readonly ChatMessagePart[]): string | undefined => {
  if (report.subject !== 'storyboard' && report.subject !== 'video_prompts') return undefined
  const document = parts.find(part => part.type === 'document')
  if (document) return document.protocol === 'storyboard' && document.landing?.kind === 'committed' ? document.landing.documentId : undefined
  return report.documentId
}

/** Shots whose text no longer matches what the review read, so advice on them no longer applies. */
export const changedReviewTargets = async (report: ChatQualityReviewPart, content: string): Promise<Set<string>> => {
  const shots = new Map((parseStoryboardProtocol(content).value ?? []).map(shot => [shot.shotId, shot]))
  const changed = new Set<string>()
  for (const target of report.targets) {
    const shot = shots.get(target.id)
    if (!shot || await sha256Hex(reviewShotText(shot)) !== target.fingerprint) changed.add(target.id)
  }
  return changed
}

/**
 * Which reviewed shots changed since the review, read from the storyboard as it is now. Each shot
 * is compared on its own: an edit to another shot leaves the rest of the advice applicable.
 */
export function useChangedReviewTargets(report: ChatQualityReviewPart, parts: readonly ChatMessagePart[]) {
  const documentId = reviewedDocumentId(report, parts)
  const enabled = Boolean(documentId) && report.findings.length > 0
  const query = useQuery({
    enabled,
    queryKey: ['quality-review-current-document', documentId],
    queryFn: async ({ signal }) => (await getStoryDocument(documentId!, signal)).item.content,
    staleTime: 10_000,
  })
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (query.data === undefined) return
    let live = true
    void changedReviewTargets(report, query.data).then(next => { if (live) setChanged(next) })
    return () => { live = false }
  }, [query.data, report])
  /** Reads the storyboard again; used right before advice is adopted. */
  const refresh = useCallback(async (): Promise<ReadonlySet<string>> => {
    if (!enabled) return new Set()
    const latest = await query.refetch()
    if (latest.data === undefined) return changed
    const next = await changedReviewTargets(report, latest.data)
    setChanged(next)
    return next
  }, [changed, enabled, query, report])
  return { changed, refresh }
}
