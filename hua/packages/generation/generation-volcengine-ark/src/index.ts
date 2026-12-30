/** Cordis Host adapter registering Volcengine Ark Seedream and Seedance callers. */

import type { Context } from '@deepseek-ai/cordis'
import { GenerationError, type ModelCaller, type ProviderCallContext } from '@hua/generation'
import { VOLCENGINE_SEEDANCE_SPECS } from '@hua/model-catalog'
import {
  VOLCENGINE_ARK_FORMAT,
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

/** Require only the generation registry; built-in Ark ModelSpecs are registered by @hua/model-catalog. */
export const inject = ['generation']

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

/**
 * Register all Volcengine Ark Seedream and Seedance callers on `ctx.generation` until plugin unload.
 * @param ctx - Host context owning the generation registry.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    const { callers, dispose: disposeFixture } = createVolcengineArkCallers()
    const disposers: Array<() => void> = []
    try {
      for (const caller of callers) {
        disposers.push(ctx.generation.registerCaller(VOLCENGINE_ARK_FORMAT, caller.key, caller))
      }
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose()
      disposeFixture()
      throw error
    }
    return () => {
      for (const dispose of disposers.reverse()) dispose()
      disposeFixture()
    }
  }, 'hua-generation-volcengine-ark.callers')
}
