import { useCallback, useMemo } from 'react'
import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'

import { useLanguageModels } from '../../../language-models/hooks/use-language-models'

/**
 * The name a ledger shows for a model id: the language-model catalogue's name for a chat model,
 * the integrated list's for an image or video model, else the id itself, which is still exact.
 */
export const useBillingModelNames = (): ((model: string) => string) => {
  const catalogue = useLanguageModels()
  const names = useMemo(
    () => new Map((catalogue.data?.items ?? []).flatMap((item) => item.displayName ? [[item.id, item.displayName] as const] : [])),
    [catalogue.data],
  )
  return useCallback((model: string) => names.get(model) ?? mediaModelDisplayName(model), [names])
}
