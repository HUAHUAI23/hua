import { z } from 'zod'
import { ActivateKnowledgeReleaseSchema, CreateKnowledgeReleaseSchema, KnowledgeBuildRequestSchema, KnowledgePublicationPageSchema, KnowledgeReleaseRevokeSchema, KnowledgeRuntimeUpdateSchema } from '@mina/contracts/modules/knowledge'
import { assertAdmin } from '../accounts/authorization'
import type { AuthActor } from '../accounts/auth-context'
import { HttpError } from '../../lib/http/http-error'
import { toApiValidationIssues } from '../../lib/http/validation'
import type { KnowledgePublicationRepository } from './repositories/knowledge-publication.repository'
const parse = <T extends z.ZodType>(schema: T, input: unknown): z.output<T> => {
  const result = schema.safeParse(input)
  if (!result.success) throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'The publication request is invalid.', issues: toApiValidationIssues(result.error.issues) })
  return result.data
}
export class KnowledgePublicationService {
  constructor(private readonly repository: KnowledgePublicationRepository, private readonly wake: () => void = () => {}, private readonly serverRuntimeEnabled = false) {}
  health(actor: AuthActor) { assertAdmin(actor); return this.repository.health() }
  list(actor: AuthActor, input: unknown) { assertAdmin(actor); return this.repository.list(parse(KnowledgePublicationPageSchema, input)) }
  get(actor: AuthActor, id: string) { assertAdmin(actor); return this.repository.get(id) }
  active(actor: AuthActor) { assertAdmin(actor); return this.repository.active() }
  async proposal(actor: AuthActor) { assertAdmin(actor); return { ...await this.repository.proposal(), serverRuntimeEnabled: this.serverRuntimeEnabled } }
  create(actor: AuthActor, input: unknown, requestId: string) { assertAdmin(actor); return this.repository.create(parse(CreateKnowledgeReleaseSchema, input), { userId: actor.userId, requestId }) }
  async build(actor: AuthActor, id: string, input: unknown, requestId: string) { assertAdmin(actor); const result = await this.repository.build(id, parse(KnowledgeBuildRequestSchema, input), { userId: actor.userId, requestId }); this.wake(); return result }
  activate(actor: AuthActor, id: string, input: unknown, requestId: string, rollback = false) { assertAdmin(actor); return this.repository.activate(id, parse(ActivateKnowledgeReleaseSchema, input), { userId: actor.userId, requestId }, rollback) }
  revoke(actor: AuthActor, id: string, input: unknown, requestId: string) { assertAdmin(actor); return this.repository.revoke(id, parse(KnowledgeReleaseRevokeSchema, input), { userId: actor.userId, requestId }) }
  settings(actor: AuthActor) { assertAdmin(actor); return this.repository.settings() }
  updateSettings(actor: AuthActor, input: unknown, requestId: string) { assertAdmin(actor); return this.repository.updateSettings(parse(KnowledgeRuntimeUpdateSchema, input), { userId: actor.userId, requestId }) }
}
