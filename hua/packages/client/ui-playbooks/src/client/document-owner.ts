/** Locate writing links by identity, including drafts outside the current episode. */
import { isWritingSession, WRITING_SCOPE } from '@hua/documents/types'
import type { DocumentNavigateTarget } from '@hua/ui-documents/client'
import { writingSessionId, type Page, type ScriptView } from '@hua/playbooks/types'
import type { PlaybookNavigateTarget, PlaybooksActions } from './queries.ts'
import { samePosition } from './progress.ts'

type Reader = Pick<PlaybooksActions, 'listScripts' | 'readScript'>

async function locate(reader: Reader, view: ScriptView, id: DocumentNavigateTarget['documentId']): Promise<PlaybookNavigateTarget | undefined> {
  const owner = { scriptId: view.id, scope: view.scope }
  if (view.source.documentId === id || view.supplements?.some(item => item.documentId === id)) return owner
  const final = view.finalDrafts.find(ref => ref.documentId === id)
  if (final) return { ...owner, position: { ...view.method.delivery, episode: final.episode } }
  if (view.checkpoints.some(item => item.documentId === id)) return { ...owner, position: view.focus }
  // A view contains checkpoints for just one position. Whole-work steps run once even in an episodic stage.
  for (const stage of view.stages) {
    if (stage.locked || (!stage.completed && !stage.redo && !stage.steps.some(step => step.state === 'edited')
      && !stage.episodes?.includes('edited'))) continue
    for (const step of stage.steps) {
      const count = step.position.episode === null ? 1 : stage.episodes?.length ?? 0
      for (let index = 0; index < count; index++) {
        const position = { ...step.position, episode: step.position.episode === null ? null : index + 1 }
        if (samePosition(position, view.focus)) continue
        if (position.episode === step.position.episode && (step.state === 'ready' || step.state === 'waiting')) continue
        const other = await reader.readScript(view.id, position)
        if (other.checkpoints.some(item => item.documentId === id)) return { ...owner, position }
      }
    }
  }
}

/**
 * @param reader - Authoritative writing work list and snapshots.
 * @param link - A work link or a card with just the document identity.
 * @returns The matching work and manuscript position, if still present.
 */
export async function findDocumentOwner(reader: Reader, link: DocumentNavigateTarget): Promise<PlaybookNavigateTarget | undefined> {
  const session = link.sessionId?.startsWith('writing-') ? link.sessionId : undefined
  if (session && !isWritingSession(session)) return undefined
  let match: PlaybookNavigateTarget | undefined
  let page: Page | undefined
  do {
    const result = await reader.listScripts(WRITING_SCOPE, page)
    for (const item of result.items) {
      if (link.scriptId !== undefined && item.id !== link.scriptId) continue
      if (session && writingSessionId(item.id) !== session) continue
      const owner = await locate(reader, await reader.readScript(item.id), link.documentId)
      if (link.scriptId !== undefined || session) return owner
      if (!owner) continue
      if (match) return undefined
      match = owner
    }
    page = result.next
  } while (page)
  return match
}
