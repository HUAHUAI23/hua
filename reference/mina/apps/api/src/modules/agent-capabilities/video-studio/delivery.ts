import type { AgentArtifactRef } from '@mina/contracts/modules/agent-kernel'
import type { DeliveryVerification, SessionRef } from '../../agent-kernel/public/capability'
import type { WorkspaceOverview, WorkspaceReader } from './ports'
import { pendingDeliveryInputs } from './visual-inputs'

export function verifyProductionDelivery(reader: WorkspaceReader, overview: WorkspaceOverview | undefined,
  session: SessionRef, declared: AgentArtifactRef): DeliveryVerification {
  const kind = declared.kind
  if (!overview) return { valid: false, state: 'missing', reason: 'No workspace is attached.' }
  const missing = pendingDeliveryInputs(overview, session, kind, declared.id)
  if (missing.length) return { valid: false, state: 'missing',
    reason: 'The person requested visual inputs that are still missing for this delivery: ' + missing.slice(0, 24).join(', ') }
  const { edit, finalCut: cut } = overview
  const guard = reader.deliveryGuard?.(overview, kind)
  const found = (actual: AgentArtifactRef, basis: string): DeliveryVerification => ({
    valid: true, actual, ...(guard ? { validate: guard, reason: basis } : {}),
  })
  const ref = { pack: 'production', kind }
  if (kind === 'script' || kind === 'storyboard') {
    const document = overview[kind]
    return document ? found({ ...ref, id: document.id, version: document.version }, 'Current episode document and version.')
      : { valid: false, state: 'missing', reason: 'Document not found.' }
  }
  if (kind === 'edit') {
    if (!edit || edit.missing.length) return { valid: false, state: 'missing', reason: 'The edit or one of its sources is missing.' }
    return found({ ...ref, version: edit.version, hash: edit.hash }, 'Current edit and the media selected for it.')
  }
  if (kind !== 'final') return { valid: true, actual: declared }
  if (!cut || cut.status !== 'succeeded' || !cut.mediaObjectId || !cut.clips || cut.clipMedia?.length !== cut.clips) {
    return { valid: false, state: 'missing', reason: 'The final cut or its source media is not ready.' }
  }
  const actual = { ...ref, id: cut.id, ...cut.sourceEdit }
  const bad = (reason: string): DeliveryVerification => ({ valid: false, reason, actual })
  if (cut.staleReasons?.length) return bad(`The export is out of date: ${cut.staleReasons.join(', ')}.`)
  if (cut.sourceEdit || session.settings?.editing === 'advanced') {
    if (!cut.sourceEdit || !edit || edit.hash !== cut.sourceEdit.hash || edit.version !== cut.sourceEdit.version) return bad('edit_changed')
    if (edit.missing.length) return bad('A take selected in the edit is missing.')
    return found(actual, 'Export matched the current edit version, digest and selected takes.')
  }
  const current = new Set(overview.shots.flatMap(shot => shot.videoMediaObjectId ? [shot.videoMediaObjectId] : []))
  if (cut.clipMedia.some(media => !current.has(media))) return bad('A shot video has since been replaced. Render the final cut again.')
  return found(actual, 'Export matched the selected shot media and current output.')
}
