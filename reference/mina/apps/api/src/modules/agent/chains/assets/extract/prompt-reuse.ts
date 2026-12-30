import { createHash } from 'node:crypto'
import type { AgentPlanRecord } from '../../../repositories/agent-plans.repository'
import { parseAssetImagePlan } from './schema'

export const imagePromptFingerprint = (input: {
  accountId: string; userId?: string | undefined; threadId?: string | undefined; workflowId?: string | undefined
  variant: string; view: string; source: string; style: string; system: string; context: string
  model: unknown; media: unknown; profile: unknown; credential: unknown
}) => createHash('sha256').update(JSON.stringify({ version: 1, ...input })).digest('hex')

/** Only the text is reusable. Rebuild the nodes, reference bindings and admission inputs from live facts. */
export function reusableImagePrompts(plan: AgentPlanRecord | undefined, accountId: string, workflowId: string | undefined) {
  const saved = new Map<string, string>()
  if (workflowId && plan?.accountId === accountId && plan.workflowId === workflowId && plan.chainKey === 'assets.extract') {
    const results = new Map(plan.items.map(row => [row.itemIndex, row.generatedText]))
    plan.planGraph?.items.forEach((item, index) => {
      const text = results.get(index)
      if (item.identity?.kind === 'asset_variant' && item.status === 'planned' && item.compilationFingerprint && text) {
        saved.set(item.compilationFingerprint, text)
      }
    })
  }
  return (fingerprint: string) => {
    const raw = saved.get(fingerprint)
    if (!raw) return
    const parsed = parseAssetImagePlan(raw)
    if (parsed.ok) return { raw, value: parsed.value, errors: [] }
  }
}
