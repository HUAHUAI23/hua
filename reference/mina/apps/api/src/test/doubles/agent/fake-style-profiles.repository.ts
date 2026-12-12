import type { StyleProfile, StyleRevision } from '@mina/contracts/modules/agent/style-profile'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import type {
  StyleProfilesRepository,
  UpsertStyleProfileRecordInput,
} from '../../../modules/agent/repositories/style-profiles.repository'
import { HttpError } from '../../../lib/http/http-error'
import { styleRevision } from '../../../modules/agent/repositories/style-revision'
import { clone } from '../shared/clone'

const scopeKey = (scope: AssetScope): string => `${scope.type}:${scope.id}`
const accountScopeKey = (accountId: string, scope: AssetScope): string => `${accountId}:${scopeKey(scope)}`

export class FakeStyleProfilesRepository implements StyleProfilesRepository {
  readonly #history = new Map<string, StyleRevision[]>()
  async history(input: { accountId: string; scope: AssetScope }) { return clone(this.#history.get(accountScopeKey(input.accountId, input.scope)) ?? []) }
  readonly #byScope = new Map<string, StyleProfile>()

  async deleteByScope(input: { accountId: string; scope: AssetScope }): Promise<boolean> {
    const key = accountScopeKey(input.accountId, input.scope)
    const existing = this.#byScope.get(key)
    if (!existing) {
      return false
    }
    this.#byScope.delete(key)
    return true
  }

  async findByScope(input: { accountId: string; scope: AssetScope }): Promise<StyleProfile | undefined> {
    const profile = this.#byScope.get(accountScopeKey(input.accountId, input.scope))
    return profile ? clone(profile) : undefined
  }

  async upsertByScope(input: UpsertStyleProfileRecordInput): Promise<StyleProfile> {
    const key = accountScopeKey(input.accountId, input.scope)
    const existing = this.#byScope.get(key)
    const history = this.#history.get(key) ?? []
    const receipt = input.sourceMessageId ? history.find(revision => revision.sourceMessageId === input.sourceMessageId) : undefined
    if (receipt && existing) return clone({ ...existing, ...receipt.after, version: receipt.version, updatedAt: receipt.createdAt })
    if (input.expectedVersion !== undefined && input.expectedVersion !== (existing?.version ?? (existing ? 1 : 0))) throw new HttpError(409, 'STYLE_PROFILE_VERSION_CONFLICT', { fallbackMessage: 'Review the latest style version.' })
    const version = Math.max(existing?.version ?? 0, history[0]?.version ?? 0) + 1
    const revision = styleRevision(input, existing?.id ?? input.id, version, existing)
    if (!revision.changed.length && existing) return clone(existing)
    this.#history.set(key, [revision, ...history])
    const profile: StyleProfile = {
      version,
      accountId: input.accountId,
      createdAt: existing?.createdAt ?? input.timestamp,
      id: existing?.id ?? input.id,
      image: clone(input.image),
      referenceNotes: [...input.referenceNotes],
      scope: clone(input.scope),
      ...(input.sourceText ? { sourceText: input.sourceText } : {}),
      summary: input.summary,
      updatedAt: input.timestamp,
      video: clone(input.video),
    }
    this.#byScope.set(key, profile)
    return clone(profile)
  }
}
