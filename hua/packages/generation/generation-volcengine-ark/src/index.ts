/** Cordis Host adapter registering Volcengine Ark Seedream and Seedance callers. */

import type { GenerationVendor } from '@hua/connections'
import type { Context } from '@deepseek-ai/cordis'
import { GenerationError, type ModelCaller, type ProviderCallContext } from '@hua/generation'
import { VOLCENGINE_ARK_FORMAT, VOLCENGINE_SEEDANCE_SPECS, VOLCENGINE_ARK_MODEL_SPECS } from './volcengine/index.ts'
export * from './volcengine/index.ts'
import {
  VolcengineArkSeedanceCaller,
  createVolcengineArkSeedreamCallers,
  type ProviderMediaResolver,
} from '@hua/provider-callers'
import { createVolcengineArkMockFixture, type VolcengineArkMockFixture } from './mock.ts'

export {
  VOLCENGINE_ARK_MOCK_BASE_URL,
  VOLCENGINE_ARK_MOCK_PNG_BASE64,
  createVolcengineArkMockFixture,
  type VolcengineArkMockFixture,
} from './mock.ts'

/** Cordis plugin name for the Volcengine Ark generation adapter. */
export const name = 'hua-generation-volcengine-ark'

/** The vendor is available only while both Host services are mounted. */
export const inject = ['generation', 'connections']

/** Options for constructing the Volcengine Ark adapter callers. */
export interface VolcengineArkAdapterOptions {
  /** Execution mode: only `real` invokes the route's BYOK HTTP transport. */
  readonly mode?: 'mock' | 'real'
  /** Optional host media resolver used to materialize local media objects for Ark requests. */
  readonly resolveMedia?: ProviderMediaResolver
}

function assertByokSource(context: ProviderCallContext): void {
  context.signal?.throwIfAborted()
  if (context.source !== 'byok') {
    throw new GenerationError('Volcengine Ark requires BYOK', 'HUA_GEN_CONNECTION_MISSING')
  }
}

function wrapCaller(
  caller: ModelCaller,
  fixture: VolcengineArkMockFixture | undefined,
): ModelCaller {
  const adaptContext = (context: ProviderCallContext): ProviderCallContext => {
    assertByokSource(context)
    if (!fixture) return context
    const { customEndpoint: _endpoint, ...offline } = context
    return {
      ...offline,
      baseUrl: fixture.baseUrl,
      transport: fixture.transport,
      resolveMedia: context.resolveMedia ?? fixture.resolveMedia,
    }
  }

  const { poll, cancel } = caller
  return {
    format: caller.format,
    key: caller.key,
    async start(task, context) {
      return await caller.start(task, adaptContext(context))
    },
    ...(poll
      ? {
          async poll(task, context) {
            return await poll.call(caller, task, adaptContext(context))
          },
        }
      : {}),
    ...(cancel
      ? {
          async cancel(task, context) {
            await cancel.call(caller, task, adaptContext(context))
          },
        }
      : {}),
  }
}

/**
 * Create all Volcengine Ark Seedream and Seedance callers with BYOK enforcement and optional mock replay.
 * @param options - Execution mode and optional host media resolver.
 * @returns Ordered caller list and a disposer that clears any mock fixture state.
 */
export function createVolcengineArkCallers(
  options: VolcengineArkAdapterOptions = {},
): { readonly callers: readonly ModelCaller[]; readonly dispose: () => void } {
  const mode = options.mode ?? (process.env.HUA_MODEL_MODE === 'real' ? 'real' : 'mock')
  const fixture = mode === 'real' ? undefined : createVolcengineArkMockFixture()
  const resolveMedia = options.resolveMedia ?? fixture?.resolveMedia

  const seedreamCallers = createVolcengineArkSeedreamCallers(
    resolveMedia === undefined ? {} : { resolveMedia },
  )
  const seedanceCallers = VOLCENGINE_SEEDANCE_SPECS.map(spec => new VolcengineArkSeedanceCaller(spec.key, {
    GenerationError,
    ...(resolveMedia === undefined ? {} : { resolveMedia }),
  }))

  const callers = [...seedreamCallers, ...seedanceCallers].map(caller => wrapCaller(caller, fixture))
  return {
    callers,
    dispose() {
      fixture?.dispose()
    },
  }
}

const ark = {
  format: VOLCENGINE_ARK_FORMAT, formatName: 'Volcengine Ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
}

/** @param callers - Image and video callers for the current Host.
 * @returns The complete vendor declaration shared by production and replay profiles.
 */
export function arkVendor(callers: readonly ModelCaller[]): GenerationVendor {
  return {
    service: { label: { zh: '火山引擎', en: 'Volcengine' }, tone: 'info' },
    apiVersion: 1, id: 'volcengine', name: 'Volcengine · 火山方舟', qualifyModelNames: false, shareProtocol: true,
    keyUrl: 'https://console.volcengine.com/ark/apiKey',
    offers: {
      image: { ...ark, families: 'Seedream', endpoints: { root: '/api/v3', defaults: { imageGeneration: '/images/generations' } } },
      video: { ...ark, families: 'Seedance', endpoints: { root: '/api/v3', defaults: {
        videoCreate: '/contents/generations/tasks', videoQuery: '/contents/generations/tasks/{id}',
      } } },
    },
    probe: { field: 'data', path: '/models', root: '/api/v3', fallback: '/v1/models', review: 'ListAssetGroups' },
    models: VOLCENGINE_ARK_MODEL_SPECS.map(spec => ({ spec, callers: callers.filter(caller => caller.key === spec.key) })),
  }
}

/** @param ctx - Host that owns this vendor and its mock fixture. */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    const { callers, dispose } = createVolcengineArkCallers()
    try {
      const unregister = ctx.connections.registerGenerationVendor(arkVendor(callers))
      return () => { unregister(); dispose() }
    } catch (error) {
      dispose()
      throw error
    }
  }, 'hua-generation-volcengine-ark.vendor')
}
