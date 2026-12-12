import { standaloneRoutingRuntime } from '../../../modules/ai-routing/routing-runtime'
import { CallerRegistry } from '../../../modules/tasks/api-formats/caller-registry'
import type { ModelCaller } from '../../../modules/tasks/api-formats/model-caller'
import { registerModelCallers } from '../../../modules/tasks/api-formats/register-callers'
import type { ModelRegistry } from '../../../modules/tasks/models/model-registry'
import { ChannelSelector } from '../../../modules/tasks/routing/channel-selector'
import { ProviderRouter } from '../../../modules/tasks/routing/provider-router'

/** A router outside any pool: each task goes to its vendor's caller, with no connection. */
export const standaloneProviderRouter = (models: ModelRegistry, callers: readonly ModelCaller[] = []): ProviderRouter => {
  const registry = new CallerRegistry()
  if (callers.length) for (const caller of callers) registry.register(caller)
  else registerModelCallers(registry)
  return new ProviderRouter(models, new ChannelSelector({ callers: registry, planner: standaloneRoutingRuntime() }))
}
