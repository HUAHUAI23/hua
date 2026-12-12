import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { TaskKind } from '@mina/contracts/modules/tasks'
import type { TaskModelCatalogResponse, TaskModelDescriptor } from '@mina/contracts/modules/tasks/model-catalog'

import { modelKey } from '../registry/client-model-registry'
import { listTaskModelCatalog } from './model-catalog-client'

export const taskModelCatalogQueryKey = ['workflow-canvas', 'task-model-catalog'] as const

const CATALOG_STALE_MS = 5 * 60_000

export const useTaskModelCatalog = () =>
  useQuery({
    queryFn: listTaskModelCatalog,
    queryKey: taskModelCatalogQueryKey,
    staleTime: CATALOG_STALE_MS,
  })

export const availableModelKeysFromCatalog = (
  data: TaskModelCatalogResponse | undefined,
): ReadonlySet<string> | undefined => {
  if (!data) {
    return undefined
  }
  return new Set(
    data.items
      .filter((descriptor) => descriptor.available)
      .map((descriptor) =>
        modelKey({ kind: descriptor.kind, model: descriptor.model, provider: descriptor.provider }),
      ),
  )
}

export const availableModelDescriptorsFromCatalog = (
  data: TaskModelCatalogResponse | undefined,
  kind: TaskKind,
): TaskModelDescriptor[] =>
  (data?.items ?? []).filter((descriptor) => descriptor.kind === kind && descriptor.available)

/**
 * Identity keys of every model the backend reports as currently sellable
 * (an active pricing rule exists). Returns `undefined` until the catalog
 * loads so callers can fall back to showing all models instead of an empty
 * list during the initial fetch.
 */
export const useAvailableModelKeys = (): ReadonlySet<string> | undefined => {
  const { data } = useTaskModelCatalog()

  return useMemo(() => availableModelKeysFromCatalog(data), [data])
}
