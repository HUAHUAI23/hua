import type { NodeExecutionOutput } from '@mina/contracts/modules/tasks'

import { normalizeOutputVariables } from './output-variables'

declare const persistedOutput: unique symbol

/** Provider outputs may carry inline media; validated phase outputs must only carry references. */
export type PersistedTaskOutput = NodeExecutionOutput & { readonly [persistedOutput]: true }

export const assertPersistedMediaUrl = (url: string): void => {
  if (/^\s*data:/i.test(url)) {
    // Do not include the URL: it contains the media itself and must not become an error log.
    throw new Error('Task output still contains inline media; finalize its resources before persistence.')
  }
}

export const preparePersistedTaskOutput = (output: NodeExecutionOutput): PersistedTaskOutput => {
  for (const resource of output.resources) assertPersistedMediaUrl(resource.url)
  return normalizeOutputVariables(output) as PersistedTaskOutput
}
