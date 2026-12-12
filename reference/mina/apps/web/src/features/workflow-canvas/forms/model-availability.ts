import type { TaskKind } from '@mina/contracts/modules/tasks'

import { modelKey, type ClientModelSpec, type ModelKey } from './registry/client-model-registry'

export type AvailableModelKeys = ReadonlySet<string> | undefined

export const isModelAvailable = (
  key: Pick<ModelKey, 'kind' | 'model' | 'provider'>,
  availableModelKeys: AvailableModelKeys,
): boolean => !availableModelKeys || availableModelKeys.has(modelKey(key))

export const filterAvailableClientModels = <TModel extends ClientModelSpec>(
  models: readonly TModel[],
  availableModelKeys: AvailableModelKeys,
): TModel[] => models.filter((model) => isModelAvailable(model.key, availableModelKeys))

export const filterAvailableModelDescriptors = <
  TModel extends { available?: boolean | undefined; kind: TaskKind; model: string; provider: string },
>(
  models: readonly TModel[],
): TModel[] => models.filter((model) => model.available !== false)
