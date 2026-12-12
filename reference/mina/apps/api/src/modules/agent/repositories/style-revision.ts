import { StyleSnapshotSchema, type StyleSnapshot, type StyleRevision, type StyleField, type StyleProfile } from '@mina/contracts/modules/agent/style-profile'
import type { UpsertStyleProfileRecordInput } from './style-profiles.repository'

export const styleFields = (profile: StyleSnapshot): Record<StyleField, string> => ({ summary: profile.summary,
  imagePrompt: profile.image.prompt, imageNegative: profile.image.negativePrompt ?? '',
  videoPrompt: profile.video.prompt, videoNegative: profile.video.negativePrompt ?? '', referenceNotes: profile.referenceNotes.join('\n') })

/** Existing profiles have a known current snapshot, not a recoverable creation diff. */
export const styleBaseline = (profile: StyleProfile): StyleRevision => ({
  id: `style_baseline_${profile.id}_${profile.version ?? 1}`, profileId: profile.id, version: profile.version ?? 1,
  actor: 'system', baseline: true, changed: [], after: StyleSnapshotSchema.parse(profile), createdAt: profile.updatedAt,
})
export function styleRevision(input: UpsertStyleProfileRecordInput, profileId: string, version: number, previous?: StyleSnapshot): StyleRevision {
  const after = StyleSnapshotSchema.parse(input), before = previous ? StyleSnapshotSchema.parse(previous) : undefined
  const fields = styleFields(after), old = before ? styleFields(before) : undefined
  return { id: `style_revision_${crypto.randomUUID()}`, profileId, version, actor: input.actor ?? (input.ownership ? 'ai' : 'human'),
    ...(before ? { before } : {}), after, createdAt: input.timestamp,
    changed: (Object.keys(fields) as StyleField[]).filter(field => !old || fields[field] !== old[field]),
    ...(input.sourceText ? { instruction: input.sourceText } : {}), ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}) }
}
