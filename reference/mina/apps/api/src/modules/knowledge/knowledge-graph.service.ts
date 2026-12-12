import { z } from 'zod'
import { CreateKnowledgeRelationSchema, CreateKnowledgeRelationVersionSchema, KnowledgeGraphQuerySchema, KnowledgeGraphViewContentSchema, KnowledgeValidateRelationSchema, KnowledgeRebaseRelationSchema, KnowledgeRelationArchiveSchema, KnowledgeRelationListQuerySchema, UpdateKnowledgeGraphViewSchema } from '@mina/contracts/modules/knowledge'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { HttpError } from '../../lib/http/http-error'
import { toApiValidationIssues } from '../../lib/http/validation'
import { knowledgeError } from './knowledge-error'
import { graphNeighborhood } from './domain/graph-neighborhood'
import type { KnowledgeGraphRepository } from './repositories/knowledge-graph.repository'

const parse = <S extends z.ZodType>(schema: S, value: unknown): z.output<S> => {
  const result = schema.safeParse(value)
  if (!result.success) throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'The graph request is invalid.', issues: toApiValidationIssues(result.error.issues) })
  return result.data
}
const found = <T>(item: T | undefined): T => { if (item === undefined) throw knowledgeError('KNOWLEDGE_NOT_FOUND', 'Knowledge relation was not found.'); return item }
const writer = (actor: AuthActor, requestId: string) => ({ userId: actor.userId, requestId })

export class KnowledgeGraphService {
  constructor(private readonly repository: KnowledgeGraphRepository) {}
  async graph(actor: AuthActor, value: unknown) {
    assertAdmin(actor)
    const raw = parse(z.record(z.string(), z.unknown()), value)
    for (const field of ['rootIds', 'types']) if (typeof raw[field] === 'string') raw[field] = (raw[field] as string).split(',').filter(Boolean)
    for (const field of ['depth', 'maxNodes', 'maxEdges']) if (typeof raw[field] === 'string') raw[field] = Number(raw[field])
    const query = parse(KnowledgeGraphQuerySchema, raw)
    const snapshot = await this.repository.snapshot(query.viewKind === 'release' ? query.releaseId : undefined)
    if (query.rootIds.some(id => !snapshot.nodes.some(node => node.id === id))) throw knowledgeError('KNOWLEDGE_NOT_FOUND', 'A graph root was not found in this view.')
    return graphNeighborhood(snapshot, query)
  }
  list(actor: AuthActor, value: unknown) { assertAdmin(actor); return this.repository.list(parse(KnowledgeRelationListQuerySchema, value)) }
  async get(actor: AuthActor, id: string) { assertAdmin(actor); return found(await this.repository.get(id)) }
  async version(actor: AuthActor, id: string, versionId: string) { assertAdmin(actor); return found(await this.repository.version(id, versionId)) }
  validate(actor: AuthActor, value: unknown) {
    assertAdmin(actor); const input = parse(KnowledgeValidateRelationSchema, value)
    const { relationId, ...content } = input
    return this.repository.validate(content, relationId)
  }
  create(actor: AuthActor, value: unknown, requestId: string) { assertAdmin(actor); return this.repository.create(parse(CreateKnowledgeRelationSchema, value), writer(actor, requestId)) }
  update(actor: AuthActor, id: string, value: unknown, requestId: string) { assertAdmin(actor); return this.repository.update(id, parse(CreateKnowledgeRelationVersionSchema, value), writer(actor, requestId)) }
  impact(actor: AuthActor, id: string) { assertAdmin(actor); return this.repository.impact(id) }
  archive(actor: AuthActor, id: string, value: unknown, requestId: string) { assertAdmin(actor); return this.repository.archive(id, parse(KnowledgeRelationArchiveSchema, value), writer(actor, requestId)) }
  rebase(actor: AuthActor, value: unknown) { assertAdmin(actor); return this.repository.rebase(parse(KnowledgeRebaseRelationSchema, value).relationId) }
  listViews(actor: AuthActor) { assertAdmin(actor); return this.repository.listViews(actor.userId) }
  createView(actor: AuthActor, value: unknown, requestId: string) { assertAdmin(actor); return this.repository.createView(parse(KnowledgeGraphViewContentSchema, value), writer(actor, requestId)) }
  updateView(actor: AuthActor, id: string, value: unknown, requestId: string) { assertAdmin(actor); return this.repository.updateView(id, parse(UpdateKnowledgeGraphViewSchema, value), writer(actor, requestId)) }
  deleteView(actor: AuthActor, id: string, value: unknown) { assertAdmin(actor); return this.repository.deleteView(id, parse(z.strictObject({ expectedRevision: z.coerce.number().int().positive() }), value).expectedRevision, actor.userId) }
}
