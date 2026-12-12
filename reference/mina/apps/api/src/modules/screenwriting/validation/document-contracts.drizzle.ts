// 文档写入只验证平台身份、当前版本与非空采用，不解析创作格式。
import { and,asc,eq,isNull } from 'drizzle-orm'
import type { ScriptCheckResult } from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from '../../../db/client'
import { scriptDocuments } from '../../../db/schema'
import { HttpError } from '../../../lib/http/http-error'
import { lockScriptDocumentWrites } from '../document-write-lock'

export interface ScriptDocumentContractApproval {
  documents: Array<{ id: string; content: string }>
  results: ScriptCheckResult[]
}
export const assertScriptDocumentContracts = async (db: MinaDbClient, input: {
  accountId: string; scriptId: string; candidates: Array<{ documentId: string; content: string }>; finalize: boolean
  approval?: ScriptDocumentContractApproval | undefined
}) => {
  await lockScriptDocumentWrites(db, input.accountId, input.scriptId)
  const documents = await db.select().from(scriptDocuments).where(and(eq(scriptDocuments.accountId, input.accountId),
    eq(scriptDocuments.scriptId, input.scriptId), isNull(scriptDocuments.deletedAt))).orderBy(asc(scriptDocuments.id)).for('update')
  if (new Set(input.candidates.map(candidate => candidate.documentId)).size !== input.candidates.length) throw new HttpError(409, 'SCRIPT_DOCUMENT_TARGET_DUPLICATE', { fallbackMessage: 'Document contents or revision changed. Refresh the current draft.' })
  for (const candidate of input.candidates) {
    const document = documents.find(item => item.id === candidate.documentId)
    if (!document) throw new HttpError(404, 'SCRIPT_DOCUMENT_NOT_FOUND', { fallbackMessage: 'Document contents or revision changed. Refresh the current draft.' })
    if (input.finalize && document.content !== candidate.content) throw new HttpError(409, 'SCRIPT_DOCUMENT_VERSION_CONFLICT', { fallbackMessage: 'Document contents or revision changed. Refresh the current draft.' })
    if (input.finalize && !candidate.content.trim()) throw new HttpError(409, 'SCRIPT_DOCUMENT_EMPTY', { fallbackMessage: 'Write content before adopting this document.' })
  }
}
