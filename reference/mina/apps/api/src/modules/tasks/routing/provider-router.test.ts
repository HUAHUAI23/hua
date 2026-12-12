import { describe, expect, test } from 'bun:test'
import type { Task } from '@mina/contracts/modules/tasks'

import type { AiCredentialResolver, ResolvedUserCredential } from '../../ai-credentials/credential-resolver'
import { standaloneRoutingRuntime } from '../../ai-routing/routing-runtime'
import { CallerRegistry } from '../api-formats/caller-registry'
import { DevImageCaller } from '../api-formats/dev/image.caller'
import type { ModelCaller, ProviderCallContext } from '../api-formats/model-caller'
import { withTaskExecutionBinding } from '../execution-binding'
import { DevImageSpec } from '../models/dev/image.spec'
import type { DevImageParams } from '../models/dev/image.spec'
import { ModelRegistry } from '../models/model-registry'
import type { ParsedTask } from '../models/model-spec'
import { ChannelSelector } from './channel-selector'
import { ProviderRouter } from './provider-router'

const devRegistry = (): ModelRegistry => {
  const registry = new ModelRegistry()
  registry.register(new DevImageSpec())
  return registry
}

const callersOf = (...callers: ModelCaller[]): CallerRegistry => {
  const registry = new CallerRegistry()
  for (const caller of callers) registry.register(caller)
  return registry
}

const devCredential: ResolvedUserCredential = {
  source: 'user',
  billingMode: 'byok',
  accountId: 'account',
  credentialId: 'credential_1',
  credentialVersionId: 'version_1',
  capability: 'image',
  provider: 'google',
  apiKey: 'secret-key',
  providerConfig: { provider: 'google', capability: 'image', allowedModels: [] },
}

/** An account pool of the given connection that serves the development provider. */
const devPool = (caller: ModelCaller, credential: ResolvedUserCredential, calls: unknown[] = []) => new ChannelSelector({
  callers: callersOf(caller),
  credentials: {
    async resolveActive(input: unknown) {
      calls.push(input)
      return { source: 'user', billingMode: 'byok', members: [{
        credentialId: credential.credentialId, credentialVersionId: credential.credentialVersionId, provider: credential.provider,
        weight: 100, providerConfig: credential.providerConfig, open: () => credential,
      }] }
    },
  } as unknown as AiCredentialResolver,
  planner: standaloneRoutingRuntime(),
})

const devTask = (overrides: Partial<Task> = {}): Task => ({
  id: 'task_1',
  accountId: 'account',
  kind: 'image_generation',
  mode: 'sync',
  provider: 'dev',
  model: 'dev-image',
  status: 'running',
  config: {
    kind: 'image_generation',
    provider: 'dev',
    model: 'dev-image',
    prompt: 'image',
    media: {
      inputImages: [],
      referenceImages: [],
      referenceAudios: [],
      referenceVideos: [],
    },
    params: {
      count: 2,
      size: '1024x1024',
    },
  },
  cost: {
    estimatedCost: 2,
    usage: {
      amount: 2,
      metric: 'image',
    },
  },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...overrides,
})

