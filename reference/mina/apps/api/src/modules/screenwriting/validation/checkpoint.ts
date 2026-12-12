import type { ScriptValidationSnapshot } from '@mina/contracts/modules/screenwriting'
import type { ValidationContext,ValidationDocument } from './core'
import { runScriptSystemContracts } from './system-contracts'
import { decideScriptValidation } from './policy'

export const evaluateScriptCheckpoint = (input: {
  snapshot: ScriptValidationSnapshot; stage: number; context: ValidationContext; baseDocuments: ValidationDocument[]
  targets: Parameters<typeof runScriptSystemContracts>[0]['targets']
  finalizeTargets?: Parameters<typeof runScriptSystemContracts>[0]['targets']
}) => {
  const afterWrite = { ...input.context, when: 'after_write' as const }
  const results = [...runScriptSystemContracts({ context: afterWrite, baseDocuments: input.baseDocuments, targets: input.targets })]
  if (input.finalizeTargets?.length) results.push(...runScriptSystemContracts({ context: input.context, baseDocuments: input.baseDocuments, targets: input.finalizeTargets }))
  return { results, decision: decideScriptValidation({ results }) }
}
