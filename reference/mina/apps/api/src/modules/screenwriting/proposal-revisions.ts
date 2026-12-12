import { createHash } from 'node:crypto'
import type { ScriptDraftRevision } from '@mina/contracts/modules/screenwriting'
import type { scriptDocumentProposalRevisions } from '../../db/schema'

/** Restores each revision's `before` where storage left it implied (see
 * `beforeContent`). Rows must be one proposal's, ordered by sequence. */
export function proposalRevisionBefores(rows: readonly Pick<typeof scriptDocumentProposalRevisions.$inferSelect, 'id' | 'sequence' | 'beforeContent' | 'afterContent'>[]) {
  const befores = new Map<string, string>()
  rows.forEach((row, index) => befores.set(row.id, row.beforeContent ?? (row.sequence === 0 || !index ? row.afterContent : rows[index - 1]!.afterContent)))
  return befores
}

/** Sequence zero stores a body without inventing a user-visible edit. Legacy
 * revision IDs remain stable because history/undo links can refer to them. */
export function initialProposalRevisions(input: {
  id: string; accountId: string; proposedContent: string; revisions: readonly ScriptDraftRevision[]; timestamp: Date
}) {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  const make = (revision: ScriptDraftRevision, sequence: number): typeof scriptDocumentProposalRevisions.$inferInsert => ({
    id: revision.id, accountId: input.accountId, proposalId: input.id, sequence,
    beforeContent: revision.before, afterContent: revision.after, changeKind: revision.changeKind,
    authoredAt: new Date(revision.authoredAt), createdAt: input.timestamp,
    beforeContentHash: hash(revision.before), afterContentHash: hash(revision.after),
  })
  const rows = input.revisions.map((revision, index) => ({ ...make(revision, index + 1),
    ...(index && input.revisions[index - 1]!.after === revision.before ? { beforeContent: null } : {}) }))
  let currentRevisionId = rows.at(-1)?.id
  if (!rows.length || rows.at(-1)!.afterContent !== input.proposedContent) {
    currentRevisionId = `script_draft_body_${crypto.randomUUID()}`
    rows.unshift({ ...make({ id: currentRevisionId, before: input.proposedContent, after: input.proposedContent,
      changeKind: 'ai', authoredAt: input.timestamp.toISOString() }, 0), beforeContent: null })
  }
  return { rows, currentRevisionId: currentRevisionId!, revision: input.revisions.length }
}
