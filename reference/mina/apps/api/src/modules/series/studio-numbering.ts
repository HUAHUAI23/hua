import type { ScriptBatch } from '@mina/contracts/modules/series/script-batch'
import type { EpisodeWithFacts } from '@mina/contracts/modules/series/episode'
import type { StudioNumberingRepair } from '@mina/contracts/modules/series/studio'
import { createHash } from 'node:crypto'
import { findEpisodeMarkers } from '../agent/chains/writing/episode-breakdown/episode-markers'
import { batchSplitPlan } from './script-split-plan'

/** Replace heading numerals only. Dialogue, whitespace and scene numbers remain byte-for-byte intact. */
export function renumberHeadings(content: string, startingAt: number, firstOnly = false): string {
  const markers = firstOnly ? findEpisodeMarkers(content).slice(0, 1) : findEpisodeMarkers(content)
  let output = content
  for (let index = markers.length - 1; index >= 0; index--) {
    const marker = markers[index]!
    const lineEnd = content.indexOf('\n', marker.start)
    const end = lineEnd < 0 ? content.length : lineEnd
    const line = content.slice(marker.start, end)
    const next = line.replace(/(第\s*)[0-9〇零一二三四五六七八九十]+(?=\s*[集话話])|((?:EP|Episode)[\s.]*)[0-9]+/i,
      (_match, chinese: string | undefined, english: string | undefined) => `${chinese ?? english}${startingAt + index}`)
    output = output.slice(0, marker.start) + next + output.slice(end)
  }
  return output
}

export function renumberDefaultEpisodeTitle(title: string, number: number): string {
  const markers = findEpisodeMarkers(title)
  return markers.length === 1 && !markers[0]!.title ? renumberHeadings(title, number) : title
}

export function numberingConflicts(batch: Pick<ScriptBatch, 'id' | 'startEpisodeNumber' | 'endEpisodeNumber'>, batches: Pick<ScriptBatch, 'id' | 'startEpisodeNumber' | 'endEpisodeNumber'>[]): string[] {
  if (!batch.endEpisodeNumber) return []
  return batches.filter(other => other.id !== batch.id && other.endEpisodeNumber
    && other.startEpisodeNumber <= batch.endEpisodeNumber! && other.endEpisodeNumber >= batch.startEpisodeNumber).map(other => other.id)
}

export function previewNumbering(projectId: string, batches: ScriptBatch[], episodes: EpisodeWithFacts[]): StudioNumberingRepair {
  const blockers: string[] = []
  let next = 1
  const rows = [...batches].sort((a, b) => a.batchIndex - b.batchIndex).map(batch => {
    const count = batch.summary?.episodes.length ?? 0
    const owned = episodes.filter(episode => episode.scriptBatchId === batch.id)
    try { batchSplitPlan(batch) } catch { blockers.push(`analysis_required:${batch.id}`) }
    if (batch.status === 'draft' || batch.status === 'failed') blockers.push(`normalization_required:${batch.id}`)
    if (owned.some(episode => episode.episodeNumber < batch.startEpisodeNumber || episode.episodeNumber >= batch.startEpisodeNumber + count)) blockers.push(`episode_range_mismatch:${batch.id}`)
    const row = { batchId: batch.id, label: batch.label, batchIndex: batch.batchIndex,
      beforeStart: batch.startEpisodeNumber, ...(batch.endEpisodeNumber ? { beforeEnd: batch.endEpisodeNumber } : {}),
      afterStart: next, afterEnd: next + Math.max(1, count) - 1, contentVersion: batch.document.version,
      createdEpisodeCount: owned.length, changesExistingEpisodes: owned.length > 0 && batch.startEpisodeNumber !== next }
    next += count
    return row
  })
  if (episodes.some(episode => !episode.scriptBatchId || !batches.some(batch => batch.id === episode.scriptBatchId))) blockers.push('unassigned_episodes')
  if (next > 10_001) blockers.push('episode_limit')
  const fingerprint = createHash('sha256').update(JSON.stringify({ batches: batches.map(batch => ({ id: batch.id, version: batch.document.version, updatedAt: batch.updatedAt })), episodes: episodes.map(episode => ({ id: episode.id, number: episode.episodeNumber, updatedAt: episode.updatedAt })) })).digest('hex')
  return { projectId, fingerprint, batches: rows, blockers, canApply: rows.length > 0 && blockers.length === 0 }
}