describe('ModelRegistry and ProviderRouter', () => {
  test('rejects duplicate registrations', () => {
    const registry = new ModelRegistry()
    registry.register(new DevImageSpec())

    expect(() => registry.register(new DevImageSpec())).toThrow('Duplicate task model registration')
  })

  test('throws a domain error for missing models', () => {
    const registry = new ModelRegistry()

    expect(() => registry.get('image_generation', 'missing', 'missing')).toThrow('Unsupported task model')
  })

  test('dispatches provider calls through the caller of the model', async () => {
    const router = new ProviderRouter(devRegistry(), new ChannelSelector({ callers: callersOf(new DevImageCaller()), planner: standaloneRoutingRuntime() }))

    const result = await router.start(devTask())

    expect(result.status).toBe('succeeded')
    if (result.status !== 'succeeded') {
      throw new Error('Expected provider result to succeed.')
    }
    expect(result.output.resources).toHaveLength(2)
  })

  test('opens the account connection for every submission and invalidates auth failures', async () => {
    class CredentialAwareDevImageCaller extends DevImageCaller {
      context: ProviderCallContext | undefined
      failureStatus: number | undefined
      failureCode: string | undefined
      returnedFailure = false

      override async start(task: ParsedTask<DevImageParams>, context?: ProviderCallContext) {
        this.context = context
        if (this.failureStatus !== undefined) {
          // An upstream that echoes the key it was sent, as some relays do.
          throw Object.assign(new Error('upstream refused key secret-key'), {
            statusCode: this.failureStatus,
            ...(this.failureCode ? { code: this.failureCode } : {}),
          })
        }
        if (this.returnedFailure) {
          return {
            code: 'DEV_UPSTREAM_FAILED',
            message: 'returned refusal for secret-key',
            metadata: { rawBody: 'raw relay body' },
            status: 'failed' as const,
          }
        }
        return super.start(task)
      }
    }

    const spec = new CredentialAwareDevImageCaller()
    const registry = devRegistry()
    const pinnedCalls: unknown[] = []
    const resolver = devPool(spec, devCredential, pinnedCalls)
    const successes: string[] = []
    const failures: Array<[string, string]> = []
    const router = new ProviderRouter(registry, resolver, { credentials: {
      async reportSuccess(versionId) { successes.push(versionId) },
      async reportAuthFailure(versionId, code) { failures.push([versionId, code]) },
    } })
    const task = withTaskExecutionBinding(devTask(), { source: 'user' })

    await expect(router.start(task)).resolves.toMatchObject({ route: { source: 'user', credentialVersionId: 'version_1' } })
    expect(pinnedCalls[0]).toEqual({
      accountId: 'account',
      capability: 'image',
      provider: 'dev',
      model: 'dev-image',
    })
    expect(spec.context?.credential).toMatchObject({
      source: 'user', credentialVersionId: 'version_1', apiKey: 'secret-key',
    })
    expect(successes).toEqual(['version_1'])

    spec.failureStatus = 401
    await expect(router.start(task)).rejects.toMatchObject({ code: 'AI_CREDENTIAL_INVALID' })
    expect(failures).toEqual([['version_1', 'AI_PROVIDER_AUTH_FAILED']])

    // A 403 (an unpaid account, a model the key may not use) keeps the credential usable and keeps
    // the identifier-shaped upstream code so the task can say what actually happened.
    spec.failureStatus = 403
    spec.failureCode = 'AccountOverdueError'
    const forbidden = await router.start(task).catch((error: unknown) => error)
    expect(forbidden).toMatchObject({ statusCode: 403, providerCode: 'AccountOverdueError' })
    // Its owner sees what the upstream said, with the key masked, to fix it with the provider.
    expect((forbidden as Error).message).toBe('The user-configured AI provider request failed (HTTP 403, AccountOverdueError): upstream refused key ***')
    expect(forbidden).toMatchObject({ upstreamDetail: { httpStatus: 403, code: 'AccountOverdueError', message: 'upstream refused key ***' } })
    expect(failures).toHaveLength(1)

    spec.failureStatus = 429
    spec.failureCode = 'quota exceeded for sk-secret'
    const freeTextCode = await router.start(task).catch((error: unknown) => error)
    expect(freeTextCode).toMatchObject({ statusCode: 429 })
    expect(freeTextCode).not.toHaveProperty('providerCode')
    expect((freeTextCode as Error).message).not.toContain('sk-secret')
    spec.failureCode = undefined

    spec.failureStatus = 500
    const providerFailure = await router.start(task).catch((error: unknown) => error)
    expect(providerFailure).toBeInstanceOf(Error)
    expect((providerFailure as Error).message).toContain('user-configured AI provider request failed')
    expect((providerFailure as Error).message).not.toContain('secret-key')

    // No answer, no upstream words: a transport failure's text is not the upstream's.
    spec.failureStatus = 0
    const networkFailure = await router.start(task).catch((error: unknown) => error)
    expect((networkFailure as Error).message).toContain('user-configured AI provider request failed')
    expect((networkFailure as Error).message).not.toContain('upstream refused')
    expect(networkFailure).not.toHaveProperty('upstreamDetail')

    spec.failureStatus = undefined
    spec.returnedFailure = true
    const returnedFailure = await router.start(task)
    expect(returnedFailure).toEqual({
      code: 'DEV_UPSTREAM_FAILED',
      message: 'The user-configured AI provider request failed (DEV_UPSTREAM_FAILED): returned refusal for ***',
      upstreamDetail: { code: 'DEV_UPSTREAM_FAILED', message: 'returned refusal for ***' },
      route: { source: 'user', credentialVersionId: 'version_1' },
      status: 'failed',
      // Named so the failure can say which account it was.
      upstream: 'google',
    })
    expect(successes).toEqual(['version_1'])
  })

  test('does not replay provider work when credential observation fails', async () => {
    class CredentialAwareDevImageCaller extends DevImageCaller {
      calls = 0
      failureStatus: number | undefined

      override async start(task: ParsedTask<DevImageParams>) {
        this.calls += 1
        if (this.failureStatus !== undefined) {
          throw Object.assign(new Error('upstream failure'), { statusCode: this.failureStatus })
        }
        return super.start(task)
      }
    }
    const spec = new CredentialAwareDevImageCaller()
    const registry = devRegistry()
    const router = new ProviderRouter(registry, devPool(spec, devCredential), { credentials: {
      async reportSuccess() { throw new Error('observer unavailable') },
      async reportAuthFailure() { throw new Error('observer unavailable') },
    } })
    const task = withTaskExecutionBinding(devTask(), { source: 'user' })

    await expect(router.start(task)).resolves.toMatchObject({ status: 'succeeded' })
    expect(spec.calls).toBe(1)
    spec.failureStatus = 401
    await expect(router.start(task)).rejects.toMatchObject({ code: 'AI_CREDENTIAL_INVALID' })
    expect(spec.calls).toBe(2)
  })

})
