/** Locate writing links by identity, including drafts outside the current episode. */
import { isWritingSession, WRITING_SCOPE } from '@hua/documents/types'
import type { DocumentNavigateTarget } from '@hua/ui-documents/client'
import { writingSessionId, type Page, type ScriptView } from '@hua/playbooks/types'
import type { PlaybookNavigateTarget, PlaybooksActions } from './queries.ts'

type Reader = Pick<PlaybooksActions, 'listScripts' | 'readScript' | 'readHistory'>

async function locate(reader: Reader, view: ScriptView, id: DocumentNavigateTarget['documentId']): Promise<PlaybookNavigateTarget | undefined> {
  const owner = { scriptId: view.id, scope: view.scope }
  if (view.source.documentId === id || view.supplements?.some(item => item.documentId === id)) return owner
  const group = (await reader.readHistory(view.id)).groups.find(item => item.documentId === id)
  if (group) return { ...owner, position: group.position }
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
      if (!owner) continue
      const document = { documentId: link.documentId, ...(link.version !== undefined && { version: link.version }) }
      if (match) return undefined
      match = { ...owner, document }
      if (link.scriptId !== undefined || session) return match
    }
    page = result.next
  } while (page)
  return match
}
