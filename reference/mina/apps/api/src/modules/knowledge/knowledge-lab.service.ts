import { z } from 'zod'
import { KnowledgeEvaluateRequestSchema, KnowledgeLabRequestSchema, KnowledgePublicationPageSchema, KnowledgeSaveEvaluationCaseSchema } from '@mina/contracts/modules/knowledge'
import { assertAdmin } from '../accounts/authorization'
import type { AuthActor } from '../accounts/auth-context'
import { HttpError } from '../../lib/http/http-error'
import { toApiValidationIssues } from '../../lib/http/validation'
import type { KnowledgeRuntimePort } from './knowledge-runtime.port'
import type { KnowledgeLabRepository } from './repositories/knowledge-lab.repository'
import type { KnowledgeWriteActor } from './repositories/knowledge-content.repository'
import type { KnowledgeLease } from './repositories/knowledge-jobs.repository'
import type { KnowledgeRetrievalProfiles } from './repositories/knowledge-retrieval-models'

const parse = <T extends z.ZodType>(schema: T, input: unknown): z.output<T> => {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'The laboratory request is invalid.', issues: toApiValidationIssues(parsed.error.issues) })
  return parsed.data
}
export async function runKnowledgeLab(repository: KnowledgeLabRepository, runtime: KnowledgeRuntimePort, input: z.output<typeof KnowledgeLabRequestSchema>, actor: KnowledgeWriteActor, signal?: AbortSignal, lease?: KnowledgeLease, modelRequestKey?: string, profiles?: KnowledgeRetrievalProfiles) {
  const lab = await repository.createLab(input, actor, profiles)
  const [plan] = await runtime.prepareBatch({ binding: lab.binding, facts: [input.facts], ...(signal ? { signal } : {}) })
  if (!plan) throw new HttpError(503, 'KNOWLEDGE_UNAVAILABLE', 'The laboratory could not create a need plan.')
  await runtime.resolveTarget({ binding: lab.binding, facts: input.facts, plan, availableTokens: input.availableTokens, attempt: 0, ...(signal ? { signal } : {}), ...(lease ? { lease } : {}), ...(modelRequestKey ? { modelRequestKey } : {}) })
  return repository.completeLab(lab.id)
}
export class KnowledgeLabService {
  constructor(private readonly repository: KnowledgeLabRepository, private readonly runtime: KnowledgeRuntimePort, private readonly wake: () => void = () => {}) {}
  async run(actor: AuthActor, input: unknown, requestId: string, signal?: AbortSignal) { assertAdmin(actor); return runKnowledgeLab(this.repository, this.runtime, parse(KnowledgeLabRequestSchema, input), { userId: actor.userId, requestId }, signal) }
  get(actor: AuthActor, id: string) { assertAdmin(actor); return this.repository.getLab(id) }
  cases(actor: AuthActor, query: unknown) { assertAdmin(actor); return this.repository.cases(parse(KnowledgePublicationPageSchema, query)) }
  saveCase(actor: AuthActor, id: string | null, input: unknown, requestId: string) { assertAdmin(actor); return this.repository.saveCase(id, parse(KnowledgeSaveEvaluationCaseSchema, input), { userId: actor.userId, requestId }) }
  async evaluate(actor: AuthActor, input: unknown, requestId: string) { assertAdmin(actor); const result = await this.repository.queue(parse(KnowledgeEvaluateRequestSchema, input), { userId: actor.userId, requestId }); this.wake(); return result }
  runs(actor: AuthActor, query: unknown) { assertAdmin(actor); return this.repository.runs(parse(KnowledgePublicationPageSchema, query)) }
  getRun(actor: AuthActor, id: string) { assertAdmin(actor); return this.repository.getRun(id) }
}
