import type { AiCredentialResolver, ResolvedUserCredential } from '../../../modules/ai-credentials/credential-resolver'
import { credentialServes } from '../../../modules/ai-credentials/credential-resolver'

/** An LLM connection as an account pool hands it out. */
export const llmConnection = (id: string, overrides: { baseUrl?: string; mainModel?: string; fastModel?: string; chatModel?: string; supportsStructuredOutputs?: boolean; apiKey?: string } = {}): ResolvedUserCredential => {
  const baseUrl = overrides.baseUrl ?? `https://${id}.example.com/v1`
  return {
    source: 'user',
    billingMode: 'byok',
    accountId: 'account_1',
    credentialId: `credential_${id}`,
    credentialVersionId: `version_${id}`,
    capability: 'llm',
    provider: 'openai_compatible',
    apiKey: overrides.apiKey ?? `secret-${id}`,
    baseUrl,
    providerConfig: {
      capability: 'llm',
      provider: 'openai_compatible',
      baseUrl,
      mainModel: overrides.mainModel ?? 'writer',
      ...(overrides.fastModel ? { fastModel: overrides.fastModel } : {}),
      ...(overrides.chatModel ? { chatModel: overrides.chatModel } : {}),
      supportsStructuredOutputs: overrides.supportsStructuredOutputs ?? true,
    },
  }
}

/**
 * A resolver whose account pool is exactly these connections, each with its weight. `calls`
 * records what was asked, so a test can assert the pool, not a pinned key, was resolved.
 */
export const accountPoolResolver = (connections: readonly (ResolvedUserCredential | { credential: ResolvedUserCredential; weight: number })[]) => {
  const calls: unknown[] = []
  const members = connections.map(entry => 'credential' in entry ? entry : { credential: entry, weight: 100 })
  const resolver = {
    async resolveActive(input: { provider?: string; model?: string }) {
      calls.push(input)
      return {
        source: 'user' as const,
        billingMode: 'byok' as const,
        members: members.filter(({ credential }) => credentialServes(credential, input.provider, input.model)).map(({ credential, weight }) => ({
          credentialId: credential.credentialId,
          credentialVersionId: credential.credentialVersionId,
          provider: credential.provider,
          weight,
          providerConfig: credential.providerConfig,
          open: () => credential,
        })),
      }
    },
    async resolveSystem() { return { source: 'system' as const, billingMode: 'platform_credit' as const, capability: 'llm' as const } },
    async resolvePinned(input: { credentialVersionId: string }) {
      const found = members.find(({ credential }) => credential.credentialVersionId === input.credentialVersionId)
      if (!found) throw new Error('unknown version')
      return found.credential
    },
  } as unknown as AiCredentialResolver
  return { resolver, calls }
}
