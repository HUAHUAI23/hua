import { z } from 'zod'
import { CreateKnowledgeModelProfileSchema, UpdateKnowledgeModelProfileSchema, RevokeKnowledgeModelCredentialSchema, UpdateKnowledgeRetrievalModelSettingsSchema, type KnowledgeModelConfig } from '@mina/contracts/modules/knowledge'
import type { SecretBox } from '../../lib/crypto/secret-box'
import { HttpError } from '../../lib/http/http-error'
import { toApiValidationIssues } from '../../lib/http/validation'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { resolveCredentialEndpoint } from '../ai-credentials/credential-endpoint'
import { contentFingerprint } from './domain/content-fingerprint'
import { knowledgeError } from './knowledge-error'
import type { KnowledgeModelProfilesRepository } from './repositories/knowledge-model-profiles.repository'

export const knowledgeSecretAad = (bindingId: string, versionId: string) => `platform:knowledge:${bindingId}:${versionId}`
const parse = <S extends z.ZodType>(schema: S, input: unknown): z.output<S> => {
  const result = schema.safeParse(input)
  if (!result.success) throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'The knowledge model configuration is invalid.', issues: toApiValidationIssues(result.error.issues) })
  return result.data
}
const configOnly = (input: KnowledgeModelConfig): KnowledgeModelConfig => ({ provider: input.provider, model: input.model, baseUrl: input.baseUrl.replace(/\/+$/, ''), dimensions: input.dimensions, parameters: input.parameters })
export class KnowledgeModelProfilesService {
  constructor(private readonly repository: KnowledgeModelProfilesRepository, private readonly box: SecretBox | undefined, private readonly validateEndpoint: (url: string) => Promise<unknown> = resolveCredentialEndpoint) {}
  list(actor: AuthActor) { assertAdmin(actor); return this.repository.list() }
  retrievalSettings(actor: AuthActor) { assertAdmin(actor); return this.repository.retrievalSettings() }
  updateRetrievalSettings(actor: AuthActor, input: unknown, requestId: string) {
    assertAdmin(actor)
    return this.repository.updateRetrievalSettings(parse(UpdateKnowledgeRetrievalModelSettingsSchema, input), { userId: actor.userId, requestId })
  }
  async get(actor: AuthActor, id: string) { assertAdmin(actor); const result = await this.repository.get(id); if (!result) throw knowledgeError('KNOWLEDGE_NOT_FOUND', 'Knowledge model profile was not found.'); return result }
  async create(actor: AuthActor, value: unknown, requestId: string) {
    assertAdmin(actor); const input = parse(CreateKnowledgeModelProfileSchema, value)
    const box = this.requireBox(); await this.validateEndpoint(input.baseUrl)
    const bindingId = `kkb_${crypto.randomUUID()}`, bindingVersionId = `kkbv_${crypto.randomUUID()}`
    return this.repository.write({ id: `kmp_${crypto.randomUUID()}`, versionId: `kmpv_${crypto.randomUUID()}`, purpose: input.purpose, config: configOnly(input), bindingId, bindingVersionId, encryptedSecret: box.seal(input.apiKey, knowledgeSecretAad(bindingId, bindingVersionId)) }, { userId: actor.userId, requestId })
  }
  async update(actor: AuthActor, id: string, value: unknown, requestId: string) {
    assertAdmin(actor); const input = parse(UpdateKnowledgeModelProfileSchema, value), box = this.requireBox()
    const current = await this.get(actor, id)
    if (current.revision !== input.expectedRevision) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The model profile has changed.')
    if ((current.purpose === 'embedding') !== (input.dimensions !== null)) throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'Only embedding profiles must specify dimensions.' })
    const old = await this.repository.secret(current.headVersionId)
    if (!old || old.retired || old.revoked && !input.apiKey) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'Supply a new credential for this profile.')
    const oldKey = old.revoked ? undefined : box.open(old.encryptedSecret, knowledgeSecretAad(old.bindingId, old.bindingVersionId))
    const key = input.apiKey ?? oldKey!
    const config = configOnly(input)
    if (key === oldKey && contentFingerprint(config) === contentFingerprint(configOnly(current.version))) return current
    await this.validateEndpoint(config.baseUrl)
    const bindingVersionId = `kkbv_${crypto.randomUUID()}`
    return this.repository.write({ id, versionId: `kmpv_${crypto.randomUUID()}`, purpose: current.purpose, config, bindingId: old.bindingId, bindingVersionId, encryptedSecret: box.seal(key, knowledgeSecretAad(old.bindingId, bindingVersionId)), expectedRevision: input.expectedRevision }, { userId: actor.userId, requestId })
  }
  revoke(actor: AuthActor, id: string, value: unknown, requestId: string) {
    assertAdmin(actor); const input = parse(RevokeKnowledgeModelCredentialSchema, value)
    return this.repository.revoke(id, input.bindingVersionId, input.expectedRevision, input.reason, { userId: actor.userId, requestId })
  }
  private requireBox() { if (!this.box) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'Configure the platform encryption keyring before saving knowledge model credentials.'); return this.box }
}
