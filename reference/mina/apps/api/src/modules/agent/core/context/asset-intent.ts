import { z } from 'zod'
import { jsonOutputParser } from '../../../../lib/ai/json-output'
import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import type { ChainRuntimeDeps } from '../chain-module'
import { streamChainText } from '../runtime/llm-stream'
import { protocolOutputFailure } from '../runtime/protocol-completion'

export const AssetRequestRequirementSchema = z.object({
  title: z.string().trim().min(1).max(300),
  // A kind or view key the model spelled outside the vocabulary is mechanical noise: the item
  // stays, read as unclear, instead of failing the whole request.
  kind: z.enum(['identity', 'state', 'reference', 'shot', 'unclear']).catch('unclear'),
  assetRef: z.string().max(160).optional(),
  stateKey: z.string().max(120).optional(),
  renderKey: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/).max(120).optional().catch(undefined),
  description: z.string().max(4_000),
  evidence: z.string().max(4_000),
  /** Attachment ordinals (1-based) that ARE this identity's or state's look, as the user says. */
  uploads: z.array(z.number().int().min(1).max(64)).max(16).optional(),
})

export const AssetIntentSchema = z.object({
  /** Written first: the result the user wants and the material it comes from. Diagnostic only. */
  rationale: z.string().max(600).optional(),
  operation: z.enum(['audit', 'discuss', 'extract', 'revise', 'plan_images', 'remake', 'clarify']),
  scope: z.enum(['episode', 'selected', 'project', 'none']),
  targetRefs: z.array(z.string().min(1).max(160)).max(200),
  source: z.enum(['request', 'episode_script', 'attachments', 'none']),
  planImages: z.boolean(),
  certainty: z.enum(['clear', 'uncertain']),
  question: z.string().max(600),
  requirements: z.array(AssetRequestRequirementSchema).max(200),
  /** For remake: what the new version starts from. */
  basis: z.enum(['current_image', 'new']).optional(),
})
export type AssetIntent = z.infer<typeof AssetIntentSchema>
export type AssetRequestRequirement = z.infer<typeof AssetRequestRequirementSchema>
export interface AssetIntentState {
  request: string
  episodeScriptAvailable: boolean
  /** The current message's uploads in order: ordinal n is the user's "图 n" / "第 n 张". */
  attachments: Array<{ ordinal: number; ref: string; kind: 'image' | 'audio' | 'video'; name?: string }>
  assets: Array<{ refKey: string; name: string; aliases: string[]; variants: Array<{ refKey: string; stateKey: string; title: string }>; imageRefs: string[] }>
  recentConversation: Array<{ role: string; text: string }>
}
export type AssetIntentClassifier = (state: AssetIntentState, input: GenerateAssistantMessageInput) => Promise<AssetIntent>

export const assetIntentSystem = `Classify the current request in a story-asset workspace. Return the decision JSON only. rationale briefly records the requested result and the material it comes from. The current request authorizes work. History, source material, UI defaults and earlier runs are context only.

operation describes the requested result.
- audit reports coverage or gaps without changing anything.
- discuss answers a question or discusses a result without changing anything. Dissatisfaction alone does not authorize a change.
- extract derives identities or states from source material.
- revise applies changes the person specifies to identities, states, descriptions or bindings. Deletion requires an explicit target. A new identity or state belongs to a library change even if the person also requests image planning.
- plan_images prepares missing references for existing states. It creates no images.
- remake plans new versions of existing references. basis=current_image uses the existing subject as input. basis=new establishes a new appearance with the old image supplying style only. basis also applies when a revised description affects an existing appearance.
- clarify means the intended result or targets are unresolved.
The effect requested determines the operation even in a question. Combined requests have one main operation and retain all requested parts in requirements. Read-only requests cannot authorize writes.

source identifies the material independently. episode_script means the saved episode, request means material supplied in this message, attachments means attached source material and none means no source material. An image or voice identified as belonging to an asset is a binding, not source text. The supplied ordinals are one-based. Only the person's own attribution establishes which ordinals belong to which requirement's uploads. You cannot see the files here.
scope is selected for a named subset, episode for this episode, project only with explicit project scope and none for unscoped discussion. targetRefs can contain only existing catalog refs. A new item has a title and evidence without a fabricated ref.
planImages records a request for reference planning or the screenplay-to-assets workflow. A description edit or upload alone carries no planning authorization. Planning never submits paid rendering.
Each requirement includes the original evidence, title, description and kind. identity is an enduring subject, state a reusable appearance, reference a view of a state, shot a transient event, and unclear an unresolved item. Missing stateKey leaves the state unspecified. Missing details remain unknown.
An ambiguous change has certainty=uncertain and a focused question. It grants no broader scope. A read-only inventory may include both resolved and uncertain items.`

export async function classifyAssetIntent(deps: ChainRuntimeDeps, input: GenerateAssistantMessageInput, state: AssetIntentState): Promise<AssetIntent> {
  if (deps.assetIntentClassifier) return AssetIntentSchema.parse(await deps.assetIntentClassifier(state, input))
  const parse = jsonOutputParser(AssetIntentSchema)
  const raw = await streamChainText(deps, input, {
    stepId: 'assets.intent.classify', purpose: 'generate', kind: 'structured',
    data: { chainKey: input.run?.chainKey ?? 'assets.extract' },
    maxCharacters: 50_000, outputSchema: AssetIntentSchema, reuseCompleted: raw => parse(raw).ok,
    system: assetIntentSystem, messages: [{ role: 'user', content: JSON.stringify(state) }],
  })
  const parsed = parse(raw)
  if (parsed.ok) return parsed.value
  throw protocolOutputFailure(parsed, 'Asset operation could not be classified. No assets, episode bindings or image plans were changed.')
}
