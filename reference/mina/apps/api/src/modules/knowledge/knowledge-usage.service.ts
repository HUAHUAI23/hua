import { z } from 'zod'
import { KnowledgeReconcileCostSchema, KnowledgeUsageListQuerySchema } from '@mina/contracts/modules/knowledge'
import { HttpError } from '../../lib/http/http-error'
import { toApiValidationIssues } from '../../lib/http/validation'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import type { KnowledgeUsageRepository } from './repositories/knowledge-usage.repository'
import { knowledgeError } from './knowledge-error'

const parse = <S extends z.ZodType>(schema: S, value: unknown): z.output<S> => {
  const result = schema.safeParse(value)
  if (!result.success) throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'The platform usage request is invalid.', issues: toApiValidationIssues(result.error.issues) })
  return result.data
}
export class KnowledgeUsageService {
  constructor(private readonly repository: KnowledgeUsageRepository, private readonly budgets: { dailyUsd: number; jobUsd: number }) {}
  list(actor: AuthActor, query: unknown) { assertAdmin(actor); return this.repository.list(parse(KnowledgeUsageListQuerySchema, query)) }
  async get(actor: AuthActor, id: string) { assertAdmin(actor); const call = await this.repository.get(id); if (!call) throw knowledgeError('KNOWLEDGE_NOT_FOUND', 'Platform model call was not found.'); return call }
  async summary(actor: AuthActor) { assertAdmin(actor); return { ...await this.repository.summary(), dailyBudgetUsd: this.budgets.dailyUsd, jobBudgetUsd: this.budgets.jobUsd } }
  reconcile(actor: AuthActor, id: string, value: unknown, requestId: string) { assertAdmin(actor); return this.repository.reconcile(id, parse(KnowledgeReconcileCostSchema, value), { userId: actor.userId, requestId }) }
}
